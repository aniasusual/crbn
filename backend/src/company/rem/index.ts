import * as crypto from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  collectAppleAds,
  collectAppStore,
  collectHackerNews,
  collectSeo,
  collectWayback,
  collectWebsite,
  mergeFounders,
  rankLogos,
  runCollectorSource,
  type RemCollectorContext,
} from "./collectors-free";
import {
  collectCommunity,
  collectFounders,
  collectPaid,
  collectSocial,
} from "./collectors-paid";
import { diffEvidenceBundles, formatRunDiffMarkdown, type RunDiff } from "./diff";
import type { SafeFetchOptions } from "./http";
import {
  computeScorecard,
  formatScorecardMarkdown,
  selectTopEngines,
} from "./scorecard";
import {
  ScrapeCreatorsClient,
  resolveScrapeCreatorsCredentials,
} from "./scrapecreators";
import {
  AREAS,
  EvidenceStore,
  isObjectRecord,
  parseTarget,
  type Area,
  type ChannelScore,
  type EvidenceBundle,
  type Founder,
  type SocialHandles,
} from "./types";

export const CRBN_REM_VERSION = "1.0.0";

export interface TeardownOptions {
  projectPath?: string;
  agentId?: string;
  only?: Area[];
  handles?: SocialHandles;
  maxCredits?: number;
  explicitScrapeCreatorsKey?: string;
  env?: Readonly<Record<string, string | undefined>>;
  http?: SafeFetchOptions;
  renderSpaHtml?: (url: string) => Promise<string | null>;
  persistRun?: boolean;
}

