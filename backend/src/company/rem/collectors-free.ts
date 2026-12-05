import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  extractAppIds,
  extractFounderNames,
  extractPeople,
  extractSocials,
  extractUtms,
  isLikelyEmptySpaHtml,
  looksLikeName,
  pageFacts,
  pickKeyPages,
  pricingSignals,
  visibleText,
  type PricingSignals,
} from "./html";
import {
  assertSafePublicUrl,
  fenceUntrustedEvidence,
  safePublicFetchJson,
  safePublicFetchText,
  sanitizeUntrustedInline,
  type SafeFetchOptions,
} from "./http";
import { detectTags, mergeTags, type DetectedTag } from "./tracking";
import {
  brandFromDomain,
  isObjectRecord,
  sameSite,
  type ContentItem,
  type Discovered,
  type EvidenceStore,
  type Founder,
  type FounderHint,
  type FounderHintSource,
  type LogoCandidate,
  type SourceRun,
  type Target,
} from "./types";

export interface ScrapeCreatorsClientLike {
  readonly spent: number;
  readonly budget: number;
  readonly keySource: "vault" | "platform" | "none";
  can(credits?: number): boolean;
  tryReserve(credits?: number): boolean;
  releaseReservation(credits?: number): void;
  get<T = unknown>(
    endpointPath: string,
    params: Record<string, string | number | undefined>
  ): Promise<T | null>;
}

export interface RemCollectorContext {
  target: Target;
  store: EvidenceStore;
  found: Discovered;
  content: ContentItem[];
  sc: ScrapeCreatorsClientLike | null;
  http?: SafeFetchOptions;
  renderSpaHtml?: (url: string) => Promise<string | null>;
  log?: (msg: string) => void;
}

export function addContentItems(
  ctx: RemCollectorContext,
  items: ContentItem[],
  evidenceId?: string
): void {
  for (const item of items) {
    if (ctx.content.some((c) => c.id === item.id)) continue;
    ctx.content.push({
      ...item,
      ...(evidenceId ? { evidence: evidenceId } : {}),
    });
  }
}

export async function runCollectorSource(
  ctx: RemCollectorContext,
  label: string,
  fn: (ctx: RemCollectorContext) => Promise<void>
): Promise<SourceRun> {
  const started = Date.now();
  try {
    await fn(ctx);
    const run: SourceRun = { source: label, status: "ok", ms: Date.now() - started };
    ctx.store.runs.push(run);
    return run;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const run: SourceRun = {
      source: label,
      status: "error",
      reason: sanitizeUntrustedInline(reason, 240),
      ms: Date.now() - started,
    };
    ctx.store.runs.push(run);
    return run;
  }
}

export function tallyStrings(values: Array<string | undefined | null>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const v of values) {
    const clean = (v || "").trim();
    if (!clean) continue;
    counts[clean] = (counts[clean] ?? 0) + 1;
  }
  return Object.fromEntries(
    Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)
  );
}

function findLocalChromiumBinary(): string | null {
  const envBin = process.env.CRBN_CHROMIUM_BIN?.trim();
  if (envBin && fsSync.existsSync(envBin)) return envBin;
  const candidates =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
          "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
          "/usr/local/bin/chromium",
          "/opt/homebrew/bin/chromium",
        ]
      : [
          "/usr/local/bin/chromium",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
          "/usr/bin/google-chrome",
        ];
  for (const bin of candidates) {
    if (fsSync.existsSync(bin)) return bin;
  }
  return null;
}

