import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  BANNED_SLOP_PHRASES,
  validateAgainstProductTruth,
  type ProductTruth,
} from "./product-truth";
import { buildProjectContextBundle } from "./project-context";
import { listSavedTeardownRuns, loadSavedTeardownRun } from "./rem/index";
import { isObjectRecord, type EvidenceBundle } from "./rem/types";

const REQUIRED_TEARDOWN_SECTIONS = [
  "TL;DR",
  "Channel scorecard",
  "The engine",
  "Paid",
  "Organic social",
  "SEO",
  "Founders",
  "Reddit",
  "Funnel",
  "Steal this playbook",
  "Unknowns",
] as const;

const INVENTED_AD_SPEND_RE =
  /\$\s?\d[\d,.]*\s?(?:k|m|thousand|million)?\s*(?:\/\s?(?:mo|month|day|wk|week|yr|year))?\s*(?:in|of|on|per month in)?\s*(?:paid\s+)?ad\s+spend\b/gi;

const AI_CONTRAST_TELL_RE =
  /\bit(?:'s| is) not (?:just |about )?[^.!?\n]{2,50},\s*it(?:'s| is)\b/i;

const RAW_UUID_IN_PROSE_RE =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;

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

function extractMarkdownSectionBody(markdown: string, headingNeedle: string): string {
  const lines = markdown.split(/\r?\n/);
  const lowerNeedle = headingNeedle.toLowerCase();
  const startIdx = lines.findIndex(
    (l) => /^#{1,3}\s/.test(l) && l.toLowerCase().includes(lowerNeedle)
  );
  if (startIdx < 0) return "";
  const rest = lines.slice(startIdx + 1);
  const nextHeadingOffset = rest.findIndex((l) => /^#{1,2}\s/.test(l));
  return (nextHeadingOffset < 0 ? rest : rest.slice(0, nextHeadingOffset)).join("\n");
}

export function extractCitedEvidenceIds(text: string): string[] {
  const matches = [...text.matchAll(/\[(E\d+(?:\s*,\s*E\d+)*)\]/g)];
  const ids = matches.flatMap((m) => m[1]!.split(/\s*,\s*/).map((s) => s.trim()));
  return [...new Set(ids.filter(Boolean))];
}

/**
 * Deterministic 6-check validator for competitor marketing teardown reports (`REM` contract).
 */
export function validateCompetitorTeardownMarkdown(
  markdown: string,
  bundle: Pick<EvidenceBundle, "evidence" | "unknowns">
): TeardownValidationResult {
  const validIds = new Set(bundle.evidence.map((e) => e.id));
  const cited = extractCitedEvidenceIds(markdown);
  const dangling = cited.filter((id) => !validIds.has(id));

  const headings = [...markdown.matchAll(/^#{1,3}\s+(.+)$/gm)].map((m) =>
    m[1]!.toLowerCase()
  );
  const missingSections = REQUIRED_TEARDOWN_SECTIONS.filter(
    (sec) => !headings.some((h) => h.includes(sec.toLowerCase()))
  );

  const playbookBody = extractMarkdownSectionBody(markdown, "steal this playbook");
  const playbookSteps = playbookBody.split(/\r?\n/).filter((l) => /^\s*\d+\./.test(l));
  const groundedSteps = playbookSteps.filter((l) => /\[E\d+/.test(l));

  const tldrBody = extractMarkdownSectionBody(markdown, "tl;dr");
  const tldrBullets = tldrBody.split(/\r?\n/).filter((l) => /^\s*[-*]/.test(l));
  const groundedTldr = tldrBullets.filter((l) => /\[E\d+/.test(l));

  const spendFabrications = [...markdown.matchAll(INVENTED_AD_SPEND_RE)].map((m) => m[0]);

  const checks: TeardownValidationCheck[] = [
    {
      name: "citations_resolve",
      ok: dangling.length === 0 && cited.length > 0,
      detail:
        dangling.length > 0
          ? `Unknown evidence IDs cited: ${dangling.join(", ")}`
          : cited.length === 0
          ? "Report cites zero [E#] evidence IDs"
          : `${cited.length} [E#] citations verified`,
    },
    {
      name: "required_sections",
      ok: missingSections.length === 0,
      detail:
        missingSections.length > 0
          ? `Missing required sections: ${missingSections.join(", ")}`
          : "All 11 required sections present",
    },
    {
      name: "playbook_grounded",
      ok:
        playbookSteps.length >= 5 &&
        groundedSteps.length >= Math.ceil(playbookSteps.length * 0.8),
      detail: `${groundedSteps.length}/${playbookSteps.length} playbook steps cite [E#] (need >=5 steps and >=80% cited)`,
    },
    {
      name: "tldr_grounded",
      ok: tldrBullets.length >= 3 && groundedTldr.length === tldrBullets.length,
      detail: `${groundedTldr.length}/${tldrBullets.length} TL;DR bullets cite [E#] (need >=3 bullets and 100% cited)`,
    },
    {
      name: "no_invented_spend",
      ok: spendFabrications.length === 0,
      detail:
        spendFabrications.length > 0
          ? `Invented dollar ad spend figures prohibited: ${spendFabrications.join("; ")}`
          : "Zero invented dollar ad spend figures",
    },
    {
      name: "unknowns_reported",
      ok:
        bundle.unknowns.length === 0 ||
        headings.some((h) => h.includes("unknowns")),
      detail: `${bundle.unknowns.length} unknown channel(s) in bundle`,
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
  gate:
    | "banned_slop"
    | "ai_tell"
    | "stage_guard"
    | "unverified_pricing"
    | "dangling_citation"
    | "invented_ad_spend"
    | "teardown_structure"
    | "uuid_leak";
  message: string;
}

export interface DeliverableValidationResult {
  valid: boolean;
  violations: DeliverableViolation[];
  fixSummary?: string;
}

const CUSTOMER_FACING_KINDS: Record<string, true> = {
  launch_kit: true,
  email_sequence: true,
  ad_campaign: true,
  seo_article: true,
  creator_brief: true,
  proposal: true,
  publish_post: true,
  publish_content: true,
  send_campaign: true,
  send_proposal: true,
  launch_ad_campaign: true,
};

const RESEARCH_KINDS: Record<string, true> = {
  research: true,
  competitor_teardown: true,
  social_intel_report: true,
  competitor_matrix: true,
  voice_of_customer: true,
  prd: true,
};

const EXEMPT_SYSTEM_KINDS: Record<string, true> = {
  git_milestone: true,
  live_url: true,
  bug_reproduction: true,
  release_notes: true,
  demo_video: true,
  carousel_deck: true,
  social_graphic: true,
  ad_creative: true,
};

function collectStringsFromPayload(payload: Record<string, unknown>): string[] {
  const textKeys = [
    "summary",
    "body",
    "text",
    "content",
    "markdown",
    "hook",
    "headline",
    "subheadline",
    "subject",
    "primary_text",
    "caption",
  ];
  const arrayKeys = ["headlines", "primary_texts", "posts", "emails", "tweets", "hooks"];
  const collected: string[] = [];

  for (const k of textKeys) {
    const val = payload[k];
    if (typeof val === "string" && val.trim()) {
      collected.push(val);
    }
  }
  for (const k of arrayKeys) {
    const arr = payload[k];
    if (Array.isArray(arr)) {
      for (const entry of arr) {
        if (typeof entry === "string" && entry.trim()) {
          collected.push(entry);
        } else if (isObjectRecord(entry)) {
          collected.push(...collectStringsFromPayload(entry));
        }
      }
    }
  }
  return collected;
}

async function readReferencedWorkspaceMarkdown(
  projectPath: string,
  payload: Record<string, unknown>
): Promise<string | null> {
  const candidates = [
    payload.markdown_path,
    payload.file_path,
    payload.report_path,
    payload.artifact_path,
  ];
  const relRaw = candidates.find((c): c is string => typeof c === "string" && c.trim().length > 0);
  if (!relRaw) return null;

  const normalizedRel = relRaw.trim().replace(/^agent-files\/+/, "").replace(/^\/+/, "");
  if (!normalizedRel.endsWith(".md") || normalizedRel.includes("..")) return null;

  const rootAbs = path.resolve(projectPath);
  const targetAbs = path.resolve(rootAbs, normalizedRel);
  if (!targetAbs.startsWith(rootAbs + path.sep) || !fsSync.existsSync(targetAbs)) {
    return null;
  }
  try {
    const stat = await fs.stat(targetAbs);
    if (!stat.isFile() || stat.size > 512 * 1024) return null;
    return await fs.readFile(targetAbs, "utf-8");
  } catch {
    return null;
  }
}

async function loadTruthIfAvailable(projectPath: string): Promise<ProductTruth | null> {
  const candidates = [
    path.join(projectPath, "company", "PRODUCT_TRUTH.json"),
    path.join(projectPath, "PRODUCT_TRUTH.json"),
  ];
  for (const p of candidates) {
    if (fsSync.existsSync(p)) {
      try {
        return JSON.parse(await fs.readFile(p, "utf-8")) as ProductTruth;
      } catch {}
    }
  }
  try {
    const bundle = await buildProjectContextBundle(projectPath, path.basename(projectPath));
    return bundle.productTruth;
  } catch {
    return null;
  }
}

export async function validateCompanyDeliverable(params: {
  projectPath: string;
  kind: string;
  title?: string;
  payload?: Record<string, unknown>;
  productTruth?: ProductTruth | null;
}): Promise<DeliverableValidationResult> {
  const normKind = params.kind.trim().toLowerCase();
  if (Object.hasOwn(EXEMPT_SYSTEM_KINDS, normKind)) {
    return { valid: true, violations: [] };
  }

  const payload = params.payload ?? {};
  const semanticKind =
    typeof payload.artifact_kind === "string" && payload.artifact_kind.trim()
      ? payload.artifact_kind.trim().toLowerCase()
      : normKind;

  if (Object.hasOwn(EXEMPT_SYSTEM_KINDS, semanticKind)) {
    return { valid: true, violations: [] };
  }

  const isCustomerFacing = Object.hasOwn(CUSTOMER_FACING_KINDS, semanticKind);
  const isResearch = Object.hasOwn(RESEARCH_KINDS, semanticKind);
  if (!isCustomerFacing && !isResearch) {
    return { valid: true, violations: [] };
  }

  const linkedMarkdown = await readReferencedWorkspaceMarkdown(params.projectPath, payload);
  const inlineParts = [
    typeof params.title === "string" ? params.title : "",
    ...collectStringsFromPayload(payload),
  ].filter(Boolean);
  const combinedProse = [inlineParts.join("\n"), linkedMarkdown ?? ""]
    .filter(Boolean)
    .join("\n\n");

  if (!combinedProse.trim()) {
    return { valid: true, violations: [] };
  }

  const violations: DeliverableViolation[] = [];

  // 1. Customer-facing deliverables: full ProductTruth + Stage + Pricing + AI-Tell + UUID-leak gate
  if (isCustomerFacing) {
    const truth = params.productTruth ?? (await loadTruthIfAvailable(params.projectPath));
    if (truth) {
      const truthCheck = validateAgainstProductTruth(combinedProse, truth);
      for (const v of truthCheck.violations) {
        // Allow competitor comparison copy to mention rival prices if explicitly framed with `vs` or `[E#]`
        if (
          v.gate === "unverified_pricing" &&
          (/\bvs\.?\b|competitor|alternative|\[E\d+\]/i.test(combinedProse))
        ) {
          continue;
        }
        violations.push({
          gate: v.gate,
          message: v.message,
        });
      }
    } else {
      for (const phrase of BANNED_SLOP_PHRASES) {
        const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const m = combinedProse.match(new RegExp(`\\b${escaped}\\b`, "i"));
        if (m) {
          violations.push({
            gate: "banned_slop",
            message: `Remove generic AI filler phrase "${m[0]}". Use concrete product language.`,
          });
        }
      }
    }

    const contrastMatch = combinedProse.match(AI_CONTRAST_TELL_RE);
    if (contrastMatch) {
      violations.push({
        gate: "ai_tell",
        message: `Remove AI contrast-reveal cliché ("${contrastMatch[0]}"); state the concrete capability directly.`,
      });
    }

    const uuidMatch = combinedProse.match(RAW_UUID_IN_PROSE_RE);
    if (uuidMatch) {
      violations.push({
        gate: "uuid_leak",
        message: `Remove raw internal UUID "${uuidMatch[0]}" from customer-facing copy.`,
      });
    }
  }

  // 2. Research & Teardown deliverables: Banned Slop + Zero Invented Ad Spend + [E#] Citation Resolution
  if (isResearch) {
    for (const phrase of BANNED_SLOP_PHRASES) {
      const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const m = combinedProse.match(new RegExp(`\\b${escaped}\\b`, "i"));
      if (m) {
        violations.push({
          gate: "banned_slop",
          message: `Remove generic AI filler phrase "${m[0]}" from research deliverable.`,
        });
      }
    }

    const spendHits = [...combinedProse.matchAll(INVENTED_AD_SPEND_RE)].map((m) => m[0]);
    if (spendHits.length > 0) {
      violations.push({
        gate: "invented_ad_spend",
        message: `Do not invent dollar competitor ad-spend figures (${spendHits.join(
          "; "
        )}). Cite spend proxies such as active ad count and 60+ day running longevity instead.`,
      });
    }

    const citedIds = extractCitedEvidenceIds(combinedProse);
    const runRef =
      (typeof payload.runId === "string" && payload.runId.trim()) ||
      (typeof payload.run_id === "string" && payload.run_id.trim()) ||
      (typeof payload.competitor_domain === "string" && payload.competitor_domain.trim()) ||
      (typeof payload.domain === "string" && payload.domain.trim()) ||
      "";

    if (citedIds.length > 0 || semanticKind === "competitor_teardown" || runRef) {
      let bundle: EvidenceBundle | null = null;
      if (runRef) {
        bundle = await loadSavedTeardownRun(params.projectPath, runRef);
      }
      if (!bundle) {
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
              .join(", ")} do not exist in teardown run '${bundle.runId}' (valid range: E1..E${
              bundle.evidence.length
            }).`,
          });
        }

        const isFullTeardownDoc =
          semanticKind === "competitor_teardown" ||
          Boolean(
            linkedMarkdown &&
              /^#\s+How\s+.+\s+Gets\s+Customers/im.test(linkedMarkdown)
          );
        if (isFullTeardownDoc && linkedMarkdown) {
          const tdCheck = validateCompetitorTeardownMarkdown(linkedMarkdown, bundle);
          for (const check of tdCheck.checks) {
            if (!check.ok && check.name !== "citations_resolve" && check.name !== "no_invented_spend") {
              violations.push({
                gate: "teardown_structure",
                message: `Competitor teardown failed '${check.name}': ${check.detail}`,
              });
            }
          }
        }
      } else if (citedIds.length > 0) {
        violations.push({
          gate: "dangling_citation",
          message: `Deliverable cites ${citedIds
            .map((d) => `[${d}]`)
            .join(", ")}, but no saved crbn_research(source='teardown') run exists in this workspace. Run crbn_research teardown first.`,
        });
      }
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
