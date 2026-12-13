import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  assertNoSymlinkChain,
  awaitInFlightWorkspaceFileProducers,
} from "./local-workspace-executor";
import type { ProductTruth } from "./product-truth";
import { listSavedTeardownRuns, loadSavedTeardownRun } from "./rem/index";
import { isObjectRecord, type EvidenceBundle } from "./rem/types";

export interface TeardownValidationCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface TeardownValidationResult {
  ok: boolean;
  score: number;
  checks: TeardownValidationCheck[];
}

export function extractCitedEvidenceIds(text: string): string[] {
  const matches = [...text.matchAll(/\[(E\d+(?:\s*,\s*E\d+)*)\]/g)];
  const ids = matches.flatMap((m) => m[1]!.split(/\s*,\s*/).map((s) => s.trim()));
  return [...new Set(ids.filter(Boolean))];
}

/**
 * Referential-integrity validator for evidence-backed teardown reports:
 * verifies non-empty content and ensures every cited `[E#]` ID resolves
 * to an actual evidence record in the saved `EvidenceBundle`.
 */
export function validateCompetitorTeardownMarkdown(
  markdown: string,
  bundle: Pick<EvidenceBundle, "evidence" | "unknowns">
): TeardownValidationResult {
  const trimmed = String(markdown || "").trim();
  const validIds = new Set(bundle.evidence.map((e) => e.id));
  const cited = extractCitedEvidenceIds(trimmed);
  const dangling = cited.filter((id) => !validIds.has(id));
  const requiresCitations = bundle.evidence.length > 0;

  const checks: TeardownValidationCheck[] = [
    {
      name: "non_empty_content",
      ok: trimmed.length > 0,
      detail: trimmed.length > 0 ? "Teardown markdown is non-empty" : "Teardown markdown is empty",
    },
    {
      name: "citations_resolve",
      ok: dangling.length === 0 && (!requiresCitations || cited.length > 0),
      detail:
        dangling.length > 0
          ? `Unknown evidence IDs cited: ${dangling.join(", ")}`
          : requiresCitations && cited.length === 0
          ? "Bundle contains collected evidence items, but report cites zero [E#] evidence IDs"
          : `${cited.length} [E#] citations verified against bundle`,
    },
  ];

  const passedCount = checks.filter((c) => c.ok).length;
  return {
    ok: passedCount === checks.length,
    score: Math.round((passedCount / checks.length) * 100) / 100,
    checks,
  };
}

export interface DeliverableViolation {
  gate: "empty_deliverable" | "invalid_artifact_path" | "dangling_citation";
  message: string;
}

export interface DeliverableValidationResult {
  valid: boolean;
  violations: DeliverableViolation[];
  fixSummary?: string;
}

const IDENTITY_METADATA_KEYS: ReadonlySet<string> = new Set([
  "agent_role",
  "agent_name",
  "artifact_kind",
]);

const SINGLE_FILE_PATH_KEYS = [
  "markdown_path",
  "file_path",
  "report_path",
  "artifact_path",
  "video_path",
  "deck_path",
  "image_path",
  "asset_path",
] as const;

const MULTI_FILE_PATH_KEYS = [
  "media_files",
  "media_paths",
  "asset_paths",
] as const;

function analyzeStructuredPayload(payload: Record<string, unknown>): {
  strings: string[];
  hasPrimitiveData: boolean;
} {
  const strings: string[] = [];
  let hasPrimitiveData = false;

  const visit = (val: unknown, depth: number) => {
    if (depth > 5 || val === null || val === undefined) return;
    if (typeof val === "string") {
      const clean = val.trim();
      if (clean) {
        strings.push(clean);
        hasPrimitiveData = true;
      }
      return;
    }
    if (typeof val === "boolean") {
      hasPrimitiveData = true;
      return;
    }
    if (typeof val === "number" && Number.isFinite(val)) {
      hasPrimitiveData = true;
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) visit(item, depth + 1);
      return;
    }
    if (isObjectRecord(val)) {
      for (const [k, v] of Object.entries(val)) {
        if (IDENTITY_METADATA_KEYS.has(k)) continue;
        visit(v, depth + 1);
      }
    }
  };

  visit(payload, 0);
  return { strings, hasPrimitiveData };
}