export async function defaultHeadlessDomRenderer(
  url: string,
  httpOptions?: SafeFetchOptions
): Promise<string | null> {
  await assertSafePublicUrl(url, httpOptions);
  const chromeBin = findLocalChromiumBinary();
  if (!chromeBin) return null;

  const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-rem-spa-"));
  try {
    const proc = Bun.spawn(
      [
        chromeBin,
        "--headless=new",
        `--user-data-dir=${profileDir}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--password-store=basic",
        "--use-mock-keychain",
        "--disable-gpu",
        "--no-sandbox",
        "--virtual-time-budget=3000",
        "--dump-dom",
        url,
      ],
      { stdout: "pipe", stderr: "ignore" }
    );
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {}
    }, 15_000);
    const html = await new Response(proc.stdout).text().finally(() => clearTimeout(timer));
    await proc.exited.catch(() => -1);
    return html.trim().length > 0 ? html.slice(0, 3 * 1024 * 1024) : null;
  } catch {
    return null;
  } finally {
    await fs.rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }
}

const SOCIAL_PROOF_PATTERNS: readonly RegExp[] = [
  /trusted by [^.]{3,60}/i,
  /(?:over|more than|\d[\d,.]*\+?)\s?(?:k|m|million|thousand)?\s?(?:users|customers|teams|companies|creators|founders|downloads|people)[^.]{0,40}/i,
  /as (?:seen|featured) (?:on|in)[^.]{0,80}/i,
  /#1 product of the (?:day|week|month)/i,
  /backed by [^.]{3,60}/i,
  /\d(?:\.\d)?\s?(?:stars?|★)[^.]{0,40}(?:reviews|ratings)/i,
];

function describePricing(p: PricingSignals): string {
  const bits: string[] = [];
  if (p.freePlan) bits.push("free plan");
  if (p.freeTrial) bits.push(p.trialDays ? `${p.trialDays}-day trial` : "free trial");
  if (p.prices.length) bits.push(`prices ${p.prices.slice(0, 4).join(", ")}`);
  if (p.perSeat) bits.push("per seat");
  if (p.usageBased) bits.push("usage/credits");
  if (p.lifetimeDeal) bits.push("lifetime deal");
  if (p.contactSales) bits.push("sales-assisted tier");
  return bits.join(" · ") || "no public pricing found";
}

function recordTrackingEvidence(
  ctx: RemCollectorContext,
  tags: DetectedTag[],
  url: string,
  gtmIds: string[]
): void {
  const pixels = tags.filter((t) => t.category === "ads_pixel" || t.category === "attribution");
  ctx.store.add({
    source: "tracking",
    kind: "observation",
    title: pixels.length
      ? `Ad/attribution pixels: ${pixels.map((p) => p.name).join(", ")}`
      : "No ad pixels detected on homepage (or loaded server-side)",
    url,
    data: { pixels, gtmContainersScanned: gtmIds.slice(0, 2) },
  });
  const rest = tags.filter((t) => !pixels.includes(t));
  if (rest.length > 0) {
    const byCategory: Record<string, string[]> = {};
    for (const t of rest) {
      const label = t.name + (t.ids.length > 0 ? ` (${t.ids.join(", ")})` : "");
      (byCategory[t.category] ??= []).push(label);
    }
    ctx.store.add({
      source: "tracking",
      kind: "observation",
      title: `Marketing stack: ${rest.map((t) => t.name).join(", ")}`,
      url,
      data: { byCategory, tags: rest },
    });
  }
}

export async function collectWebsite(ctx: RemCollectorContext): Promise<void> {
  const { target, store } = ctx;
  if (!target.url) throw new Error("No website URL for this target.");

  const home = await safePublicFetchText(target.url, ctx.http);
  if (home.status >= 400) {
    throw new Error(`Homepage returned HTTP ${home.status}`);
  }
  const finalUrl = home.finalUrl;
  const finalHost = new URL(finalUrl).hostname.replace(/^www\./, "").toLowerCase();
  if (target.domain && finalHost !== target.domain && !finalHost.endsWith(`.${target.domain}`)) {
    target.aliases = [...new Set([...(target.aliases ?? []), target.domain])];
    target.domain = finalHost;
    target.url = new URL(finalUrl).origin;
  } else if (!target.domain) {
    target.domain = finalHost;
  }

  let htmlBody = home.text;
  let facts = pageFacts(htmlBody, finalUrl);
  let renderedViaBrowser = false;

  // Playwright / headless Chromium fallback when static fetch receives an unrendered SPA shell
  if (isLikelyEmptySpaHtml(htmlBody, facts)) {
    const renderer = ctx.renderSpaHtml ?? ((u: string) => defaultHeadlessDomRenderer(u, ctx.http));
    const rendered = await renderer(finalUrl).catch(() => null);
    if (rendered) {
      const renderedFacts = pageFacts(rendered, finalUrl);
      if (renderedFacts.wordCount > facts.wordCount || renderedFacts.h1.length > 0) {
        htmlBody = rendered;
        facts = renderedFacts;
        renderedViaBrowser = true;
      }
    }
  }

  const text = visibleText(htmlBody);
  const titleBrand = facts.title.split(/\s[|–—:-]\s/)[0]?.trim();
  const domainLabel = (target.domain || finalHost).split(".")[0] || "";
  const escapedLabel = domainLabel.replace(/[^a-z0-9-]/gi, "");
  const writtenMatch = escapedLabel
    ? `${facts.title} ${facts.siteName ?? ""} ${facts.description} ${text.slice(0, 4000)}`.match(
        new RegExp(`(?<![A-Za-z0-9])${escapedLabel}(?![A-Za-z0-9])`, "i")
      )?.[0]
    : undefined;

  const resolvedBrand = sanitizeUntrustedInline(
    facts.siteName ||
      (titleBrand && titleBrand.length <= 30 ? titleBrand : "") ||
      (writtenMatch && /[A-Z]/.test(writtenMatch) ? writtenMatch : "") ||
      target.brand ||
      brandFromDomain(target.domain || finalHost),
    60
  );
  ctx.found.brandName = resolvedBrand;
  target.brand = resolvedBrand;

  ctx.found.logos.push(...facts.logos);
  for (const f of facts.jsonLdFounders) {
    ctx.found.founderHints.push({
      name: f.name,
      ...(f.role ? { role: f.role } : {}),
      source: "jsonld",
      ...(f.url?.includes("linkedin.com/in/") ? { linkedin: f.url } : {}),
    });
  }
  for (const f of extractFounderNames(text, resolvedBrand)) {
    ctx.found.founderHints.push({ ...f, source: "website_text" });
  }

  const allLinks = [...facts.links, ...facts.sameAs];
  ctx.found.socials = { ...extractSocials(allLinks), ...ctx.found.socials };
  ctx.found.people = [...new Set([...ctx.found.people, ...extractPeople(allLinks)])];
  const apps = extractAppIds(allLinks);
  ctx.found.appStoreIds = [...new Set([...ctx.found.appStoreIds, ...apps.apple])];
  ctx.found.playIds = [...new Set([...ctx.found.playIds, ...apps.play])];

  const socialProof = SOCIAL_PROOF_PATTERNS.map((re) => text.match(re)?.[0])
    .filter((s): s is string => Boolean(s))
    .map((s) => sanitizeUntrustedInline(s, 120));

  store.add({
    source: "website",
    kind: "observation",
    title: `Homepage positioning: "${sanitizeUntrustedInline(facts.h1[0] || facts.title, 120)}"`,
    url: finalUrl,
    data: {
      title: facts.title,
      metaDescription: facts.description,
      h1: facts.h1,
      h2: facts.h2,
      ctas: facts.ctas,
      lang: facts.lang,
      wordCount: facts.wordCount,
      renderedViaBrowser,
      socialProof,
      rating: facts.rating,
      jsonLdTypes: facts.jsonLdTypes,
    },
  });

  store.add({
    source: "website",
    kind: "observation",
    title: `Linked channels: ${Object.keys(ctx.found.socials).join(", ") || "none found"}`,
    url: finalUrl,
    data: {
      socials: ctx.found.socials,
      people: ctx.found.people,
      appStoreIds: ctx.found.appStoreIds,
      playIds: ctx.found.playIds,
    },
  });

  const utms = extractUtms(facts.links);
  if (utms.length > 0) {
    store.add({
      source: "website",
      kind: "observation",
      title: `${utms.length} tagged links (utm/ref) on homepage`,
      url: finalUrl,
      data: utms,
    });
  }

  // Tracking: page HTML + up to 2 GTM containers
  let tags = detectTags(htmlBody, "page");
  const gtmIds = tags.find((t) => t.id === "gtm")?.ids ?? [];
  const containers = await Promise.allSettled(
    gtmIds.slice(0, 2).map(async (id) => {
      const r = await safePublicFetchText(
        `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(id)}`,
        { ...ctx.http, timeoutMs: 12_000 }
      );
      return r.status === 200 ? detectTags(r.text, id).filter((t) => t.id !== "gtm") : [];
    })
  );
  tags = mergeTags(
    tags,
    ...containers.flatMap((c) => (c.status === "fulfilled" ? [c.value] : []))
  );
  recordTrackingEvidence(ctx, tags, finalUrl, gtmIds);

  // Key pages: pricing / about / affiliate / demo
  const keyPages = pickKeyPages(finalUrl, facts.links);
  store.add({
    source: "website",
    kind: "observation",
    title: `Key pages found: ${Object.keys(keyPages).join(", ") || "none"}`,
    url: finalUrl,
    data: keyPages,
  });

  const wanted = (["pricing", "about", "affiliate", "demo"] as const).filter((k) => keyPages[k]);
  const pages = await Promise.allSettled(
    wanted.map((k) => safePublicFetchText(keyPages[k]!, { ...ctx.http, timeoutMs: 12_000 }))
  );
  let pricingText = /pricing|plans/i.test(finalUrl) ? text : "";

  pages.forEach((p, idx) => {
    const kind = wanted[idx]!;
    if (p.status !== "fulfilled" || p.value.status >= 400) return;
    const subHtml = p.value.text;
    const pf = pageFacts(subHtml, p.value.finalUrl);
    const body = visibleText(subHtml);
    if (kind === "pricing") {
      pricingText = body;
    } else if (kind === "about") {
      ctx.found.people = [...new Set([...ctx.found.people, ...extractPeople(pf.links)])];
      for (const f of pf.jsonLdFounders) {
        ctx.found.founderHints.push({
          name: f.name,
          ...(f.role ? { role: f.role } : {}),
          source: "jsonld",
        });
      }
      for (const f of extractFounderNames(body, resolvedBrand)) {
        ctx.found.founderHints.push({ ...f, source: "website_text" });
      }
      store.add({
        source: "website",
        kind: "observation",
        title: "About/team page",
        url: p.value.finalUrl,
        data: {
          h1: pf.h1,
          h2: pf.h2,
          excerpt: fenceUntrustedEvidence(body.slice(0, 1200), "about_page"),
          linkedinPeople: extractPeople(pf.links),
        },
      });
    } else if (kind === "affiliate") {
      const commission = body.match(
        /\d{1,2}\s?%[^.]{0,60}(?:commission|recurring|lifetime|revenue)/i
      )?.[0];
      store.add({
        source: "website",
        kind: "observation",
        title: "Affiliate / partner program page exists",
        url: p.value.finalUrl,
        data: {
          h1: pf.h1,
          h2: pf.h2,
          excerpt: fenceUntrustedEvidence(body.slice(0, 800), "affiliate_page"),
          ...(commission ? { commission: sanitizeUntrustedInline(commission, 120) } : {}),
        },
      });
    } else if (kind === "demo") {
      store.add({
        source: "website",
        kind: "observation",
        title: "Demo / contact-sales page exists",
        url: p.value.finalUrl,
        data: { h1: pf.h1, ctas: pf.ctas },
      });
    }
  });

  const pricing = pricingSignals(pricingText || text);
  store.add({
    source: "website",
    kind: "derivation",
    title: `Monetization: ${describePricing(pricing)}`,
    url: keyPages.pricing ?? finalUrl,
    data: { ...pricing, pricingPageFound: Boolean(keyPages.pricing) },
  });
}

/* ============================================================================
   SEO, Robots (with Wildcard Fix), llms.txt & Sitemaps (.xml + .xml.gz)
   ============================================================================ */

export const AI_BOTS = [
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "ClaudeBot",
  "Claude-SearchBot",
  "PerplexityBot",
  "Google-Extended",
  "CCBot",
  "Applebot-Extended",
  "Bytespider",
] as const;

export interface RobotsFacts {
  sitemaps: string[];
  aiBots: Record<string, "blocked" | "allowed" | "unspecified">;
  disallowCount: number;
}

export function parseRobots(txt: string): RobotsFacts {
  const sitemaps = [...txt.matchAll(/^\s*sitemap:\s*(\S+)/gim)]
    .map((m) => m[1]!.trim())
    .slice(0, 20);
  const groups: Array<{ agents: string[]; rules: Array<{ allow: boolean; path: string }> }> = [];
  let cur: { agents: string[]; rules: Array<{ allow: boolean; path: string }> } | null = null;

  for (const rawLine of txt.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, "").trim();
    if (!line) continue;
    const ua = line.match(/^user-agent:\s*(.+)$/i);
    if (ua) {
      if (!cur || cur.rules.length > 0) {
        cur = { agents: [], rules: [] };
        groups.push(cur);
      }
      cur.agents.push(ua[1]!.trim().toLowerCase());
      continue;
    }
    const rule = line.match(/^(dis)?allow:\s*(.*)$/i);
    if (rule && cur) {
      cur.rules.push({ allow: !rule[1], path: rule[2]!.trim() });
    }
  }

  const wildcardGroup = groups.find((g) => g.agents.includes("*"));
  const evaluateGroupRoot = (
    g: { rules: Array<{ allow: boolean; path: string }> } | undefined
  ): "blocked" | "allowed" | null => {
    if (!g) return null;
    const blocksRoot = g.rules.some((r) => !r.allow && r.path === "/");
    const allowsRoot = g.rules.some((r) => r.allow && r.path === "/");
    if (blocksRoot && !allowsRoot) return "blocked";
    return "allowed";
  };

  const aiBots: RobotsFacts["aiBots"] = {};
  for (const bot of AI_BOTS) {
    const specificGroup = groups.find((g) => g.agents.includes(bot.toLowerCase()));
    const specificVerdict = evaluateGroupRoot(specificGroup);
    if (specificVerdict) {
      aiBots[bot] = specificVerdict;
    } else {
      const wildcardVerdict = evaluateGroupRoot(wildcardGroup);
      aiBots[bot] = wildcardVerdict === "blocked" ? "blocked" : "unspecified";
    }
  }

  const disallowCount = groups.reduce(
    (sum, g) => sum + g.rules.filter((r) => !r.allow && r.path.length > 0).length,
    0
  );
  return { sitemaps, aiBots, disallowCount };
}

function decodeXmlLoc(raw: string): string {
  return raw
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

export function parseSitemap(xml: string): {
  urls: Array<{ loc: string; lastmod?: string }>;
  children: string[];
} {
  if (/<sitemapindex/i.test(xml)) {
    const children = [...xml.matchAll(/<sitemap>[\s\S]*?<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map(
      (m) => decodeXmlLoc(m[1]!)
    );
    return { urls: [], children };
  }
  const urls = [...xml.matchAll(/<url>([\s\S]*?)<\/url>/gi)]
    .map((m) => {
      const loc = decodeXmlLoc(m[1]!.match(/<loc>\s*([^<\s]+)\s*<\/loc>/i)?.[1] ?? "");
      const lastmod = m[1]!.match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/i)?.[1];
      return { loc, ...(lastmod ? { lastmod } : {}) };
    })
    .filter((u) => Boolean(u.loc));
  return { urls, children: [] };
}

const LOCALE_SEG_RE = /^[a-z]{2}(?:-[a-z]{2})?$/i;

export interface SitemapAnalysis {
  totalUrls: number;
  sections: Array<{
    path: string;
    count: number;
    examples: string[];
    programmatic: boolean;
    freshLast90d: number;
  }>;
  locales: string[];
  patterns: Record<
    | "comparison"
    | "alternatives"
    | "integrations"
    | "templates"
    | "tools"
    | "glossary"
    | "useCases"
    | "locations"
    | "howTo"
    | "listicles",
    number
  >;
  blogPostsLast30d: number;
  blogPostsLast90d: number;
}

function isProgrammaticSection(count: number, slugs: string[]): boolean {
  if (count < 40 || slugs.length === 0) return false;
  const shapes = new Map<string, number>();
  for (const slug of slugs) {
    const shape = slug
      .replace(/[a-z0-9]+/g, "w")
      .replace(/(w-)+w/g, (m) => (m.length > 9 ? "w-…-w" : m));
    shapes.set(shape, (shapes.get(shape) ?? 0) + 1);
  }
  const top = Math.max(...shapes.values());
  return count >= 200 || top / slugs.length > 0.5;
}

export function analyzeSitemap(
  urls: Array<{ loc: string; lastmod?: string }>,
  now = Date.now()
): SitemapAnalysis {
  const sections = new Map<
    string,
    { count: number; examples: string[]; slugs: string[]; fresh: number }
  >();
  const locales = new Set<string>();
  const patterns: SitemapAnalysis["patterns"] = {
    comparison: 0,
    alternatives: 0,
    integrations: 0,
    templates: 0,
    tools: 0,
    glossary: 0,
    useCases: 0,
    locations: 0,
    howTo: 0,
    listicles: 0,
  };
  let blog30 = 0;
  let blog90 = 0;

  for (const { loc, lastmod } of urls) {
    let urlPath: string;
    try {
      urlPath = new URL(loc).pathname.toLowerCase();
    } catch {
      continue;
    }
    let segs = urlPath.split("/").filter(Boolean);
    if (segs[0] && LOCALE_SEG_RE.test(segs[0]) && segs.length > 1) {
      locales.add(segs[0]);
      segs = segs.slice(1);
    }
    const key = segs.length > 1 ? `/${segs[0]}` : segs.length === 1 ? "/(root pages)" : "/";
    const sec = sections.get(key) ?? { count: 0, examples: [], slugs: [], fresh: 0 };
    sec.count++;
    if (sec.examples.length < 4) sec.examples.push(urlPath);
    if (sec.slugs.length < 200) sec.slugs.push(segs[segs.length - 1] ?? "");
    const ageDays = lastmod ? (now - Date.parse(lastmod)) / 86_400_000 : NaN;
    if (ageDays <= 90) sec.fresh++;
    sections.set(key, sec);

    if (/-vs-|\/vs\/|\/compare\//.test(urlPath)) patterns.comparison++;
    if (/alternative/.test(urlPath)) patterns.alternatives++;
    if (/\/integrations?\//.test(urlPath)) patterns.integrations++;
    if (/\/templates?\//.test(urlPath)) patterns.templates++;
    if (/\/(tools?|free-tools?|generators?|calculators?)\//.test(urlPath)) patterns.tools++;
    if (/\/(glossary|dictionary|terms|definitions?|what-is)\b/.test(urlPath)) patterns.glossary++;
    if (/\/(use-cases?|for|solutions?|industries)\//.test(urlPath)) patterns.useCases++;
    if (/\/(locations?|cities|near-me|in-[a-z-]+)\b/.test(urlPath)) patterns.locations++;
    if (/how-to-/.test(urlPath)) patterns.howTo++;
    if (/\/(best|top)-|-best-|top-\d+/.test(urlPath)) patterns.listicles++;
    if (
      /^\/(blog|articles|posts|news|resources|insights|learn|guides?)\b/.test(
        `/${segs[0] ?? ""}`
      ) &&
      segs.length > 1
    ) {
      if (ageDays <= 30) blog30++;
      if (ageDays <= 90) blog90++;
    }
  }

  const ordered = [...sections.entries()]
    .map(([secPath, s]) => ({
      path: secPath,
      count: s.count,
      examples: s.examples,
      programmatic: isProgrammaticSection(s.count, s.slugs),
      freshLast90d: s.fresh,
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 15);

  return {
    totalUrls: urls.length,
    sections: ordered,
    locales: [...locales].slice(0, 30),
    patterns,
    blogPostsLast30d: blog30,
    blogPostsLast90d: blog90,
  };
}

export async function collectSeo(ctx: RemCollectorContext): Promise<void> {
  const { target, store } = ctx;
  if (!target.url) throw new Error("No website URL for SEO scan.");
  const origin = new URL(target.url).origin;

  const [robotsRes, llmsRes] = await Promise.allSettled([
    safePublicFetchText(`${origin}/robots.txt`, { ...ctx.http, timeoutMs: 10_000 }),
    safePublicFetchText(`${origin}/llms.txt`, { ...ctx.http, timeoutMs: 10_000 }),
  ]);
  const robots =
    robotsRes.status === "fulfilled" &&
    robotsRes.value.status === 200 &&
    !/<html/i.test(robotsRes.value.text.slice(0, 500))
      ? parseRobots(robotsRes.value.text)
      : null;
  const llmsRaw =
    llmsRes.status === "fulfilled" &&
    llmsRes.value.status === 200 &&
    !/<html/i.test(llmsRes.value.text.slice(0, 500))
      ? llmsRes.value.text
      : null;

  const seen = new Set<string>();
  const urls: Array<{ loc: string; lastmod?: string }> = [];
  const crawlSitemaps = async (seeds: string[]) => {
    const queue = [...seeds];
    while (queue.length > 0 && seen.size < 25 && urls.length < 50_000) {
      const sm = queue.shift()!;
      if (seen.has(sm)) continue;
      seen.add(sm);
      try {
        const r = await safePublicFetchText(sm, {
          ...ctx.http,
          timeoutMs: 15_000,
          maxBytes: 20 * 1024 * 1024,
          acceptGzipBody: true,
        });
        if (r.status !== 200 || !/<(urlset|sitemapindex)/i.test(r.text.slice(0, 2000))) continue;
        const parsed = parseSitemap(r.text);
        queue.push(...parsed.children.slice(0, 40));
        urls.push(...parsed.urls);
      } catch {
        // skip unreachable or SSRF-rejected sitemap URLs
      }
    }
  };

  await crawlSitemaps(robots?.sitemaps ?? []);
  for (const fallback of ["sitemap.xml", "sitemap_index.xml", "sitemap-index.xml"]) {
    if (urls.length > 0) break;
    await crawlSitemaps([`${origin}/${fallback}`]);
  }

  const analysis = analyzeSitemap(urls);
  store.add({
    source: "seo",
    kind: "derivation",
    title: urls.length
      ? `Sitemap: ${analysis.totalUrls.toLocaleString("en-US")} URLs, ${
          analysis.sections.filter((s) => s.programmatic).length
        } programmatic page families, ${analysis.blogPostsLast90d} content updates in 90d`
      : "No readable sitemap found",
    ...(seen.size > 0 ? { url: [...seen][0] } : {}),
    data: { ...analysis, sitemapsRead: [...seen].slice(0, 10) },
  });

  const blockedBots = robots
    ? Object.entries(robots.aiBots)
        .filter(([, v]) => v === "blocked")
        .map(([k]) => k)
    : [];
  store.add({
    source: "seo",
    kind: "observation",
    title: `AI-search stance: ${llmsRaw ? "has llms.txt" : "no llms.txt"}; ${
      robots ? blockedBots.join(", ") || "no AI bots blocked" : "robots.txt missing"
    }`,
    url: `${origin}/robots.txt`,
    data: {
      robots,
      llmsTxt: llmsRaw ? fenceUntrustedEvidence(llmsRaw.slice(0, 1500), "llms_txt") : null,
    },
  });

  if (ctx.sc && target.domain && ctx.sc.can(1)) {
    const res = await ctx.sc
      .get<{ results?: Array<{ title?: string; url?: string; description?: string }> }>(
        "/v1/google/search",
        { query: `site:${target.domain}` }
      )
      .catch(() => null);
    const results = (res?.results ?? []).slice(0, 10).map((r) => ({
      title: sanitizeUntrustedInline(String(r.title || ""), 160),
      url: String(r.url || ""),
      description: sanitizeUntrustedInline(String(r.description || ""), 280),
    }));
    if (results.length > 0) {
      store.add({
        source: "seo",
        kind: "observation",
        title: `Top Google results for site:${target.domain}`,
        url: `https://www.google.com/search?q=site:${target.domain}`,
        data: results,
      });
    }
  }
}

