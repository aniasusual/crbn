import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import type { ProductTruth } from "./product-truth";
import {
  diffCompetitorRuns,
  loadSavedTeardownRun,
  runCompetitorTeardown,
  type Area,
  type EvidenceBundle,
  type RunDiff,
} from "./rem/index";
import type { SafeFetchOptions } from "./rem/http";
import {
  ScrapeCreatorsClient,
  resolveScrapeCreatorsCredentials,
} from "./rem/scrapecreators";
import { isObjectRecord, type SocialHandles } from "./rem/types";

export type ResearchSource =
  | "reddit"
  | "hn"
  | "youtube"
  | "producthunt"
  | "ad-library"
  | "serp"
  | "seo-audit"
  | "teardown"
  | "diff"
  | "evidence"
  | "content";
export interface ResearchResultItem {
  source: ResearchSource;
  title: string;
  url: string;
  snippet: string;
  author?: string;
  subreddit?: string;
  score?: number;
  comment_count?: number;
  published_at?: string;
  days_active?: number;
  top_comments?: string[];
  metadata?: Record<string, unknown>;
}

export interface SeoAuditCheck {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
  fix?: string;
}

export interface SeoAuditReport {
  score: number;
  passed: number;
  total: number;
  checks: SeoAuditCheck[];
}

export interface CompanyResearchResponse {
  source: ResearchSource;
  query: string;
  fetched_at: string;
  provider_mode: "public_zero_key" | "codebase_local" | "scrapecreators_hybrid" | "rem_free";
  count: number;
  items: ResearchResultItem[];
  seo_audit?: SeoAuditReport;
  teardown?: {
    runId: string;
    brand: string;
    domain?: string;
    keySource: "vault" | "platform" | "none";
    creditsSpent: number | null;
    markdown: string;
    savedPaths?: { jsonRelPath: string; markdownRelPath: string };
    scorecard: EvidenceBundle["scorecard"];
    engines: EvidenceBundle["engines"];
    unknowns: EvidenceBundle["unknowns"];
  };
  diff?: {
    summary: RunDiff;
    markdown: string;
  };
  note?: string;
}

export interface RunResearchOptions {
  source: ResearchSource;
  query?: string;
  url?: string;
  runId?: string;
  runA?: string;
  runB?: string;
  ids?: string[];
  platform?: string;
  sort?: "top" | "newest" | "longest_running";
  areas?: Area[];
  handles?: SocialHandles;
  maxCredits?: number;
  limit?: number;
  minDaysActive?: number;
  includeComments?: boolean;
  projectPath?: string;
  agentId?: string;
  productTruth?: ProductTruth | null;
  fetchImpl?: typeof fetch;
  httpOptions?: SafeFetchOptions;
  renderSpaHtml?: (url: string) => Promise<string | null>;
}

const DEFAULT_USER_AGENT = "80degrees-ResearchBot/1.0 (+https://80degrees.dev)";