function sanitizeDomainSlug(rawDomain: string): string {
  return (
    rawDomain
      .toLowerCase()
      .replace(/^www\./, "")
      .replace(/[^a-z0-9.-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "unknown-domain"
  );
}

export function competitorsArtifactsRoot(projectPath: string): string {
  return path.join(projectPath, "company", "artifacts", "growth", "competitors");
}

export async function saveTeardownBundle(
  projectPath: string,
  bundle: EvidenceBundle
): Promise<{ jsonRelPath: string; markdownRelPath: string }> {
  const domainSlug = sanitizeDomainSlug(bundle.target.domain || bundle.brand || "target");
  const dirAbs = path.join(competitorsArtifactsRoot(projectPath), domainSlug);
  await fs.mkdir(dirAbs, { recursive: true });

  const jsonAbs = path.join(dirAbs, `${bundle.runId}.json`);
  const mdAbs = path.join(dirAbs, `${bundle.runId}-scorecard.md`);
  await fs.writeFile(jsonAbs, JSON.stringify(bundle, null, 2), "utf-8");
  await fs.writeFile(mdAbs, formatScorecardMarkdown(bundle), "utf-8");

  return {
    jsonRelPath: path.posix.join(
      "company/artifacts/growth/competitors",
      domainSlug,
      `${bundle.runId}.json`
    ),
    markdownRelPath: path.posix.join(
      "company/artifacts/growth/competitors",
      domainSlug,
      `${bundle.runId}-scorecard.md`
    ),
  };
}

export async function listSavedTeardownRuns(
  projectPath: string,
  domain?: string
): Promise<EvidenceBundle[]> {
  const root = competitorsArtifactsRoot(projectPath);
  if (!fsSync.existsSync(root)) return [];

  const dirs = domain
    ? [path.join(root, sanitizeDomainSlug(domain.replace(/^https?:\/\//i, "").split("/")[0]!))]
    : (await fs.readdir(root, { withFileTypes: true }))
        .filter((d) => d.isDirectory() && !d.name.startsWith("."))
        .map((d) => path.join(root, d.name));

  const bundles: EvidenceBundle[] = [];
  for (const dir of dirs) {
    if (!fsSync.existsSync(dir)) continue;
    const files = (await fs.readdir(dir)).filter((f) => f.endsWith(".json"));
    for (const file of files) {
      try {
        const parsed = JSON.parse(await fs.readFile(path.join(dir, file), "utf-8"));
        if (isObjectRecord(parsed) && typeof parsed.runId === "string" && Array.isArray(parsed.evidence)) {
          bundles.push(parsed as unknown as EvidenceBundle);
        }
      } catch {}
    }
  }

  return bundles.sort((a, b) => b.generatedAt.localeCompare(a.generatedAt));
}

export async function loadSavedTeardownRun(
  projectPath: string,
  runIdOrDomain: string
): Promise<EvidenceBundle | null> {
  const clean = runIdOrDomain.trim();
  if (!clean) return null;
  const all = await listSavedTeardownRuns(projectPath);
  const byId = all.find((b) => b.runId === clean);
  if (byId) return byId;

  const byDomain = await listSavedTeardownRuns(projectPath, clean);
  return byDomain[0] ?? null;
}

export async function diffCompetitorRuns(
  projectPath: string,
  params: { domain?: string; runA?: string; runB?: string }
): Promise<{ diff: RunDiff; markdown: string }> {
  let bundleA: EvidenceBundle | null = null;
  let bundleB: EvidenceBundle | null = null;

  if (params.runA && params.runB) {
    bundleA = await loadSavedTeardownRun(projectPath, params.runA);
    bundleB = await loadSavedTeardownRun(projectPath, params.runB);
    if (!bundleA || !bundleB) {
      throw new Error(`Could not find both saved teardown runs ('${params.runA}', '${params.runB}').`);
    }
  } else if (params.domain) {
    const runs = await listSavedTeardownRuns(projectPath, params.domain);
    if (runs.length < 2) {
      throw new Error(
        `Need at least 2 saved teardown runs for '${params.domain}' to compute diff (found ${runs.length}).`
      );
    }
    // `runs` is sorted newest-first
    bundleA = runs[1]!;
    bundleB = runs[0]!;
  } else {
    throw new Error("Provide either 'domain' or both 'runA' and 'runB' to diff teardown runs.");
  }

  const diff = diffEvidenceBundles(bundleA, bundleB);
  return { diff, markdown: formatRunDiffMarkdown(diff) };
}

export async function runCompetitorTeardown(
  input: string,
  options: TeardownOptions = {}
): Promise<{
  bundle: EvidenceBundle;
  markdown: string;
  savedPaths?: { jsonRelPath: string; markdownRelPath: string };
}> {
  const target = parseTarget(input);
  const store = new EvidenceStore();
  const maxCredits = options.maxCredits ?? 50;

  const scCreds = await resolveScrapeCreatorsCredentials({
    explicitApiKey: options.explicitScrapeCreatorsKey,
    projectPath: options.projectPath,
    env: options.env,
  });

  const sc =
    scCreds.apiKey && (scCreds.source === "vault" || scCreds.source === "platform")
      ? new ScrapeCreatorsClient({
          apiKey: scCreds.apiKey,
          keySource: scCreds.source,
          budget: maxCredits,
          projectPath: options.projectPath,
          fetchImpl: options.http?.fetchImpl,
        })
      : null;

  const ctx: RemCollectorContext = {
    target,
    store,
    found: {
      socials: { ...(options.handles ?? {}) },
      people: [],
      appStoreIds: [],
      playIds: [],
      logos: [],
      founderHints: [],
    },
    content: [],
    sc,
    http: options.http,
    ...(options.renderSpaHtml ? { renderSpaHtml: options.renderSpaHtml } : {}),
  };

  const wantArea = (area: Area) =>
    !options.only || options.only.length === 0 || options.only.includes(area);

  // 1. App-store link: resolve seller website first so website + domain collectors run
  if (target.kind !== "website") {
    await runCollectorSource(ctx, "appstore", collectAppStore);
  }

  if (target.url) {
    await runCollectorSource(ctx, "website", collectWebsite);
  } else {
    store.runs.push({
      source: "website",
      status: "skipped",
      reason: "No website URL resolved for target",
      ms: 0,
    });
  }

  // 2. Parallel channel collectors sharing the atomic ScrapeCreators budget
  const jobs: Array<[Area, () => Promise<unknown>]> = [
    ["seo", () => runCollectorSource(ctx, "seo", collectSeo)],
    ["history", () => runCollectorSource(ctx, "wayback", collectWayback)],
    [
      "apps",
      async () => {
        if (target.kind === "website") {
          await runCollectorSource(ctx, "appstore", collectAppStore);
        }
        await Promise.all([
          runCollectorSource(ctx, "apple_ads", collectAppleAds),
          runCollectorSource(ctx, "hackernews", collectHackerNews),
        ]);
      },
    ],
    ["paid", () => runCollectorSource(ctx, "paid", collectPaid)],
    ["social", () => runCollectorSource(ctx, "social", collectSocial)],
    ["founders", () => runCollectorSource(ctx, "founders", collectFounders)],
    ["community", () => runCollectorSource(ctx, "community", collectCommunity)],
  ];

  await Promise.all(
    jobs.filter(([area]) => wantArea(area) && Boolean(target.url)).map(([, fn]) => fn())
  );

  if (sc && options.projectPath) {
    await sc.flushPlatformSpend(options.projectPath, options.agentId || "growth");
  }

  const scorecard = computeScorecard(store);
  const engines = selectTopEngines(scorecard);
  const logos = rankLogos(ctx.found.logos, target.domain);
  const foundersEv = store.bySource("founders")[0];
  const founders =
    foundersEv && Array.isArray(foundersEv.data)
      ? (foundersEv.data as Founder[])
      : mergeFounders(ctx.found.founderHints, ctx.found.brandName ?? target.brand);

  const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const runId = `rem_${dateStamp}_${crypto.randomBytes(3).toString("hex")}`;

  const bundle: EvidenceBundle = {
    runId,
    tool: { name: "crbn-rem", version: CRBN_REM_VERSION },
    target,
    generatedAt: new Date().toISOString(),
    brand: ctx.found.brandName ?? target.brand ?? target.domain ?? input,
    discovered: ctx.found,
    scorecard,
    engines,
    evidence: store.items,
    unknowns: store.unknowns,
    sources: store.runs,
    credits: {
      scrapecreators: sc ? sc.spent : null,
      keySource: scCreds.source,
    },
    content: ctx.content,
    identity: {
      ...(logos[0]?.url ? { logo: logos[0].url } : {}),
      logos,
      founders,
    },
  };

  const markdown = formatScorecardMarkdown(bundle);
  let savedPaths: { jsonRelPath: string; markdownRelPath: string } | undefined;
  if (options.projectPath && options.persistRun !== false) {
    savedPaths = await saveTeardownBundle(options.projectPath, bundle);
  }

  return {
    bundle,
    markdown,
    ...(savedPaths ? { savedPaths } : {}),
  };
}

export {
  AREAS,
  computeScorecard,
  diffEvidenceBundles,
  formatRunDiffMarkdown,
  formatScorecardMarkdown,
  selectTopEngines,
};
export type { Area, ChannelScore, EvidenceBundle, RunDiff };