/* ============================================================================
   Apple EU DSA Ad Repository (Keyless)
   ============================================================================ */

const APPLE_ADS_API = "https://adrepository.apple.com/api/v1";
const APPLE_ADS_PAGE_SIZE = 50;

interface AppleRepoAd {
  adId: string;
  appId: number;
  appName: string;
  developerId: number;
  developerName: string;
  placement: string;
  format: string;
  countryOrRegion: string;
  audienceRefinement?: Record<string, boolean | string>;
  firstImpressionDate?: string;
  lastImpressionDate?: string;
  defaultLanguageTag?: string;
  adBanner?: {
    subtitle?: string | null;
    promotionalText?: string | null;
    iconPictureUrl?: string | null;
  };
  adAssets?: Array<{ videoUrl?: string | null; pictureUrl?: string | null; orientation?: string }>;
}

interface AppleRepoResponse {
  pagination?: { totalResults?: number };
  dataStartDate?: string;
  dataEndDate?: string;
  data?: AppleRepoAd[];
}

export async function collectAppleAds(ctx: RemCollectorContext): Promise<void> {
  const { store, found, target } = ctx;
  const fromAppstoreEv = store
    .bySource("appstore")
    .map((e) => (isObjectRecord(e.data) && typeof e.data.appId === "string" ? e.data.appId : ""));
  const appIds = [
    ...new Set([target.appleId, ...found.appStoreIds, ...fromAppstoreEv].filter(Boolean) as string[]),
  ].slice(0, 2);
  const manualUrl = "https://adrepository.apple.com/";

  if (appIds.length === 0) {
    store.unknown({
      channel: "paid_apple",
      reason: "No iOS app found for this company, so Apple Search Ads were not checked",
      manualCheck: manualUrl,
    });
    return;
  }

  const fetchPage = async (appId: string, pageNum: number): Promise<AppleRepoResponse | null> => {
    const ql = encodeURIComponent(`type==APP;id==${appId};datePreset==LAST_YEAR`);
    const r = await safePublicFetchJson<AppleRepoResponse>(
      `${APPLE_ADS_API}/ad-repository-ads?ql=${ql}&offset=${pageNum}&limit=${APPLE_ADS_PAGE_SIZE}`,
      { ...ctx.http, timeoutMs: 25_000 }
    ).catch(() => ({ ok: false, data: null }));
    return r.data;
  };

  for (const appId of appIds) {
    const first = await fetchPage(appId, 0);
    const total = first?.pagination?.totalResults ?? (first?.data ?? []).length;
    if (!first || !total) {
      store.add({
        source: "apple_ads",
        kind: "observation",
        title: `Apple Search Ads: no ads for app ${appId} in Apple's EU Ad Repository (last year)`,
        url: manualUrl,
        data: {
          appId,
          note: "The repository covers EU countries only; ads elsewhere are not visible.",
        },
      });
      continue;
    }

    const lastPage = Math.max(0, Math.ceil(total / APPLE_ADS_PAGE_SIZE) - 1);
    const extraPages = [...new Set([Math.floor(lastPage / 2), lastPage])]
      .filter((n) => n > 0)
      .slice(0, 2);
    const extraResults: Array<AppleRepoResponse | null> = [];
    for (const p of extraPages) {
      const res = (await fetchPage(appId, p)) ?? (await fetchPage(appId, p));
      extraResults.push(res);
    }

    const seenIds = new Set<string>();
    const ads = [first, ...extraResults]
      .flatMap((r) => r?.data ?? [])
      .filter((a) => Boolean(a?.adId) && !seenIds.has(a.adId) && seenIds.add(a.adId));

    const startDay = first.dataStartDate?.slice(0, 10);
    const endDay = first.dataEndDate?.slice(0, 10);
    const endMs = endDay ? Date.parse(endDay) : Date.now();
    const live = ads.filter(
      (a) => a.lastImpressionDate && endMs - Date.parse(a.lastImpressionDate) <= 7 * 86_400_000
    );
    const firsts = ads
      .map((a) => a.firstImpressionDate?.slice(0, 10))
      .filter((d): d is string => Boolean(d))
      .sort();
    const countTarget = (key: string) =>
      ads.filter((a) => a.audienceRefinement?.[key] === true || a.audienceRefinement?.[key] === "true")
        .length;

    const appName = sanitizeUntrustedInline(ads[0]?.appName || appId, 80);
    const ev = store.add({
      source: "apple_ads",
      kind: "observation",
      title: `Apple Search Ads: ${total.toLocaleString(
        "en-US"
      )} App Store ads for ${appName} in the EU over the last year (${live.length} of ${
        ads.length
      } sampled still serving)`,
      url: manualUrl,
      data: {
        appId,
        appName,
        developer: ads[0]?.developerName,
        totalAdsLastYear: total,
        sampled: ads.length,
        liveInSample: live.length,
        window: { start: startDay, end: endDay },
        firstImpressionInSample: firsts[0],
        startedByMonth: tallyStrings(firsts.map((f) => f.slice(0, 7))),
        countries: tallyStrings(ads.map((a) => a.countryOrRegion)),
        placements: tallyStrings(ads.map((a) => a.placement)),
        formats: tallyStrings(ads.map((a) => a.format)),
        messages: tallyStrings(
          ads.map((a) => sanitizeUntrustedInline(a.adBanner?.subtitle ?? "", 80))
        ),
        promotionalTexts: tallyStrings(
          ads.map((a) => sanitizeUntrustedInline(a.adBanner?.promotionalText ?? "", 120))
        ),
        languages: tallyStrings(ads.map((a) => a.defaultLanguageTag)),
        targeting: {
          age: countTarget("ageTarget"),
          gender: countTarget("genderTarget"),
          location: countTarget("locationTarget"),
          customerType: countTarget("customerTypeTarget"),
          of: ads.length,
        },
        withVideo: ads.filter((a) => (a.adAssets ?? []).some((x) => Boolean(x.videoUrl))).length,
        note: "Apple's Ad Repository covers App Store ads served in EU countries only (DSA).",
      },
    });

    const seenCards = new Set<string>();
    const cards = [...ads]
      .sort((a, b) =>
        String(b.lastImpressionDate || "").localeCompare(String(a.lastImpressionDate || ""))
      )
      .filter((a) => {
        const key = `${a.format}|${a.adBanner?.subtitle || ""}|${
          a.adAssets?.[0]?.pictureUrl ?? a.adAssets?.[0]?.videoUrl ?? ""
        }`;
        if (seenCards.has(key)) return false;
        seenCards.add(key);
        return true;
      })
      .slice(0, 16);

    addContentItems(
      ctx,
      cards.map((a) => {
        const asset =
          (a.adAssets ?? []).find((x) => x.pictureUrl && x.pictureUrl !== "null") ??
          a.adAssets?.[0];
        const days =
          a.firstImpressionDate && a.lastImpressionDate
            ? Math.max(
                1,
                Math.round(
                  (Date.parse(a.lastImpressionDate) - Date.parse(a.firstImpressionDate)) /
                    86_400_000
                )
              )
            : undefined;
        return {
          id: `apple:${a.adId}`,
          platform: "apple_ads",
          kind: "ad",
          url: manualUrl,
          title: sanitizeUntrustedInline(
            `${a.appName} — ${a.adBanner?.subtitle ?? ""}`.replace(/ — $/, ""),
            120
          ),
          text: `${a.format} · ${a.placement
            .replace("APPSTORE_", "")
            .replace(/_/g, " ")
            .toLowerCase()} · ${a.countryOrRegion}`,
          ...(asset?.pictureUrl && asset.pictureUrl !== "null"
            ? { thumb: asset.pictureUrl }
            : a.adBanner?.iconPictureUrl
            ? { thumb: a.adBanner.iconPictureUrl }
            : {}),
          ...(asset?.videoUrl ? { video: asset.videoUrl } : {}),
          author: sanitizeUntrustedInline(a.developerName || "", 80),
          ...(a.firstImpressionDate ? { date: a.firstImpressionDate.slice(0, 10) } : {}),
          status: live.includes(a) ? "active" : "inactive",
          metrics: { ...(days !== undefined ? { runningDays: days } : {}) },
          tags: [a.countryOrRegion, a.format],
        };
      }),
      ev.id
    );
  }

  const brand = found.brandName ?? target.brand ?? "";
  if (brand.length >= 3) {
    const entitiesRes = await safePublicFetchJson<{ data?: Array<{ id: number; name: string }> }>(
      `${APPLE_ADS_API}/ad-repository-entities?name=${encodeURIComponent(brand)}&types=APP&limit=20`,
      { ...ctx.http, timeoutMs: 20_000 }
    ).catch(() => ({ data: null }));
    const others = (entitiesRes.data?.data ?? []).filter((x) => !appIds.includes(String(x.id)));
    if (others.length > 0) {
      store.add({
        source: "apple_ads",
        kind: "observation",
        title: `Apple Search Ads: ${others.length} other apps advertise under names like "${brand}" (copycats or brand bidders)`,
        url: manualUrl,
        data: {
          apps: others.slice(0, 12).map((x) => ({
            appId: x.id,
            name: sanitizeUntrustedInline(x.name, 80),
            appStore: `https://apps.apple.com/app/id${x.id}`,
          })),
        },
      });
    }
  }
}