function collectReferencedPathStrings(payload: Record<string, unknown>): string[] {
  const rawPaths: string[] = [];
  for (const key of SINGLE_FILE_PATH_KEYS) {
    const val = payload[key];
    if (typeof val === "string" && val.trim()) {
      rawPaths.push(val.trim());
    }
  }
  for (const key of MULTI_FILE_PATH_KEYS) {
    const val = payload[key];
    if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === "string" && item.trim()) {
          rawPaths.push(item.trim());
        }
      }
    }
  }
  return [...new Set(rawPaths)];
}

async function inspectReferencedWorkspaceFiles(
  projectPath: string,
  payload: Record<string, unknown>
): Promise<{
  validFileCount: number;
  textContents: string[];
  pathErrors: string[];
}> {
  const candidates = collectReferencedPathStrings(payload);
  const rootAbs = path.resolve(projectPath);
  let validFileCount = 0;
  const textContents: string[] = [];
  const pathErrors: string[] = [];

  for (const rawCandidate of candidates) {
    if (/^https?:\/\//i.test(rawCandidate)) {
      continue;
    }
    const normalizedRel = rawCandidate.replace(/^agent-files\/+/i, "").replace(/^\/+/, "");
    const targetAbs = path.resolve(rootAbs, normalizedRel);
    if (
      !normalizedRel ||
      normalizedRel.includes("..") ||
      (targetAbs !== rootAbs && !targetAbs.startsWith(rootAbs + path.sep))
    ) {
      pathErrors.push(
        `Referenced artifact path "${rawCandidate}" resolves outside the workspace root.`
      );
      continue;
    }

    try {
      await assertNoSymlinkChain(rootAbs, targetAbs);
    } catch (err) {
      pathErrors.push(
        `Referenced artifact path "${normalizedRel}" traverses a symlink (${
          err instanceof Error ? err.message : String(err)
        }).`
      );
      continue;
    }

    if (!fsSync.existsSync(targetAbs)) {
      await awaitInFlightWorkspaceFileProducers(rootAbs, 15_000);
      if (fsSync.existsSync(targetAbs)) {
        try {
          await assertNoSymlinkChain(rootAbs, targetAbs);
        } catch (err) {
          pathErrors.push(
            `Referenced artifact path "${normalizedRel}" traverses a symlink (${
              err instanceof Error ? err.message : String(err)
            }).`
          );
          continue;
        }
      }
    }

    if (!fsSync.existsSync(targetAbs)) {
      pathErrors.push(
        `Referenced artifact file "${normalizedRel}" does not exist on disk. Write the file before registering the artifact.`
      );
      continue;
    }

    try {
      const stat = await fs.stat(targetAbs);
      if (!stat.isFile()) {
        pathErrors.push(`Referenced artifact path "${normalizedRel}" is a directory, not a file.`);
        continue;
      }
      if (stat.size === 0) {
        pathErrors.push(`Referenced artifact file "${normalizedRel}" is empty (0 bytes).`);
        continue;
      }
      validFileCount++;
      if (/\.(?:md|mdx|txt|json|csv|html)$/i.test(normalizedRel) && stat.size <= 512 * 1024) {
        textContents.push(await fs.readFile(targetAbs, "utf-8"));
      }
    } catch {
      pathErrors.push(`Referenced artifact file "${normalizedRel}" could not be read on disk.`);
    }
  }

  return { validFileCount, textContents, pathErrors };
}

/**
 * Universal structural and referential-integrity validator for Blackboard deliverables and approvals.
 * Enforces file existence/confinement across all artifact kinds, structured non-empty payloads,
 * and `[E#]` referential integrity against saved teardown EvidenceBundles—never hardcoded prose word bans.
 */