function stripHtmlTags(raw: string): string {
  return String(raw || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function clampLimit(limit?: number, fallback = 10): number {
  const n = Number(limit);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(25, Math.floor(n));
}

function buildPullPushSubQueries(rawQuery: string): string[] {
  const cleaned = rawQuery.replace(/[()"]/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return [];
  const orParts = cleaned
    .split(/\s+OR\s+/i)
    .map((p) => p.trim())
    .filter(Boolean);
  if (orParts.length > 1) return orParts.slice(0, 3);
  const words = cleaned.split(" ").filter((w) => w.length >= 2);
  if (words.length <= 2) return [cleaned];
  return [cleaned, words.slice(0, 2).join(" "), `${words[0]} ${words[words.length - 1]}`];
}

async function searchRedditViaPullPush(
  query: string,
  limit: number,
  fetchFn: typeof fetch
): Promise<ResearchResultItem[]> {
  const subQueries = buildPullPushSubQueries(query);
  const items: ResearchResultItem[] = [];
  const seen = new Set<string>();

  const batches = await Promise.all(
    subQueries.map(async (sq) => {
      const ppUrl = `https://api.pullpush.io/reddit/search/submission/?q=${encodeURIComponent(
        sq
      )}&size=${limit}&sort=desc&sort_type=created_utc`;
      const ppRes = await fetchFn(ppUrl, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(25_000),
      }).catch(() => null);
      if (!ppRes || !ppRes.ok) return [];
      const ppJson = (await ppRes.json().catch(() => null)) as {
        data?: Array<{
          title?: string;
          permalink?: string;
          url?: string;
          selftext?: string;
          subreddit?: string;
          author?: string;
          score?: number;
          num_comments?: number;
          created_utc?: number;
        }>;
      } | null;
      return ppJson?.data ?? [];
    })
  );

  for (const batch of batches) {
    for (const d of batch) {
      if (!d?.title) continue;
      const permalink = d.permalink
        ? d.permalink.startsWith("http")
          ? d.permalink
          : `https://www.reddit.com${d.permalink}`
        : d.url || "";
      if (!permalink || seen.has(permalink)) continue;
      seen.add(permalink);
      items.push({
        source: "reddit",
        title: d.title.trim(),
        url: permalink,
        snippet: (d.selftext || "").replace(/\s+/g, " ").trim().slice(0, 320),
        author: d.author,
        subreddit: d.subreddit ? `r/${d.subreddit}` : undefined,
        score: typeof d.score === "number" ? d.score : undefined,
        comment_count: typeof d.num_comments === "number" ? d.num_comments : undefined,
        published_at:
          typeof d.created_utc === "number"
            ? new Date(d.created_utc * 1000).toISOString()
            : undefined,
      });
      if (items.length >= limit) return items;
    }
  }
  return items;
}

export async function searchReddit(
  query: string,
  options?: { limit?: number; includeComments?: boolean; fetchImpl?: typeof fetch }
): Promise<ResearchResultItem[]> {
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const limit = clampLimit(options?.limit, 10);
  const url = `https://www.reddit.com/search.json?q=${encodeURIComponent(query)}&sort=relevance&t=year&limit=${limit}`;

  let res: Response | null = null;
  try {
    res = await fetchFn(url, {
      headers: {
        "User-Agent": DEFAULT_USER_AGENT,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(6000),
    });
  } catch {
    res = null;
  }

  if (!res || !res.ok) {
    if (options?.fetchImpl) {
      throw new Error(`Reddit research query failed (HTTP ${res?.status ?? 0}).`);
    }
    const ppItems: ResearchResultItem[] = await searchRedditViaPullPush(
      query,
      limit,
      fetchFn
    ).catch(() => []);
    if (ppItems.length >= Math.min(3, limit)) {
      return ppItems.slice(0, limit);
    }
    const serpFallback = await searchSerp(`site:reddit.com ${query}`, { limit }).catch(() => []);
    const seen = new Set(ppItems.map((i) => i.url));
    for (const s of serpFallback) {
      if (!/reddit\.com\//i.test(s.url) || seen.has(s.url)) continue;
      seen.add(s.url);
      const subMatch = s.url.match(/reddit\.com\/r\/([^/]+)/i);
      ppItems.push({
        ...s,
        source: "reddit",
        ...(subMatch?.[1] ? { subreddit: `r/${subMatch[1]}` } : {}),
      });
      if (ppItems.length >= limit) break;
    }
    return ppItems;
  }

  const json = (await res.json()) as {
    data?: {
      children?: Array<{
        data?: {
          title?: string;
          permalink?: string;
          url?: string;
          selftext?: string;
          subreddit?: string;
          author?: string;
          score?: number;
          num_comments?: number;
          created_utc?: number;
        };
      }>;
    };
  };

  const children = Array.isArray(json?.data?.children) ? json.data!.children! : [];
  const items: ResearchResultItem[] = [];

  for (const child of children) {
    const d = child?.data;
    if (!d?.title) continue;
    const permalink = d.permalink
      ? `https://www.reddit.com${d.permalink}`
      : d.url || "";
    if (!permalink) continue;

    let topComments: string[] | undefined;
    if (options?.includeComments && d.permalink && items.length < 3) {
      try {
        const cRes = await fetchFn(
          `https://www.reddit.com${d.permalink.replace(/\/$/, "")}.json?limit=5&sort=top`,
          {
            headers: { "User-Agent": DEFAULT_USER_AGENT, Accept: "application/json" },
            signal: AbortSignal.timeout(5000),
          }
        );
        if (cRes.ok) {
          const cData = (await cRes.json()) as Array<{
            data?: { children?: Array<{ data?: { body?: string } }> };
          }>;
          const commentNodes = cData?.[1]?.data?.children || [];
          const extracted = commentNodes
            .map((c) => (typeof c?.data?.body === "string" ? c.data.body.trim() : ""))
            .filter((body) => body.length > 15 && body !== "[deleted]" && body !== "[removed]")
            .slice(0, 3)
            .map((body) => body.slice(0, 280));
          if (extracted.length > 0) topComments = extracted;
        }
      } catch {}
    }

    items.push({
      source: "reddit",
      title: d.title.trim(),
      url: permalink,
      snippet: (d.selftext || "").replace(/\s+/g, " ").trim().slice(0, 320),
      author: d.author,
      subreddit: d.subreddit ? `r/${d.subreddit}` : undefined,
      score: typeof d.score === "number" ? d.score : undefined,
      comment_count: typeof d.num_comments === "number" ? d.num_comments : undefined,
      published_at:
        typeof d.created_utc === "number"
          ? new Date(d.created_utc * 1000).toISOString()
          : undefined,
      ...(topComments ? { top_comments: topComments } : {}),
    });
  }

  return items;
}

export async function searchHackerNews(
  query: string,
  options?: { limit?: number; fetchImpl?: typeof fetch }
): Promise<ResearchResultItem[]> {
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const limit = clampLimit(options?.limit, 10);
  const url = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&tags=(story,ask_hn,show_hn)&hitsPerPage=${limit}`;

  const res = await fetchFn(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`Hacker News research query failed (HTTP ${res.status}).`);
  }

  const json = (await res.json()) as {
    hits?: Array<{
      objectID?: string;
      title?: string;
      url?: string;
      story_text?: string;
      author?: string;
      points?: number;
      num_comments?: number;
      created_at?: string;
    }>;
  };

  const hits = Array.isArray(json?.hits) ? json.hits : [];
  return hits
    .filter((h) => Boolean(h?.title && h?.objectID))
    .map((h) => {
      const hnUrl = `https://news.ycombinator.com/item?id=${h.objectID}`;
      return {
        source: "hn" as const,
        title: String(h.title).trim(),
        url: h.url || hnUrl,
        snippet: stripHtmlTags(h.story_text || "").slice(0, 300),
        author: h.author,
        score: typeof h.points === "number" ? h.points : undefined,
        comment_count: typeof h.num_comments === "number" ? h.num_comments : undefined,
        published_at: h.created_at,
        metadata: { hn_url: hnUrl },
      };
    });
}

export async function searchYouTube(
  query: string,
  options?: { limit?: number; fetchImpl?: typeof fetch }
): Promise<ResearchResultItem[]> {
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const limit = clampLimit(options?.limit, 10);
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;

  const res = await fetchFn(url, {
    headers: {
      "User-Agent": DEFAULT_USER_AGENT,
      "Accept-Language": "en-US,en;q=0.9",
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`YouTube research query failed (HTTP ${res.status}).`);
  }
  const html = await res.text();

  const items: ResearchResultItem[] = [];
  const seen = new Set<string>();
  const videoRegex =
    /"videoRenderer":\{"videoId":"([a-zA-Z0-9_-]{11})"[\s\S]{0,1800}?"title":\{"runs":\[\{"text":"([^"]+)"\}/g;

  for (const m of html.matchAll(videoRegex)) {
    const videoId = m[1];
    const title = m[2].replace(/\\u0026/g, "&").replace(/\\"/g, '"').trim();
    if (!videoId || !title || seen.has(videoId)) continue;
    seen.add(videoId);
    const block = html.slice(m.index ?? 0, (m.index ?? 0) + 2500);
    const channelMatch = block.match(/"ownerText":\{"runs":\[\{"text":"([^"]+)"/);
    const viewMatch = block.match(/"viewCountText":\{"simpleText":"([^"]+)"/);
    items.push({
      source: "youtube",
      title,
      url: `https://www.youtube.com/watch?v=${videoId}`,
      snippet: [channelMatch?.[1], viewMatch?.[1]].filter(Boolean).join(" · "),
      author: channelMatch?.[1],
      metadata: {
        video_id: videoId,
        views: viewMatch?.[1] || null,
      },
    });
    if (items.length >= limit) break;
  }

  return items;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
}

async function searchSerpViaBingRss(
  query: string,
  limit: number,
  fetchFn: typeof fetch
): Promise<ResearchResultItem[]> {
  const rssUrl = `https://www.bing.com/search?q=${encodeURIComponent(query)}&format=rss&setlang=en-US&cc=US&count=${limit}`;
  const rssRes = await fetchFn(rssUrl, {
    headers: {
      "User-Agent": "Mozilla/5.0",
      Accept: "application/rss+xml,application/xml,text/xml",
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!rssRes.ok) return [];
  const xml = await rssRes.text();
  const items: ResearchResultItem[] = [];
  const seen = new Set<string>();
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const block = m[1] || "";
    const title = stripHtmlTags(decodeXmlEntities(block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || ""));
    const link = decodeXmlEntities(block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || "");
    const desc = stripHtmlTags(
      decodeXmlEntities(block.match(/<description>([\s\S]*?)<\/description>/i)?.[1] || "")
    );
    const pubDate = decodeXmlEntities(block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] || "");
    if (!title || !/^https?:\/\//i.test(link) || seen.has(link)) continue;
    seen.add(link);
    items.push({
      source: "serp",
      title,
      url: link,
      snippet: desc.slice(0, 320),
      ...(pubDate ? { published_at: pubDate } : {}),
    });
    if (items.length >= limit) break;
  }
  return items;
}

export async function searchSerp(
  query: string,
  options?: { limit?: number; fetchImpl?: typeof fetch }
): Promise<ResearchResultItem[]> {
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const limit = clampLimit(options?.limit, 10);
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;

  const res = await fetchFn(url, {
    headers: {
      "User-Agent": DEFAULT_USER_AGENT,
      Accept: "text/html",
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    if (options?.fetchImpl) {
      throw new Error(`SERP research query failed (HTTP ${res.status}).`);
    }
    return await searchSerpViaBingRss(query, limit, fetchFn);
  }
  const html = await res.text();

  const items: ResearchResultItem[] = [];
  const seen = new Set<string>();
  const linkMatches = Array.from(
    html.matchAll(/<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)
  );
  const snippetMatches = Array.from(
    html.matchAll(/<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<div[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>/gi)
  );

  for (let i = 0; i < linkMatches.length && items.length < limit; i++) {
    let href = linkMatches[i][1] || "";
    const uddgMatch = href.match(/[?&]uddg=([^&]+)/);
    if (uddgMatch?.[1]) {
      try {
        href = decodeURIComponent(uddgMatch[1]);
      } catch {}
    }
    if (!/^https?:\/\//i.test(href) || seen.has(href)) continue;
    seen.add(href);

    const title = stripHtmlTags(linkMatches[i][2] || "");
    const rawSnippet = snippetMatches[i]?.[1] || snippetMatches[i]?.[2] || "";
    if (!title) continue;
    items.push({
      source: "serp",
      title,
      url: href,
      snippet: stripHtmlTags(rawSnippet).slice(0, 320),
    });
  }

  if (items.length === 0 && !options?.fetchImpl) {
    return await searchSerpViaBingRss(query, limit, fetchFn);
  }

  return items;
}

export async function searchProductHunt(
  query: string,
  options?: { limit?: number; fetchImpl?: typeof fetch }
): Promise<ResearchResultItem[]> {
  const results = await searchSerp(`site:producthunt.com/posts ${query}`, options);
  return results.map((item) => ({
    ...item,
    source: "producthunt" as const,
  }));
}

/**
 * Inspects Meta Ad Library & TikTok Creative Center for active competitor ads,
 * filtering by `minDaysActive` (default 30 days) when start dates are present.
 */
export async function searchAdLibrary(
  query: string,
  options?: { limit?: number; minDaysActive?: number; fetchImpl?: typeof fetch }
): Promise<{ items: ResearchResultItem[]; note?: string }> {
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const limit = clampLimit(options?.limit, 10);
  const minDays =
    typeof options?.minDaysActive === "number" && options.minDaysActive >= 0
      ? options.minDaysActive
      : 30;

  const metaSearchUrl = `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=ALL&q=${encodeURIComponent(query)}&search_type=keyword_unordered`;
  const tiktokSearchUrl = `https://ads.tiktok.com/business/creativecenter/inspiration/topads/pc/en?keyword=${encodeURIComponent(query)}`;

  const items: ResearchResultItem[] = [];
  const nowMs = Date.now();

  try {
    const res = await fetchFn(metaSearchUrl, {
      headers: {
        "User-Agent": DEFAULT_USER_AGENT,
        Accept: "text/html,application/json",
      },
      signal: AbortSignal.timeout(8000),
    });

    if (res.ok) {
      const contentType = res.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        const json = (await res.json()) as {
          ads?: Array<{
            id?: string;
            advertiser?: string;
            hook?: string;
            body?: string;
            start_date?: string;
            url?: string;
            platform?: string;
          }>;
        };
        for (const ad of json.ads || []) {
          const startMs = ad.start_date ? Date.parse(ad.start_date) : NaN;
          const daysActive = Number.isFinite(startMs)
            ? Math.max(0, Math.floor((nowMs - startMs) / 86_400_000))
            : undefined;
          if (daysActive !== undefined && daysActive < minDays) continue;
          items.push({
            source: "ad-library",
            title: `${ad.advertiser || "Competitor"} — ${ad.hook || "Active Ad"}`,
            url: ad.url || metaSearchUrl,
            snippet: (ad.body || ad.hook || "").slice(0, 320),
            author: ad.advertiser,
            published_at: ad.start_date,
            days_active: daysActive,
            metadata: { platform: ad.platform || "meta_ads", ad_id: ad.id || null },
          });
          if (items.length >= limit) break;
        }
      } else {
        const html = await res.text();
        // Parse any embedded JSON ad snapshots when Meta serves SSR payload
        const cardMatches = Array.from(
          html.matchAll(
            /"page_name":"([^"]+)"[\s\S]{0,1200}?"body":\{"text":"([^"]+)"[\s\S]{0,600}?"start_date":(\d{9,11})/g
          )
        );
        for (const m of cardMatches) {
          const advertiser = m[1].replace(/\\"/g, '"').trim();
          const body = m[2].replace(/\\n/g, " ").replace(/\\"/g, '"').trim();
          const startSec = Number(m[3]);
          const daysActive = Math.max(0, Math.floor((nowMs - startSec * 1000) / 86_400_000));
          if (daysActive < minDays) continue;
          items.push({
            source: "ad-library",
            title: `${advertiser} (${daysActive}d active)`,
            url: metaSearchUrl,
            snippet: body.slice(0, 320),
            author: advertiser,
            published_at: new Date(startSec * 1000).toISOString(),
            days_active: daysActive,
            metadata: { platform: "meta_ads" },
          });
          if (items.length >= limit) break;
        }
      }
    }
  } catch {}

  if (items.length === 0) {
    return {
      items: [],
      note: `Zero active ads extracted without a rendered ad-library scraper. Configure SCRAPECREATORS_API_KEY in Vault (or connect Bright Data / Apify MCP) to extract live Meta/TikTok ad creatives for "${query}".`,
    };
  }

  return { items };
}

export async function auditProjectSeoGeo(
  projectPath: string,
  productTruth?: ProductTruth | null
): Promise<SeoAuditReport> {
  const checks: SeoAuditCheck[] = [];

  const indexPath = path.join(projectPath, "index.html");
  const indexHtml = fsSync.existsSync(indexPath)
    ? await fs.readFile(indexPath, "utf-8").catch(() => "")
    : "";

  const hasTitle = /<title[^>]*>[^<]{3,}<\/title>/i.test(indexHtml);
  checks.push({
    id: "html_title",
    label: "Descriptive <title> tag",
    passed: hasTitle,
    detail: hasTitle ? "Found non-empty <title> in index.html." : "Missing or empty <title> in index.html.",
    fix: hasTitle ? undefined : "Add a product-specific <title> tag in index.html.",
  });

  const hasMetaDesc =
    /<meta[^>]+name=["']description["'][^>]+content=["'][^"']{10,}["']/i.test(indexHtml) ||
    /<meta[^>]+content=["'][^"']{10,}["'][^>]+name=["']description["']/i.test(indexHtml);
  checks.push({
    id: "meta_description",
    label: "Meta description tag",
    passed: hasMetaDesc,
    detail: hasMetaDesc ? "Found <meta name='description'>." : "Missing <meta name='description'> in index.html.",
    fix: hasMetaDesc ? undefined : "Add a concise 120-155 character meta description to index.html.",
  });

  const hasOg =
    Boolean(productTruth?.installed_sdks?.has_og_tags) ||
    /property=["']og:(?:title|description|image)["']/i.test(indexHtml);
  checks.push({
    id: "og_tags",
    label: "Open Graph (og:title / og:image) tags",
    passed: hasOg,
    detail: hasOg ? "Open Graph social preview tags detected." : "Missing Open Graph tags for social sharing previews.",
    fix: hasOg ? undefined : "Add og:title, og:description, and og:image tags in index.html.",
  });

  const hasSchemaOrg = /application\/ld\+json/i.test(indexHtml);
  checks.push({
    id: "schema_org",
    label: "schema.org JSON-LD structured data",
    passed: hasSchemaOrg,
    detail: hasSchemaOrg ? "Found application/ld+json block." : "No schema.org JSON-LD structured data found.",
    fix: hasSchemaOrg ? undefined : "Embed SoftwareApplication JSON-LD script in index.html.",
  });

  const hasLlmsTxt =
    Boolean(productTruth?.installed_sdks?.has_llms_txt) ||
    fsSync.existsSync(path.join(projectPath, "public", "llms.txt")) ||
    fsSync.existsSync(path.join(projectPath, "llms.txt"));
  checks.push({
    id: "llms_txt",
    label: "AI Search discovery file (public/llms.txt)",
    passed: hasLlmsTxt,
    detail: hasLlmsTxt ? "Found llms.txt for AI search engines." : "Missing public/llms.txt.",
    fix: hasLlmsTxt ? undefined : "Create public/llms.txt summarizing product capabilities, routes, and pricing from PRODUCT_TRUTH.json.",
  });

  const hasSitemap =
    Boolean(productTruth?.installed_sdks?.has_sitemap) ||
    fsSync.existsSync(path.join(projectPath, "public", "sitemap.xml")) ||
    fsSync.existsSync(path.join(projectPath, "sitemap.xml"));
  checks.push({
    id: "sitemap_xml",
    label: "XML sitemap (public/sitemap.xml)",
    passed: hasSitemap,
    detail: hasSitemap ? "Found sitemap.xml." : "Missing public/sitemap.xml.",
    fix: hasSitemap ? undefined : "Generate public/sitemap.xml listing verified public landing routes.",
  });

  const hasRobots =
    fsSync.existsSync(path.join(projectPath, "public", "robots.txt")) ||
    fsSync.existsSync(path.join(projectPath, "robots.txt"));
  checks.push({
    id: "robots_txt",
    label: "robots.txt crawler directives",
    passed: hasRobots,
    detail: hasRobots ? "Found robots.txt." : "Missing public/robots.txt.",
    fix: hasRobots ? undefined : "Create public/robots.txt referencing sitemap.xml.",
  });

  const passed = checks.filter((c) => c.passed).length;
  const total = checks.length;
  return {
    score: Math.round((passed / total) * 100),
    passed,
    total,
    checks,
  };
}

/**
 * Blueprint Section 3.4 Gate #2 — Research Citation Gate:
 * Ensures external reports / community comparisons cite real URLs returned by crbn-research
 * instead of fabricated links.
 */
export function validateResearchCitations(
  text: string,
  allowedUrls: string[]
): {
  valid: boolean;
  citedUrls: string[];
  unverifiedUrls: string[];
  reason?: string;
} {
  const raw = String(text || "");
  const normalizedAllowed = new Set(
    allowedUrls
      .map((u) => u.trim().replace(/\/+$/, "").toLowerCase())
      .filter(Boolean)
  );
  const foundUrls = Array.from(raw.matchAll(/https?:\/\/[^\s)>"'`]+/gi)).map((m) =>
    m[0].replace(/[.,;:!?]+$/, "")
  );

  if (foundUrls.length === 0) {
    return {
      valid: false,
      citedUrls: [],
      unverifiedUrls: [],
      reason: "Output contains zero cited research URLs from crbn-research.",
    };
  }

  const unverified: string[] = [];
  for (const url of foundUrls) {
    const clean = url.trim().replace(/\/+$/, "").toLowerCase();
    if (!normalizedAllowed.has(clean)) {
      unverified.push(url);
    }
  }

  return {
    valid: unverified.length === 0,
    citedUrls: foundUrls,
    unverifiedUrls: unverified,
    ...(unverified.length > 0
      ? {
          reason: `Found ${unverified.length} URL(s) not returned by crbn-research: ${unverified.join(", ")}`,
        }
      : {}),
  };
}

export async function runCompanyResearch(
  options: RunResearchOptions
): Promise<CompanyResearchResponse> {
  const fetchedAt = new Date().toISOString();
  const query = String(options.query || "").trim();

  if (options.source === "seo-audit") {
    const report = await auditProjectSeoGeo(
      options.projectPath || process.cwd(),
      options.productTruth
    );
    return {
      source: "seo-audit",
      query: query || "codebase",
      fetched_at: fetchedAt,
      provider_mode: "codebase_local",
      count: report.checks.length,
      items: report.checks.map((c) => ({
        source: "seo-audit",
        title: `${c.passed ? "[PASS]" : "[MISSING]"} ${c.label}`,
        url: `file://${c.id}`,
        snippet: c.fix ? `${c.detail} Fix: ${c.fix}` : c.detail,
        metadata: { id: c.id, passed: c.passed },
      })),
      seo_audit: report,
    };
  }
  if (options.source === "teardown") {
    const targetUrl = String(options.url || query).trim();
    if (!targetUrl) {
      return {
        source: "teardown",
        query: "",
        fetched_at: fetchedAt,
        provider_mode: "rem_free",
        count: 0,
        items: [],
        note: "Target domain or URL is required for competitor teardown.",
      };
    }
    const res = await runCompetitorTeardown(targetUrl, {
      projectPath: options.projectPath,
      agentId: options.agentId,
      only: options.areas,
      handles: options.handles,
      maxCredits: options.maxCredits,
      http: {
        ...(options.httpOptions ?? {}),
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      },
      renderSpaHtml: options.renderSpaHtml,
    });
    const items: ResearchResultItem[] = res.bundle.evidence.map((ev) => ({
      source: "teardown",
      title: `[${ev.id}] ${ev.title}`,
      url: ev.url || res.bundle.target.url || targetUrl,
      snippet: JSON.stringify(ev.data).slice(0, 320),
      metadata: { evidence_id: ev.id, rem_source: ev.source, kind: ev.kind },
    }));
    return {
      source: "teardown",
      query: targetUrl,
      fetched_at: fetchedAt,
      provider_mode:
        res.bundle.credits.keySource === "none" ? "rem_free" : "scrapecreators_hybrid",
      count: items.length,
      items,
      teardown: {
        runId: res.bundle.runId,
        brand: res.bundle.brand,
        domain: res.bundle.target.domain,
        keySource: res.bundle.credits.keySource,
        creditsSpent: res.bundle.credits.scrapecreators,
        markdown: res.markdown,
        ...(res.savedPaths ? { savedPaths: res.savedPaths } : {}),
        scorecard: res.bundle.scorecard,
        engines: res.bundle.engines,
        unknowns: res.bundle.unknowns,
      },
    };
  }

  if (options.source === "diff") {
    const rootPath = options.projectPath || process.cwd();
    const domainOrQuery = String(options.url || query).trim() || undefined;
    const diffRes = await diffCompetitorRuns(rootPath, {
      domain: domainOrQuery,
      runA: options.runA,
      runB: options.runB,
    });
    return {
      source: "diff",
      query: domainOrQuery || `${options.runA ?? ""}..${options.runB ?? ""}`,
      fetched_at: fetchedAt,
      provider_mode: "rem_free",
      count: diffRes.diff.metrics.length,
      items: diffRes.diff.metrics.map((m) => ({
        source: "diff",
        title: `${m.name}: ${m.before ?? "—"} -> ${m.after ?? "—"}`,
        url: `rem://${diffRes.diff.toRunId}`,
        snippet: `Delta: ${m.delta ?? "—"}`,
        metadata: m,
      })),
      diff: { summary: diffRes.diff, markdown: diffRes.markdown },
    };
  }

  if (options.source === "evidence") {
    const rootPath = options.projectPath || process.cwd();
    const lookup = String(options.runId || options.url || query).trim();
    const bundle = lookup ? await loadSavedTeardownRun(rootPath, lookup) : null;
    if (!bundle) {
      return {
        source: "evidence",
        query: lookup,
        fetched_at: fetchedAt,
        provider_mode: "rem_free",
        count: 0,
        items: [],
        note: `No saved teardown run found for '${lookup}'. Run source='teardown' first.`,
      };
    }
    const idFilter =
      options.ids && options.ids.length > 0
        ? new Set(options.ids.map((id) => id.trim().toUpperCase()))
        : null;
    const matched = bundle.evidence.filter((ev) => !idFilter || idFilter.has(ev.id.toUpperCase()));
    return {
      source: "evidence",
      query: bundle.runId,
      fetched_at: fetchedAt,
      provider_mode: "rem_free",
      count: matched.length,
      items: matched.map((ev) => ({
        source: "evidence",
        title: `[${ev.id}] (${ev.source}) ${ev.title}`,
        url: ev.url || bundle.target.url || "",
        snippet: JSON.stringify(ev.data).slice(0, 600),
        metadata: { id: ev.id, source: ev.source, kind: ev.kind, data: ev.data },
      })),
    };
  }

  if (options.source === "content") {
    const rootPath = options.projectPath || process.cwd();
    const lookup = String(options.runId || options.url || query).trim();
    const bundle = lookup ? await loadSavedTeardownRun(rootPath, lookup) : null;
    if (!bundle) {
      return {
        source: "content",
        query: lookup,
        fetched_at: fetchedAt,
        provider_mode: "rem_free",
        count: 0,
        items: [],
        note: `No saved teardown run found for '${lookup}'. Run source='teardown' first.`,
      };
    }
    let contentItems = bundle.content.filter(
      (c) => !options.platform || c.platform === options.platform
    );
    if (options.sort === "newest") {
      contentItems = [...contentItems].sort((a, b) =>
        String(b.date ?? "").localeCompare(String(a.date ?? ""))
      );
    } else if (options.sort === "longest_running") {
      contentItems = [...contentItems].sort(
        (a, b) => (b.metrics?.runningDays ?? 0) - (a.metrics?.runningDays ?? 0)
      );
    } else if (options.sort === "top") {
      const scoreOf = (c: (typeof contentItems)[number]) =>
        c.metrics?.views ?? c.metrics?.likes ?? c.metrics?.score ?? c.metrics?.runningDays ?? 0;
      contentItems = [...contentItems].sort((a, b) => scoreOf(b) - scoreOf(a));
    }
    const sliced = contentItems.slice(0, clampLimit(options.limit, 25));
    return {
      source: "content",
      query: bundle.runId,
      fetched_at: fetchedAt,
      provider_mode: "rem_free",
      count: sliced.length,
      items: sliced.map((c) => ({
        source: "content",
        title: c.title || `${c.platform} ${c.kind}`,
        url: c.url,
        snippet: (c.text || "").slice(0, 320),
        author: c.author,
        published_at: c.date,
        days_active: c.metrics?.runningDays,
        metadata: {
          id: c.id,
          platform: c.platform,
          kind: c.kind,
          status: c.status,
          thumb: c.thumb,
          video: c.video,
          metrics: c.metrics,
          tags: c.tags,
          evidence: c.evidence,
        },
      })),
    };
  }

  if (!query) {
    return {
      source: options.source,
      query: "",
      fetched_at: fetchedAt,
      provider_mode: "public_zero_key",
      count: 0,
      items: [],
      note: "Query string is required.",
    };
  }

  let items: ResearchResultItem[] = [];
  let note: string | undefined;
  let providerMode: CompanyResearchResponse["provider_mode"] = "public_zero_key";

  // When no custom mock `fetchImpl` is injected, upgrade ad-library / serp / reddit / youtube via Hybrid ScrapeCreators if configured
  if (!options.fetchImpl) {
    const scCreds = await resolveScrapeCreatorsCredentials({
      projectPath: options.projectPath,
    });
    if (scCreds.apiKey && (scCreds.source === "vault" || scCreds.source === "platform")) {
      const sc = new ScrapeCreatorsClient({
        apiKey: scCreds.apiKey,
        keySource: scCreds.source,
        budget: options.maxCredits ?? 10,
        projectPath: options.projectPath,
      });
      const maxItems = clampLimit(options.limit, 10);

      if (options.source === "ad-library") {
        const minDays = options.minDaysActive ?? 30;
        const search = await sc
          .get<{ searchResults?: unknown[] }>("/v1/facebook/adLibrary/search/companies", {
            query,
          })
          .catch(() => null);
        const firstPage = (search?.searchResults ?? []).filter(isObjectRecord)[0];
        if (firstPage?.page_id) {
          const adsRes = await sc
            .get<{ results?: unknown[] }>("/v1/facebook/adLibrary/company/ads", {
              pageId: String(firstPage.page_id),
              status: "ACTIVE",
            })
            .catch(() => null);
          const nowSec = Date.now() / 1000;
          for (const rawAd of (adsRes?.results ?? []).filter(isObjectRecord)) {
            const startSec = typeof rawAd.start_date === "number" ? rawAd.start_date : 0;
            const daysActive = startSec
              ? Math.max(1, Math.floor((nowSec - startSec) / 86_400))
              : undefined;
            if (daysActive !== undefined && daysActive < minDays) continue;
            const snap = isObjectRecord(rawAd.snapshot) ? rawAd.snapshot : {};
            const bodyObj = isObjectRecord(snap.body) ? snap.body : {};
            items.push({
              source: "ad-library",
              title: `${String(rawAd.page_name ?? firstPage.name ?? query)} (${daysActive ?? "?"}d active)`,
              url:
                typeof rawAd.url === "string"
                  ? rawAd.url
                  : `https://www.facebook.com/ads/library/?id=${String(rawAd.ad_archive_id ?? "")}`,
              snippet: String(bodyObj.text ?? snap.title ?? "").slice(0, 320),
              author: typeof rawAd.page_name === "string" ? rawAd.page_name : undefined,
              days_active: daysActive,
              metadata: { platform: "meta_ads", ad_id: rawAd.ad_archive_id },
            });
            if (items.length >= maxItems) break;
          }
          providerMode = "scrapecreators_hybrid";
        }
      } else if (options.source === "serp" || options.source === "producthunt") {
        const qStr =
          options.source === "producthunt" ? `site:producthunt.com/posts ${query}` : query;
        const serpRes = await sc
          .get<{ results?: Array<{ title?: string; url?: string; description?: string }> }>(
            "/v1/google/search",
            { query: qStr }
          )
          .catch(() => null);
        items = (serpRes?.results ?? []).slice(0, maxItems).map((r) => ({
          source: options.source,
          title: String(r.title ?? "").trim(),
          url: String(r.url ?? "").trim(),
          snippet: String(r.description ?? "").slice(0, 320),
        })).filter((r) => Boolean(r.title && r.url));
        if (items.length > 0) providerMode = "scrapecreators_hybrid";
      }

      if (options.projectPath) {
        await sc.flushPlatformSpend(options.projectPath, options.agentId || "growth");
      }
    }
  }

  if (items.length === 0) {
    switch (options.source) {
      case "reddit":
        items = await searchReddit(query, {
          limit: options.limit,
          includeComments: options.includeComments ?? true,
          fetchImpl: options.fetchImpl,
        });
        break;
      case "hn":
        items = await searchHackerNews(query, {
          limit: options.limit,
          fetchImpl: options.fetchImpl,
        });
        break;
      case "youtube":
        items = await searchYouTube(query, {
          limit: options.limit,
          fetchImpl: options.fetchImpl,
        });
        break;
      case "producthunt":
        items = await searchProductHunt(query, {
          limit: options.limit,
          fetchImpl: options.fetchImpl,
        });
        break;
      case "ad-library": {
        const adRes = await searchAdLibrary(query, {
          limit: options.limit,
          minDaysActive: options.minDaysActive,
          fetchImpl: options.fetchImpl,
        });
        items = adRes.items;
        note = adRes.note;
        break;
      }
      case "serp":
      default:
        items = await searchSerp(query, {
          limit: options.limit,
          fetchImpl: options.fetchImpl,
        });
        break;
    }
  }

  return {
    source: options.source,
    query,
    fetched_at: fetchedAt,
    provider_mode: providerMode,
    count: items.length,
    items,
    ...(note ? { note } : {}),
  };
}