/* ============================================================================
   Wayback Machine, App Store / Google Play & Hacker News (Keyless)
   ============================================================================ */

export async function collectWayback(ctx: RemCollectorContext): Promise<void> {
  const { target, store } = ctx;
  if (!target.domain) throw new Error("No domain for Wayback history.");
  const cdxUrl = `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(
    target.domain
  )}&output=json&fl=timestamp,statuscode&filter=statuscode:200&collapse=timestamp:6&limit=400`;
  const { data } = await safePublicFetchJson<string[][]>(cdxUrl, {
    ...ctx.http,
    timeoutMs: 25_000,
  });
  const rows = (data ?? [])
    .slice(1)
    .map((r) => r[0]!)
    .filter(Boolean);

  if (rows.length === 0) {
    store.unknown({
      channel: "positioning_history",
      reason: "No Wayback Machine snapshots",
      manualCheck: `https://web.archive.org/web/*/${target.domain}`,
    });
    return;
  }

  const picked = new Set<string>([rows[0]!, rows[rows.length - 1]!]);
  for (const monthsBack of [24, 12, 6]) {
    const d = new Date();
    d.setMonth(d.getMonth() - monthsBack);
    const ym = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`;
    const hit = rows.find((ts) => ts.slice(0, 6) >= ym);
    if (hit) picked.add(hit);
  }

  const snaps = await Promise.allSettled(
    [...picked].sort().map(async (ts) => {
      const r = await safePublicFetchText(
        `https://web.archive.org/web/${ts}id_/https://${target.domain}/`,
        { ...ctx.http, timeoutMs: 20_000 }
      );
      const f = pageFacts(r.text, `https://${target.domain}/`);
      return {
        date: `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}`,
        title: sanitizeUntrustedInline(f.title, 140),
        h1: sanitizeUntrustedInline(f.h1[0] || "", 160),
        description: sanitizeUntrustedInline(f.description, 220),
        ctas: f.ctas.slice(0, 4),
      };
    })
  );
  const history = snaps.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
  store.add({
    source: "wayback",
    kind: "observation",
    title: `Homepage history: first archived ${history[0]?.date ?? rows[0]!.slice(0, 4)}, ${
      rows.length
    } monthly snapshots`,
    url: `https://web.archive.org/web/*/${target.domain}`,
    data: { firstSeen: rows[0], monthlySnapshots: rows.length, history },
  });
}