export async function validateCompanyDeliverable(params: {
  projectPath: string;
  kind: string;
  title?: string;
  payload?: Record<string, unknown>;
  productTruth?: ProductTruth | null;
}): Promise<DeliverableValidationResult> {
  const normKind = params.kind.trim().toLowerCase();
  const payload = params.payload ?? {};
  const semanticKind =
    typeof payload.artifact_kind === "string" && payload.artifact_kind.trim()
      ? payload.artifact_kind.trim().toLowerCase()
      : normKind;

  const violations: DeliverableViolation[] = [];
  const fileInspection = await inspectReferencedWorkspaceFiles(params.projectPath, payload);
  for (const pathErr of fileInspection.pathErrors) {
    violations.push({
      gate: "invalid_artifact_path",
      message: pathErr,
    });
  }

  const { strings: inlineStrings, hasPrimitiveData } = analyzeStructuredPayload(payload);
  const hasAnyContent =
    hasPrimitiveData ||
    fileInspection.validFileCount > 0 ||
    fileInspection.textContents.some((t) => t.trim().length > 0);

  if (!hasAnyContent) {
    violations.push({
      gate: "empty_deliverable",
      message: `Deliverable payload for "${semanticKind}" contains no content or valid artifact file.`,
    });
  }

  // Referential integrity on `[E#]` evidence citations when bound to a teardown bundle
  const combinedText = [
    typeof params.title === "string" ? params.title : "",
    ...inlineStrings,
    ...fileInspection.textContents,
  ]
    .filter(Boolean)
    .join("\n\n");

  const citedIds = extractCitedEvidenceIds(combinedText);
  const explicitRunId =
    (typeof payload.runId === "string" && payload.runId.trim()) ||
    (typeof payload.run_id === "string" && payload.run_id.trim()) ||
    "";
  const domainRef =
    (typeof payload.competitor_domain === "string" && payload.competitor_domain.trim()) ||
    (typeof payload.domain === "string" && payload.domain.trim()) ||
    "";
  const isTeardownKind = semanticKind === "competitor_teardown";

  if (explicitRunId || isTeardownKind || (citedIds.length > 0 && domainRef)) {
    const lookupKey = explicitRunId || domainRef;
    let bundle: EvidenceBundle | null = null;
    if (lookupKey) {
      bundle = await loadSavedTeardownRun(params.projectPath, lookupKey);
    }
    if (!bundle && !explicitRunId && isTeardownKind) {
      const allRuns = await listSavedTeardownRuns(params.projectPath);
      bundle = allRuns[0] ?? null;
    }

    if (bundle) {
      const validSet = new Set(bundle.evidence.map((e) => e.id));
      const dangling = citedIds.filter((id) => !validSet.has(id));
      if (dangling.length > 0) {
        violations.push({
          gate: "dangling_citation",
          message: `Dangling evidence citation(s) ${dangling
            .map((d) => `[${d}]`)
            .join(", ")} do not exist in teardown run '${bundle.runId}' (valid IDs: E1..E${
            bundle.evidence.length
          }).`,
        });
      } else if ((isTeardownKind || Boolean(explicitRunId)) && bundle.evidence.length > 0 && citedIds.length === 0) {
        violations.push({
          gate: "dangling_citation",
          message: `Teardown run '${bundle.runId}' contains ${bundle.evidence.length} collected evidence item(s), but deliverable cites zero [E#] evidence IDs.`,
        });
      }
    } else if (explicitRunId) {
      violations.push({
        gate: "dangling_citation",
        message: `Deliverable references teardown run "${explicitRunId}", which does not exist in this workspace.`,
      });
    }
  }
  if (violations.length === 0) {
    return { valid: true, violations: [] };
  }

  const fixSummary = [
    `Deliverable validation failed (${violations.length} issue${violations.length === 1 ? "" : "s"}). Fix the following and retry in this turn:`,
    ...violations.map((v, i) => `  ${i + 1}. [${v.gate}] ${v.message}`),
  ].join("\n");

  return {
    valid: false,
    violations,
    fixSummary,
  };
}