interface ItunesAppEntry {
  trackId?: number;
  trackName?: string;
  trackViewUrl?: string;
  sellerName?: string;
  sellerUrl?: string;
  artworkUrl512?: string;
  genres?: string[];
  formattedPrice?: string;
  userRatingCount?: number;
  averageUserRating?: number;
  releaseDate?: string;
  currentVersionReleaseDate?: string;
  version?: string;
  releaseNotes?: string;
  description?: string;
  screenshotUrls?: string[];
  contentAdvisoryRating?: string;
}

export async function collectAppStore(ctx: RemCollectorContext): Promise<void> {
  const { target, store, found } = ctx;
  let ids = [...new Set([target.appleId, ...found.appStoreIds].filter(Boolean) as string[])];

  if (ids.length === 0 && found.brandName && target.domain) {
    const searchRes = await safePublicFetchJson<{ results?: ItunesAppEntry[] }>(
      `https://itunes.apple.com/search?entity=software&limit=10&term=${encodeURIComponent(
        found.brandName
      )}`,
      ctx.http
    );
    ids = (searchRes.data?.results ?? [])
      .filter((r) => Boolean(r.sellerUrl && sameSite(r.sellerUrl, target.domain!)))
      .map((r) => String(r.trackId))
      .filter(Boolean);
  }

  if (ids.length > 0) {
    const lookupRes = await safePublicFetchJson<{ results?: ItunesAppEntry[] }>(
      `https://itunes.apple.com/lookup?id=${ids.slice(0, 3).join(",")}`,
      ctx.http
    );
    for (const a of lookupRes.data?.results ?? []) {
      if (!target.url && a.sellerUrl) {
        try {
          const u = new URL(a.sellerUrl);
          target.url = u.origin;
          target.domain = u.hostname.replace(/^www\./, "").toLowerCase();
        } catch {}
      }
      if (!target.brand && a.trackName) {
        target.brand = sanitizeUntrustedInline(a.trackName, 60);
      }
      if (a.artworkUrl512) {
        found.logos.push({ url: a.artworkUrl512, source: "appstore", size: 512 });
      }
      if (a.sellerName && looksLikeName(a.sellerName, target.brand)) {
        found.founderHints.push({
          name: a.sellerName,
          role: "App Store seller",
          source: "appstore_seller",
        });
      }
      const ratingCount = Number(a.userRatingCount ?? 0);
      store.add({
        source: "appstore",
        kind: "observation",
        title: `App Store: ${sanitizeUntrustedInline(a.trackName || "", 80)} — ${ratingCount.toLocaleString(
          "en-US"
        )} ratings, ${typeof a.averageUserRating === "number" ? a.averageUserRating.toFixed(2) : "?"}★`,
        url: a.trackViewUrl,
        data: {
          appId: String(a.trackId ?? ""),
          name: a.trackName,
          seller: a.sellerName,
          sellerUrl: a.sellerUrl,
          genres: a.genres,
          price: a.formattedPrice,
          ratingCount,
          rating: a.averageUserRating,
          firstReleased: a.releaseDate,
          lastUpdated: a.currentVersionReleaseDate,
          version: a.version,
          releaseNotes: sanitizeUntrustedInline(a.releaseNotes || "", 500),
          description: fenceUntrustedEvidence((a.description || "").slice(0, 1200), "appstore"),
          screenshots: (a.screenshotUrls ?? []).length,
          contentRating: a.contentAdvisoryRating,
        },
      });
    }
  }

  const playId = target.playId ?? found.playIds[0];
  if (playId) {
    const playRes = await safePublicFetchText(
      `https://play.google.com/store/apps/details?id=${encodeURIComponent(playId)}&hl=en_US`,
      { ...ctx.http, timeoutMs: 15_000 }
    ).catch(() => null);
    if (playRes && playRes.status === 200) {
      const installs =
        playRes.text.match(/>([\d.,]+[KMB]?\+)<\/div><div[^>]*>Downloads/i)?.[1] ??
        playRes.text.match(/"([\d,]+\+)"/)?.[1];
      const pf = pageFacts(playRes.text, playRes.finalUrl);
      store.add({
        source: "appstore",
        kind: "observation",
        title: `Google Play: ${sanitizeUntrustedInline(
          pf.title.replace(/ - Apps on Google Play$/i, ""),
          60
        )}${installs ? ` — ${installs} downloads` : ""}`,
        url: playRes.finalUrl,
        data: { installs, description: sanitizeUntrustedInline(pf.description, 400) },
      });
    }
  }
}

export async function collectHackerNews(ctx: RemCollectorContext): Promise<void> {
  const { target, store } = ctx;
  if (!target.domain) return;
  const { data } = await safePublicFetchJson<{
    nbHits?: number;
    hits?: Array<{
      objectID?: string;
      title?: string;
      points?: number;
      num_comments?: number;
      created_at?: string;
    }>;
  }>(
    `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(
      target.domain
    )}&restrictSearchableAttributes=url&hitsPerPage=30`,
    ctx.http
  );
  const hits = data?.hits ?? [];
  if (hits.length === 0) {
    store.add({
      source: "hackernews",
      kind: "observation",
      title: "No Hacker News submissions of the domain",
      url: `https://hn.algolia.com/?query=${target.domain}`,
      data: [],
    });
    return;
  }
  const top = hits
    .map((h) => ({
      title: sanitizeUntrustedInline(h.title || "", 160),
      points: h.points ?? 0,
      comments: h.num_comments ?? 0,
      date: h.created_at?.slice(0, 10),
      showHN: /^show hn/i.test(h.title ?? ""),
      url: `https://news.ycombinator.com/item?id=${h.objectID}`,
    }))
    .sort((a, b) => b.points - a.points);

  store.add({
    source: "hackernews",
    kind: "observation",
    title: `Hacker News: ${data?.nbHits ?? hits.length} submissions, best ${top[0]!.points} points${
      top.some((t) => t.showHN) ? ", has Show HN launch" : ""
    }`,
    url: `https://hn.algolia.com/?query=${target.domain}`,
    data: top.slice(0, 8),
  });
}

/* ============================================================================
   Wikidata Identity, Logo Ranking & Weighted Founder Confidence Merger
   ============================================================================ */

const WIKIDATA_API = "https://www.wikidata.org/w/api.php";

type WikidataClaims = Record<string, Array<{ mainsnak?: { datavalue?: { value?: unknown } } }>>;

interface WikidataEntity {
  labels?: { en?: { value?: string } };
  descriptions?: { en?: { value?: string } };
  claims?: WikidataClaims;
}

function claimValues(claims: WikidataClaims | undefined, prop: string): unknown[] {
  return (claims?.[prop] ?? [])
    .map((c) => c.mainsnak?.datavalue?.value)
    .filter((v) => v !== undefined && v !== null);
}

function claimEntityIds(claims: WikidataClaims | undefined, prop: string): string[] {
  return claimValues(claims, prop)
    .map((v) => (isObjectRecord(v) && typeof v.id === "string" ? v.id : ""))
    .filter(Boolean);
}

function commonsImageUrl(fileName: string, width: number): string {
  return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(
    fileName
  )}?width=${width}`;
}

export async function collectWikidata(ctx: RemCollectorContext): Promise<void> {
  const { target, found, store } = ctx;
  const brand = found.brandName ?? target.brand;
  if (!brand || !target.domain) return;
  const domains = [target.domain, ...(target.aliases ?? [])];

  const fetchEntities = async (qids: string[]): Promise<Record<string, WikidataEntity>> => {
    if (qids.length === 0) return {};
    const res = await safePublicFetchJson<{ entities?: Record<string, WikidataEntity> }>(
      `${WIKIDATA_API}?action=wbgetentities&ids=${qids
        .slice(0, 50)
        .join("|")}&props=claims|labels|descriptions&languages=en&format=json`,
      ctx.http
    );
    return res.data?.entities ?? {};
  };

  const searchRes = await safePublicFetchJson<{ search?: Array<{ id?: string }> }>(
    `${WIKIDATA_API}?action=wbsearchentities&search=${encodeURIComponent(
      brand
    )}&language=en&format=json&limit=8&type=item`,
    ctx.http
  );
  const candidateIds = (searchRes.data?.search ?? []).map((r) => r.id || "").filter(Boolean);
  const ents = await fetchEntities(candidateIds);
  const match = candidateIds
    .map((id) => ({ id, entity: ents[id] }))
    .find(({ entity }) =>
      claimValues(entity?.claims, "P856").some(
        (u) => typeof u === "string" && domains.some((d) => sameSite(u, d))
      )
    );
  if (!match?.entity) return;

  let org = match;
  const parentIds = [
    ...claimEntityIds(match.entity.claims, "P178"),
    ...claimEntityIds(match.entity.claims, "P127"),
    ...claimEntityIds(match.entity.claims, "P749"),
  ];
  if (claimEntityIds(match.entity.claims, "P112").length === 0 && parentIds.length > 0) {
    const parents = await fetchEntities(parentIds.slice(0, 3));
    const withFounders = parentIds
      .map((id) => ({ id, entity: parents[id] }))
      .find((x) => claimEntityIds(x.entity?.claims, "P112").length > 0);
    if (withFounders?.entity) org = withFounders;
  }

  const founderIds = claimEntityIds(org.entity!.claims, "P112");
  const ceoIds = claimEntityIds(org.entity!.claims, "P169");
  const people = await fetchEntities([...new Set([...founderIds, ...ceoIds])]);

  const founders = founderIds
    .map((id) => {
      const name = people[id]?.labels?.en?.value;
      if (!name) return null;
      const c = people[id]?.claims;
      const xVal = claimValues(c, "P2002")[0];
      const liVal = claimValues(c, "P6634")[0];
      const photoVal = claimValues(c, "P18")[0];
      return {
        name,
        role: ceoIds.includes(id) ? "Founder & CEO" : "Founder",
        ...(typeof xVal === "string" ? { x: xVal } : {}),
        ...(typeof liVal === "string" ? { linkedin: `https://www.linkedin.com/in/${liVal}` } : {}),
        ...(typeof photoVal === "string" ? { photo: commonsImageUrl(photoVal, 256) } : {}),
        wikidata: `https://www.wikidata.org/wiki/${id}`,
      };
    })
    .filter((f): f is NonNullable<typeof f> => f !== null);

  const ceos = ceoIds
    .filter((id) => !founderIds.includes(id))
    .map((id) => {
      const name = people[id]?.labels?.en?.value;
      return name ? { name, role: "CEO" } : null;
    })
    .filter((f): f is NonNullable<typeof f> => f !== null);

  for (const f of founders) {
    found.founderHints.push({
      name: f.name,
      role: f.role,
      source: "wikidata",
      ...(f.linkedin ? { linkedin: f.linkedin } : {}),
      ...(f.x ? { x: f.x } : {}),
      ...(f.photo ? { photo: f.photo } : {}),
    });
  }
  for (const c of ceos) {
    found.founderHints.push({ name: c.name, role: c.role, source: "wikidata" });
  }

  const rawLogo =
    claimValues(match.entity.claims, "P154")[0] ?? claimValues(org.entity!.claims, "P154")[0];
  if (typeof rawLogo === "string" && rawLogo) {
    found.logos.push({ url: commonsImageUrl(rawLogo, 256), source: "wikidata" });
  }
  const orgX = claimValues(match.entity.claims, "P2002")[0];
  if (typeof orgX === "string" && orgX && !found.socials.x) {
    found.socials.x = orgX;
  }

  const rawTime =
    claimValues(org.entity!.claims, "P571")[0] ?? claimValues(match.entity.claims, "P571")[0];
  const inception =
    isObjectRecord(rawTime) && typeof rawTime.time === "string"
      ? rawTime.time.slice(1, 5)
      : "";

  store.add({
    source: "wikidata",
    kind: "observation",
    title: `Wikidata: ${org.entity!.labels?.en?.value ?? brand}${
      inception ? `, founded ${inception}` : ""
    }${founders.length ? ` by ${founders.map((f) => f.name).join(", ")}` : ""}${
      ceos.length ? `; CEO ${ceos.map((c) => c.name).join(", ")}` : ""
    }`,
    url: `https://www.wikidata.org/wiki/${org.id}`,
    data: {
      item: match.id,
      ...(org.id !== match.id ? { organization: org.id } : {}),
      description: org.entity!.descriptions?.en?.value,
      ...(inception ? { inception } : {}),
      founders,
      ceos,
      ...(typeof rawLogo === "string" && rawLogo ? { logo: commonsImageUrl(rawLogo, 256) } : {}),
    },
  });
}

const LOGO_SOURCE_PRIORITY: ReadonlyArray<LogoCandidate["source"]> = [
  "apple-touch-icon",
  "linkedin",
  "appstore",
  "jsonld",
  "icon",
  "instagram",
  "wikidata",
  "og-image",
  "favicon",
];

export function rankLogos(logos: LogoCandidate[], domain?: string): LogoCandidate[] {
  const all = [...logos];
  if (domain) {
    all.push({
      url: `https://www.google.com/s2/favicons?sz=128&domain=${encodeURIComponent(domain)}`,
      source: "favicon",
      size: 128,
    });
  }
  const seen = new Set<string>();
  return all
    .filter((l) => !seen.has(l.url) && seen.add(l.url))
    .sort(
      (a, b) =>
        LOGO_SOURCE_PRIORITY.indexOf(a.source) - LOGO_SOURCE_PRIORITY.indexOf(b.source) ||
        (b.size ?? 0) - (a.size ?? 0)
    )
    .filter(
      (l) =>
        l.source !== "icon" ||
        (l.size ?? 0) >= 96 ||
        /\.svg(\?|$)/i.test(l.url) ||
        !all.some(
          (x) => x.source !== "icon" && x.source !== "favicon" && x.source !== "og-image"
        )
    );
}

/**
 * Tightened source weights: `google_snippet` carries weight 1 (down from upstream REM's 2)
 * so a single uncorroborated search snippet never reaches `medium` confidence or triggers
 * unrelated person scraping on its own.
 */
const FOUNDER_SOURCE_WEIGHTS: Record<FounderHintSource, number> = {
  wikidata: 3,
  jsonld: 3,
  linkedin_search: 2,
  google_snippet: 1,
  website_text: 1,
  site_link: 1,
  appstore_seller: 1,
};

export function mergeFounders(hints: FounderHint[], brand = ""): Founder[] {
  const byKey = new Map<
    string,
    {
      name: string;
      role?: string;
      sources: Set<FounderHintSource>;
      linkedin?: string;
      x?: string;
      photo?: string;
    }
  >();

  for (const h of hints) {
    const cleanName = h.name.trim();
    if (!looksLikeName(cleanName, brand)) continue;
    const key = cleanName
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
    const cur = byKey.get(key) ?? {
      name: cleanName,
      sources: new Set<FounderHintSource>(),
    };
    cur.sources.add(h.source);
    if (!cur.role && h.role) cur.role = h.role;
    if (!cur.linkedin && h.linkedin) cur.linkedin = h.linkedin;
    if (!cur.x && h.x) cur.x = h.x;
    if (!cur.photo && h.photo) cur.photo = h.photo;
    byKey.set(key, cur);
  }

  return [...byKey.values()]
    .map((entry) => {
      const sources = [...entry.sources];
      const score = sources.reduce((sum, s) => sum + (FOUNDER_SOURCE_WEIGHTS[s] ?? 1), 0);
      const confidence: Founder["confidence"] =
        score >= 3 ? "high" : score >= 2 ? "medium" : "low";
      return {
        name: entry.name,
        ...(entry.role ? { role: entry.role } : {}),
        confidence,
        score,
        sources,
        ...(entry.linkedin ? { linkedin: entry.linkedin } : {}),
        ...(entry.x ? { x: { handle: entry.x.replace(/^@/, "") } } : {}),
        ...(entry.photo ? { photo: entry.photo } : {}),
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);
}
