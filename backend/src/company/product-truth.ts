import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import { isCompanyTestIsolationEnabled } from "./company-runtime-config";

export type ProductStage = "idea_only" | "building" | "live";

export type DeploymentSource =
  | "manual"
  | "blackboard"
  | "github"
  | "repo_config"
  | "none";

export type DeploymentStatus =
  | "live"
  | "auth_protected"
  | "unreachable"
  | "none";

export interface ProductTruthDeployment {
  url: string | null;
  source: DeploymentSource;
  status: DeploymentStatus;
  http_status: number | null;
  checked_at: string | null;
}

export interface ProductTruthBrandTokens {
  primary_color: string | null;
  background_color: string | null;
  accent_color: string | null;
  font_sans: string | null;
  font_mono: string | null;
  logo_mount_path: string | null;
}

export interface ProductTruthRoute {
  path: string;
  kind: "landing" | "app" | "api";
  headline: string | null;
  source_file?: string;
}

export interface ProductTruthPricingTier {
  name: string;
  price: string;
  source_file: string;
}

export interface ProductTruthInstalledSdks {
  analytics: string | null;
  payments: string | null;
  error_monitoring: string | null;
  has_og_tags: boolean;
  has_sitemap: boolean;
  has_llms_txt: boolean;
  ad_pixels: string[];
}

export interface ProductTruthCommit {
  hash: string;
  date: string;
  message: string;
}

export interface ProductTruthReleaseState {
  last_released_commit: string | null;
  last_version: string | null;
  last_released_at: string | null;
  head_commit: string | null;
  unreleased_commit_count: number;
  suggested_git_range: string | null;
}

export interface ProductTruth {
  schema_version: 1;
  updated_at: string;
  stage: ProductStage;
  product_name: string;
  tagline: string;
  founder_initial_prompt: string | null;
  target_buyer: string | null;
  core_pain: string | null;
  brand_tokens: ProductTruthBrandTokens;
  verified_routes: ProductTruthRoute[];
  verified_features: string[];
  pricing_tiers: ProductTruthPricingTier[];
  installed_sdks: ProductTruthInstalledSdks;
  live_url: string | null;
  deployment: ProductTruthDeployment;
  recent_commits: ProductTruthCommit[];
  release_state: ProductTruthReleaseState;
  screenshots: string[];
}

export interface AntiSlopViolation {
  gate: "banned_slop" | "stage_guard" | "unverified_pricing";
  message: string;
  match?: string;
}

export interface AntiSlopValidationResult {
  valid: boolean;
  violations: AntiSlopViolation[];
}

export interface ExtractProductTruthInput {
  projectPath: string;
  productName: string;
  tagline: string;
  founderInitialPrompt?: string;
  hasUserCheckpoints: boolean;
  sourceFiles: Array<{ relPath: string; content: string }>;
  gitCommits: ProductTruthCommit[];
  screenshotMountPaths: string[];
  manualLiveUrl?: string | null;
  blackboardLiveUrl?: string | null;
  githubLiveUrl?: string | null;
  releaseState?: {
    last_released_commit?: string | null;
    last_version?: string | null;
    last_released_at?: string | null;
  } | null;
  probeDeployment?: boolean;
  fetchImpl?: typeof fetch;
}

const PROBE_CACHE_TTL_MS = 5 * 60 * 1000;
const deploymentProbeCache = new Map<
  string,
  { expiresAt: number; status: DeploymentStatus; http_status: number | null; checked_at: string }
>();

export function invalidateDeploymentProbeCache(url?: string | null): void {
  if (url) {
    deploymentProbeCache.delete(url.trim().replace(/\/$/, ""));
  } else {
    deploymentProbeCache.clear();
  }
}

function normalizePublicHttpUrl(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProto);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "0.0.0.0" ||
      host === "example.com" ||
      host.endsWith(".local") ||
      host === "github.com" ||
      host === "www.github.com"
    ) {
      return null;
    }
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

function isLoginWallUrl(urlStr: string): boolean {
  const lower = urlStr.toLowerCase();
  return (
    lower.includes("vercel.com/login") ||
    lower.includes("vercel.com/sso-api") ||
    lower.includes("cloudflareaccess.com") ||
    lower.includes("/_vercel_sso") ||
    lower.includes("accounts.google.com/v3/signin")
  );
}

export async function probeDeploymentUrl(
  rawUrl: string,
  options?: { fetchImpl?: typeof fetch; bypassCache?: boolean }
): Promise<{
  status: DeploymentStatus;
  http_status: number | null;
  checked_at: string;
}> {
  const cleanUrl = rawUrl.trim().replace(/\/$/, "");
  const now = Date.now();
  if (!options?.bypassCache) {
    const cached = deploymentProbeCache.get(cleanUrl);
    if (cached && cached.expiresAt > now) {
      return {
        status: cached.status,
        http_status: cached.http_status,
        checked_at: cached.checked_at,
      };
    }
  }

  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const checkedAt = new Date().toISOString();

  const evaluateResponse = (res: Response): {
    status: DeploymentStatus;
    http_status: number;
  } => {
    const code = res.status;
    const location = res.headers.get("location") || "";
    const finalUrl = res.url || "";
    if (
      code === 401 ||
      code === 403 ||
      (location && isLoginWallUrl(location)) ||
      (finalUrl && isLoginWallUrl(finalUrl))
    ) {
      return { status: "auth_protected", http_status: code };
    }
    if (code >= 200 && code < 400) {
      return { status: "live", http_status: code };
    }
    return { status: "unreachable", http_status: code };
  };

  let result: { status: DeploymentStatus; http_status: number | null; checked_at: string };
  try {
    let res = await fetchFn(cleanUrl, {
      method: "HEAD",
      redirect: "manual",
      signal: AbortSignal.timeout(3000),
    });
    if (res.status === 405 || res.status === 501) {
      res = await fetchFn(cleanUrl, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(3000),
      });
    }
    const evaluated = evaluateResponse(res);
    result = { ...evaluated, checked_at: checkedAt };
  } catch {
    result = { status: "unreachable", http_status: null, checked_at: checkedAt };
  }

  deploymentProbeCache.set(cleanUrl, {
    ...result,
    expiresAt: now + PROBE_CACHE_TTL_MS,
  });
  return result;
}

function discoverRepoConfigLiveUrl(
  sourceFiles: Array<{ relPath: string; content: string }>
): string | null {
  const byPath = new Map(sourceFiles.map((f) => [f.relPath.toLowerCase(), f.content]));

  const indexHtml = byPath.get("index.html") || byPath.get("public/index.html");
  if (indexHtml) {
    const canonical =
      indexHtml.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i) ||
      indexHtml.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["']/i) ||
      indexHtml.match(/<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)["']/i) ||
      indexHtml.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:url["']/i);
    if (canonical?.[1]) {
      const url = normalizePublicHttpUrl(canonical[1]);
      if (url) return url;
    }
  }

  const pkgRaw = byPath.get("package.json");
  if (pkgRaw) {
    try {
      const pkg = JSON.parse(pkgRaw) as { homepage?: unknown };
      if (typeof pkg.homepage === "string") {
        const url = normalizePublicHttpUrl(pkg.homepage);
        if (url) return url;
      }
    } catch {}
  }

  const cname = byPath.get("cname") || byPath.get("public/cname");
  if (cname) {
    const firstLine = cname.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    const url = normalizePublicHttpUrl(firstLine);
    if (url) return url;
  }

  const flyToml = byPath.get("fly.toml");
  if (flyToml) {
    const appMatch = flyToml.match(/^\s*app\s*=\s*["']([a-z0-9-]+)["']/im);
    if (appMatch?.[1]) {
      return `https://${appMatch[1]}.fly.dev`;
    }
  }

  return null;
}

function extractBrandTokens(
  sourceFiles: Array<{ relPath: string; content: string }>
): ProductTruthBrandTokens {
  let primary: string | null = null;
  let background: string | null = null;
  let accent: string | null = null;
  let fontSans: string | null = null;
  let fontMono: string | null = null;
  let logoMountPath: string | null = null;

  for (const file of sourceFiles) {
    const lower = file.relPath.toLowerCase();
    if (
      !logoMountPath &&
      lower.endsWith(".svg") &&
      (lower.includes("logo") || lower === "public/icon.svg" || lower === "public/brand.svg")
    ) {
      logoMountPath = file.relPath;
    }

    if (lower.endsWith(".css") || lower.endsWith(".scss") || lower.includes("tailwind.config")) {
      const content = file.content;
      if (!primary) {
        const m =
          content.match(/--(?:color-)?(?:primary|brand)(?:-\d+)?\s*:\s*(#[0-9a-fA-F]{3,8}|rgb[a]?\([^)]+\)|hsl[a]?\([^)]+\))/i) ||
          content.match(/primary\s*:\s*["'](#[0-9a-fA-F]{3,8})["']/i);
        if (m?.[1]) primary = m[1].trim();
      }
      if (!background) {
        const m =
          content.match(/--(?:color-)?(?:background|bg|surface|paper)(?:-primary)?\s*:\s*(#[0-9a-fA-F]{3,8}|rgb[a]?\([^)]+\)|hsl[a]?\([^)]+\))/i) ||
          content.match(/background\s*:\s*["'](#[0-9a-fA-F]{3,8})["']/i);
        if (m?.[1]) background = m[1].trim();
      }
      if (!accent) {
        const m =
          content.match(/--(?:color-)?accent(?:-\d+)?\s*:\s*(#[0-9a-fA-F]{3,8}|rgb[a]?\([^)]+\)|hsl[a]?\([^)]+\))/i) ||
          content.match(/accent\s*:\s*["'](#[0-9a-fA-F]{3,8})["']/i);
        if (m?.[1]) accent = m[1].trim();
      }
      if (!fontSans) {
        const m =
          content.match(/--font-sans\s*:\s*["']?([^;"',\n]+)/i) ||
          content.match(/font-family\s*:\s*["']?([A-Za-z][A-Za-z0-9\s-]{1,40})["']?\s*,/i);
        if (m?.[1] && !/^(system-ui|-apple-system|sans-serif|serif|monospace|ui-)/i.test(m[1].trim())) {
          fontSans = m[1].trim();
        }
      }
      if (!fontMono) {
        const m = content.match(/--font-mono\s*:\s*["']?([^;"',\n]+)/i);
        if (m?.[1] && !/^(ui-monospace|monospace)/i.test(m[1].trim())) {
          fontMono = m[1].trim();
        }
      }
    }

    if (lower === "index.html" || lower === "public/index.html") {
      const gfUrls = Array.from(
        file.content.matchAll(/fonts\.googleapis\.com\/css2?\?([^"'\s>]+)/gi)
      );
      for (const urlMatch of gfUrls) {
        const query = urlMatch[1] || "";
        for (const famMatch of query.matchAll(/(?:^|&|&amp;)family=([^&"']+)/gi)) {
          const decoded = decodeURIComponent(famMatch[1].replace(/\+/g, " ")).split(":")[0]?.trim();
          if (!decoded) continue;
          if (/mono|code/i.test(decoded)) {
            if (!fontMono) fontMono = decoded;
          } else if (!fontSans) {
            fontSans = decoded;
          }
        }
      }
    }
  }

  return {
    primary_color: primary,
    background_color: background,
    accent_color: accent,
    font_sans: fontSans,
    font_mono: fontMono,
    logo_mount_path: logoMountPath,
  };
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, "&")
    .replace(/&apos;|&#39;|&#x27;/gi, "'")
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&ldquo;|&rdquo;/gi, '"')
    .replace(/&lsquo;|&rsquo;/gi, "'")
    .replace(/&mdash;/gi, "—")
    .replace(/&ndash;/gi, "–")
    .replace(/&nbsp;/gi, " ");
}

function cleanText(raw: string): string {
  return decodeHtmlEntities(raw)
    .replace(/<[^>]+>/g, " ")
    .replace(/\{[^}]*\}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractHeadingsFromContent(content: string): string[] {
  const headings: string[] = [];
  const seen = new Set<string>();
  const matches = content.matchAll(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/gi);
  for (const m of matches) {
    const text = cleanText(m[1] || "");
    if (text.length >= 4 && text.length <= 110 && !seen.has(text.toLowerCase())) {
      seen.add(text.toLowerCase());
      headings.push(text);
    }
  }
  return headings;
}

function extractRoutesAndFeatures(
  sourceFiles: Array<{ relPath: string; content: string }>,
  stage: ProductStage
): { routes: ProductTruthRoute[]; features: string[] } {
  const routesMap = new Map<string, ProductTruthRoute>();
  const featuresSet = new Set<string>();
  let primaryHeadline: string | null = null;

  for (const file of sourceFiles) {
    const rel = file.relPath;
    const lower = rel.toLowerCase();
    const isCode = /\.(tsx|jsx|ts|js|mjs|cjs|html)$/.test(lower);
    if (!isCode) continue;

    const headings = extractHeadingsFromContent(file.content);
    if (!primaryHeadline && headings[0] && !/vite \+ react/i.test(headings[0])) {
      primaryHeadline = headings[0];
    }

    // 1. React Router / TanStack / Wouter route declarations
    for (const m of file.content.matchAll(/<Route[^>]+path=["']([^"']+)["']/gi)) {
      const routePath = m[1]?.trim();
      if (!routePath || routePath === "*") continue;
      if (!routesMap.has(routePath)) {
        routesMap.set(routePath, {
          path: routePath,
          kind: routePath === "/" || routePath.startsWith("/lp/") ? "landing" : "app",
          headline: routePath === "/" ? primaryHeadline : null,
          source_file: rel,
        });
      }
    }
    // 1b. Vanilla SPA pathname checks: location.pathname === '/lp/...' or pathname.startsWith('/lp/...')
    for (const m of file.content.matchAll(
      /\blocation\.pathname\s*(?:===|==|\.startsWith\()\s*["'](\/[a-zA-Z0-9/_-]+)["']/g
    )) {
      const routePath = m[1]?.trim();
      if (routePath && !routePath.startsWith("/api/") && !routesMap.has(routePath)) {
        routesMap.set(routePath, {
          path: routePath,
          kind: routePath === "/" || routePath.startsWith("/lp/") ? "landing" : "app",
          headline: null,
          source_file: rel,
        });
      }
    }

    // 2. Next.js app/ or pages/ file-system routes
    const nextAppMatch = rel.match(/^(?:src\/)?app(\/.*)?\/page\.(tsx|jsx|ts|js)$/i);
    if (nextAppMatch) {
      const routePath = (nextAppMatch[1] || "/").replace(/\/\([^)]+\)/g, "") || "/";
      routesMap.set(routePath, {
        path: routePath,
        kind: routePath === "/" || routePath.startsWith("/lp/") ? "landing" : "app",
        headline: headings[0] || null,
        source_file: rel,
      });
    }

    // 3. Backend / API routes (Express, Hono, Fastify, Bun)
    for (const m of file.content.matchAll(
      /\b(?:app|router)\.(?:get|post|put|patch|delete)\(\s*["'](\/api\/[^"']+)["']/gi
    )) {
      const apiPath = m[1]?.trim();
      if (apiPath && !routesMap.has(apiPath)) {
        routesMap.set(apiPath, {
          path: apiPath,
          kind: "api",
          headline: null,
          source_file: rel,
        });
      }
    }

    if (stage !== "idea_only") {
      for (const h of headings) {
        if (!/^(vite \+ react|welcome|hello world|counter)$/i.test(h)) {
          featuresSet.add(h);
        }
        if (featuresSet.size >= 15) break;
      }
    }
  }

  const hasUiEntry = sourceFiles.some((f) =>
    /(?:^|\/)(?:index\.html|App\.(?:tsx|jsx|ts|js))$/i.test(f.relPath)
  );
  const hasNonApiRoute = Array.from(routesMap.values()).some((r) => r.kind !== "api");
  if ((routesMap.size === 0 || (!hasNonApiRoute && hasUiEntry) || (!routesMap.has("/") && hasUiEntry)) && stage !== "idea_only") {
    if (!routesMap.has("/")) {
      routesMap.set("/", {
        path: "/",
        kind: "landing",
        headline: primaryHeadline,
      });
    }
  }
  if (routesMap.has("/") && !routesMap.get("/")?.headline && primaryHeadline) {
    routesMap.get("/")!.headline = primaryHeadline;
  }

  return {
    routes: Array.from(routesMap.values()).slice(0, 30),
    features: stage === "idea_only" ? [] : Array.from(featuresSet).slice(0, 15),
  };
}

function extractPricingTiers(
  sourceFiles: Array<{ relPath: string; content: string }>
): ProductTruthPricingTier[] {
  const tiers: ProductTruthPricingTier[] = [];
  const seen = new Set<string>();

  for (const file of sourceFiles) {
    const lower = file.relPath.toLowerCase();
    if (!/\.(tsx|jsx|ts|js|json|md)$/.test(lower)) continue;
    if (!lower.includes("pric") && !lower.includes("plan") && !file.content.includes("$")) {
      continue;
    }

    // Object literal pattern: { name: "Pro", price: "$49/mo" }
    for (const m of file.content.matchAll(
      /(?:name|title|tier)\s*:\s*["']([^"']{2,40})["'][\s\S]{0,160}?price\s*:\s*["'](\$[0-9,.]+(?:\s*\/[a-zA-Z0-9\s/-]+)?|Free)["']/gi
    )) {
      const name = m[1].trim();
      const price = m[2].trim();
      const key = `${name.toLowerCase()}::${price.toLowerCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        tiers.push({ name, price, source_file: file.relPath });
      }
    }

    // Explicit recurring JSX/HTML subscription price tokens (e.g. $59/mo, $149/month, $49/chair/mo) in UI files
    const isUiOrPricingFile =
      lower.includes("pric") ||
      lower.includes("plan") ||
      /^(?:src|app|pages|components)\/.*\.(?:tsx|jsx|html)$/i.test(file.relPath);
    if (isUiOrPricingFile && tiers.length < 8) {
      const recurringRe = lower.includes("pric")
        ? /(\$[0-9][0-9,.]*(?:\s*\/\s*(?:mo|month|yr|year|seat|chair|user)(?:\/(?:mo|month|yr|year))?)?)/gi
        : /(\$[0-9][0-9,.]*\s*\/\s*(?:mo|month|yr|year|seat|chair|user)(?:\/(?:mo|month|yr|year))?)/gi;
      for (const m of file.content.matchAll(recurringRe)) {
        const price = m[1].replace(/\s+/g, "").trim();
        const numPart = price.match(/^\$[0-9,.]+/)?.[0]?.toLowerCase() || price.toLowerCase();
        if ([...tiers].some((t) => t.price.toLowerCase().startsWith(numPart))) continue;
        const key = `plan::${numPart}`;
        if (!seen.has(key)) {
          seen.add(key);
          tiers.push({
            name: `Tier ${tiers.length + 1}`,
            price,
            source_file: file.relPath,
          });
        }
        if (tiers.length >= 6) break;
      }
    }
  }

  return tiers.slice(0, 10);
}

function extractInstalledSdks(
  projectPath: string,
  sourceFiles: Array<{ relPath: string; content: string }>
): ProductTruthInstalledSdks {
  const deps = new Set<string>();
  const pkgFile = sourceFiles.find((f) => f.relPath.toLowerCase() === "package.json");
  if (pkgFile) {
    try {
      const pkg = JSON.parse(pkgFile.content) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      for (const k of Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) })) {
        deps.add(k.toLowerCase());
      }
    } catch {}
  }

  let analytics: string | null = null;
  if (deps.has("posthog-js") || deps.has("posthog-node")) analytics = "posthog";
  else if (deps.has("@vercel/analytics")) analytics = "vercel_analytics";
  else if (deps.has("plausible-tracker")) analytics = "plausible";
  else if (deps.has("mixpanel-browser")) analytics = "mixpanel";

  let payments: string | null = null;
  if (deps.has("stripe") || deps.has("@stripe/stripe-js") || deps.has("@stripe/react-stripe-js")) {
    payments = "stripe";
  } else if (deps.has("@lemonsqueezy/lemonsqueezy.js")) {
    payments = "lemonsqueezy";
  } else if (deps.has("@paddle/paddle-js")) {
    payments = "paddle";
  }

  let errorMonitoring: string | null = null;
  if (deps.has("@sentry/react") || deps.has("@sentry/browser") || deps.has("@sentry/node") || deps.has("@sentry/nextjs")) {
    errorMonitoring = "sentry";
  }

  const indexHtml =
    sourceFiles.find((f) => f.relPath.toLowerCase() === "index.html")?.content || "";
  const allHtmlAndCode =
    indexHtml +
    "\n" +
    sourceFiles
      .filter((f) => f.relPath.toLowerCase().includes("layout") || f.relPath.toLowerCase().includes("head"))
      .map((f) => f.content)
      .join("\n");

  const hasOgTags = /property=["']og:(?:title|description|image)["']/i.test(allHtmlAndCode);
  const hasSitemap =
    sourceFiles.some((f) => /(?:^|\/)sitemap\.xml$/i.test(f.relPath)) ||
    fsSync.existsSync(path.join(projectPath, "public", "sitemap.xml"));
  const hasLlmsTxt =
    sourceFiles.some((f) => /(?:^|\/)llms\.txt$/i.test(f.relPath)) ||
    fsSync.existsSync(path.join(projectPath, "public", "llms.txt"));

  const adPixels: string[] = [];
  if (/\bfbq\s*\(|connect\.facebook\.net\/[^"']*fbevents\.js/i.test(allHtmlAndCode)) {
    adPixels.push("meta_pixel");
  }
  if (/gtag\(\s*["']config["']\s*,\s*["']AW-/i.test(allHtmlAndCode)) {
    adPixels.push("google_ads");
  }
  if (!analytics && /gtag\(\s*["']config["']\s*,\s*["']G-/i.test(allHtmlAndCode)) {
    analytics = "google_analytics";
  }
  if (/\bttq\.load\s*\(|analytics\.tiktok\.com/i.test(allHtmlAndCode)) {
    adPixels.push("tiktok_pixel");
  }
  if (/snap\.licdn\.com\/li\.lms-analytics|_linkedin_partner_id/i.test(allHtmlAndCode)) {
    adPixels.push("linkedin_insight");
  }

  return {
    analytics,
    payments,
    error_monitoring: errorMonitoring,
    has_og_tags: hasOgTags,
    has_sitemap: hasSitemap,
    has_llms_txt: hasLlmsTxt,
    ad_pixels: adPixels,
  };
}

export async function extractProductTruth(
  input: ExtractProductTruthInput
): Promise<ProductTruth> {
  // 1. Resolve live deployment URL by priority: manual > blackboard > github > repo_config
  const candidates: Array<{ url: string | null; source: DeploymentSource }> = [
    { url: normalizePublicHttpUrl(input.manualLiveUrl), source: "manual" },
    { url: normalizePublicHttpUrl(input.blackboardLiveUrl), source: "blackboard" },
    { url: normalizePublicHttpUrl(input.githubLiveUrl), source: "github" },
    { url: discoverRepoConfigLiveUrl(input.sourceFiles), source: "repo_config" },
  ];
  const chosen = candidates.find((c) => Boolean(c.url)) || {
    url: null,
    source: "none" as DeploymentSource,
  };

  let deployment: ProductTruthDeployment = {
    url: chosen.url,
    source: chosen.source,
    status: "none",
    http_status: null,
    checked_at: null,
  };

  const shouldProbe =
    Boolean(chosen.url) &&
    (input.probeDeployment === true || Boolean(input.fetchImpl) || !isCompanyTestIsolationEnabled());

  if (chosen.url) {
    if (shouldProbe) {
      const probe = await probeDeploymentUrl(chosen.url, {
        fetchImpl: input.fetchImpl,
        bypassCache: Boolean(input.fetchImpl),
      });
      deployment = {
        url: chosen.url,
        source: chosen.source,
        status: probe.status,
        http_status: probe.http_status,
        checked_at: probe.checked_at,
      };
    } else {
      deployment = {
        url: chosen.url,
        source: chosen.source,
        status: "live",
        http_status: null,
        checked_at: null,
      };
    }
  }

  // 2. Determine product stage from deployment, checkpoints, and real Git commits
  const nonScaffoldCommits = input.gitCommits.filter((c) => {
    const m = c.message.toLowerCase().trim();
    return (
      Boolean(m) &&
      m !== "initial project state" &&
      m !== "initial commit" &&
      !m.startsWith("chore: initial")
    );
  });

  const stage: ProductStage =
    deployment.status === "live"
      ? "live"
      : input.hasUserCheckpoints || nonScaffoldCommits.length > 0
      ? "building"
      : "idea_only";

  const brandTokens = extractBrandTokens(input.sourceFiles);
  const { routes, features } = extractRoutesAndFeatures(input.sourceFiles, stage);
  const pricingTiers = extractPricingTiers(input.sourceFiles);
  const installedSdks = extractInstalledSdks(input.projectPath, input.sourceFiles);

  // Best-effort buyer/pain extraction from founder_initial_prompt ("for <buyer> ...")
  let targetBuyer: string | null = null;
  if (input.founderInitialPrompt) {
    const forMatch = input.founderInitialPrompt.match(/\bfor\s+([a-zA-Z0-9][a-zA-Z0-9\s,&/-]{3,65})(?:[.,!]|$|\bto\b|\bthat\b|\bwho\b)/i);
    if (forMatch?.[1]) {
      targetBuyer = forMatch[1].trim();
    }
  }

  const normalizedScreenshots = input.screenshotMountPaths.map((p) => {
    const clean = p.replace(/^\/+/, "").replace(/^agent-files\/+/, "");
    if (clean.startsWith("project/screenshots/")) {
      return `company/screenshots/${clean.slice("project/screenshots/".length)}`;
    }
    if (clean.startsWith("company/")) return clean;
    return `company/${clean}`;
  });

  const headCommit = input.gitCommits[0]?.hash || null;
  const lastReleasedCommit = input.releaseState?.last_released_commit?.trim() || null;
  const lastVersion = input.releaseState?.last_version?.trim() || null;
  const lastReleasedAt = input.releaseState?.last_released_at?.trim() || null;
  let unreleasedCommitCount = 0;
  let suggestedGitRange: string | null = null;

  if (lastReleasedCommit && headCommit) {
    const idx = input.gitCommits.findIndex(
      (c) =>
        c.hash.toLowerCase().startsWith(lastReleasedCommit.toLowerCase()) ||
        lastReleasedCommit.toLowerCase().startsWith(c.hash.toLowerCase())
    );
    if (idx === 0) {
      unreleasedCommitCount = 0;
      suggestedGitRange = null;
    } else if (idx > 0) {
      unreleasedCommitCount = idx;
      suggestedGitRange = `${lastReleasedCommit}..HEAD`;
    } else {
      unreleasedCommitCount = nonScaffoldCommits.length;
      suggestedGitRange = `${lastReleasedCommit}..HEAD`;
    }
  } else if (nonScaffoldCommits.length > 0 && headCommit) {
    unreleasedCommitCount = nonScaffoldCommits.length;
    const oldestCommit = input.gitCommits[input.gitCommits.length - 1];
    const oldestIsScaffold =
      oldestCommit &&
      !nonScaffoldCommits.some((n) => n.hash === oldestCommit.hash);
    suggestedGitRange =
      oldestIsScaffold && oldestCommit.hash !== headCommit
        ? `${oldestCommit.hash}..HEAD`
        : "HEAD";
  }

  const release_state: ProductTruthReleaseState = {
    last_released_commit: lastReleasedCommit,
    last_version: lastVersion,
    last_released_at: lastReleasedAt,
    head_commit: headCommit,
    unreleased_commit_count: unreleasedCommitCount,
    suggested_git_range: suggestedGitRange,
  };

  return {
    schema_version: 1,
    updated_at: new Date().toISOString(),
    stage,
    product_name: input.productName,
    tagline: decodeHtmlEntities(input.tagline),
    founder_initial_prompt: input.founderInitialPrompt || null,
    target_buyer: targetBuyer,
    core_pain: null,
    brand_tokens: brandTokens,
    verified_routes: routes,
    verified_features: features,
    pricing_tiers: pricingTiers,
    installed_sdks: installedSdks,
    live_url: deployment.url,
    deployment,
    recent_commits: nonScaffoldCommits.slice(0, 15),
    release_state,
    screenshots: normalizedScreenshots,
  };
}

export const BANNED_SLOP_PHRASES = [
  "unlock",
  "seamless",
  "seamlessly",
  "revolutionary",
  "game-changing",
  "game changing",
  "elevate",
  "supercharge",
  "in today's fast-paced world",
  "next-gen",
  "cutting-edge",
  "delve into",
] as const;

const SHIPPED_LAUNCH_CLAIM_PATTERNS = [
  /\bnow live\b/i,
  /\bjust launched\b/i,
  /\btry it today\b/i,
  /\bsign up now\b/i,
  /\bavailable now\b/i,
  /\bwe just shipped\b/i,
];

export function validateAgainstProductTruth(
  text: string,
  truth: ProductTruth
): AntiSlopValidationResult {
  const violations: AntiSlopViolation[] = [];
  const raw = String(text || "");

  // Gate 1: Banned AI slop lexicon
  for (const phrase of BANNED_SLOP_PHRASES) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`\\b${escaped}\\b`, "i");
    const match = raw.match(re);
    if (match) {
      violations.push({
        gate: "banned_slop",
        message: `Remove generic AI filler word/phrase "${match[0]}". Use concrete product language.`,
        match: match[0],
      });
    }
  }

  // Gate 2: Idea-stage guard (forbid shipped/live launch claims when stage === "idea_only")
  if (truth.stage === "idea_only") {
    for (const pattern of SHIPPED_LAUNCH_CLAIM_PATTERNS) {
      const match = raw.match(pattern);
      if (match) {
        violations.push({
          gate: "stage_guard",
          message: `Project stage is "idea_only"; cannot claim shipped/live availability ("${match[0]}").`,
          match: match[0],
        });
      }
    }
  }

  // Gate 3: Pricing verification (reject unverified subscription prices absent from pricing_tiers)
  const verifiedPrices = new Set(
    truth.pricing_tiers
      .map((t) => {
        const num = t.price.match(/\$[0-9,.]+/);
        return num ? num[0].replace(/,/g, "") : null;
      })
      .filter((x): x is string => Boolean(x))
  );

  for (const m of raw.matchAll(/(\$[0-9][0-9,.]*)\s*(?:\/(?:mo|month|yr|year|seat|user|chair))/gi)) {
    const normalizedPrice = m[1].replace(/,/g, "");
    if (!verifiedPrices.has(normalizedPrice)) {
      violations.push({
        gate: "unverified_pricing",
        message: `Claimed price "${m[0]}" is not present in PRODUCT_TRUTH.json pricing_tiers.`,
        match: m[0],
      });
    }
  }

  return {
    valid: violations.length === 0,
    violations,
  };
}

export async function readInitialPromptFromMetaOrChat(
  projectPath: string
): Promise<{ initialPrompt?: string; manualLiveUrl?: string | null }> {
  let initialPrompt: string | undefined;
  let manualLiveUrl: string | null | undefined;

  // 1. .80degrees_meta.json
  const metaPath = path.join(projectPath, ".80degrees_meta.json");
  if (fsSync.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(await fs.readFile(metaPath, "utf-8")) as {
        initial_prompt?: unknown;
        initialPrompt?: unknown;
        live_url?: unknown;
        liveUrl?: unknown;
      };
      const rawPrompt = meta.initial_prompt ?? meta.initialPrompt;
      if (typeof rawPrompt === "string" && rawPrompt.trim()) {
        initialPrompt = rawPrompt.trim();
      }
      const rawUrl = meta.live_url ?? meta.liveUrl;
      if (typeof rawUrl === "string" && rawUrl.trim()) {
        manualLiveUrl = rawUrl.trim();
      }
    } catch {}
  }

  // Also check .80degrees_company.json liveUrl fallback
  if (!manualLiveUrl) {
    const companyPath = path.join(projectPath, ".80degrees_company.json");
    if (fsSync.existsSync(companyPath)) {
      try {
        const comp = JSON.parse(await fs.readFile(companyPath, "utf-8")) as {
          liveUrl?: unknown;
          live_url?: unknown;
        };
        const raw = typeof comp.liveUrl === "string" ? comp.liveUrl : typeof comp.live_url === "string" ? comp.live_url : "";
        if (raw.trim()) manualLiveUrl = raw.trim();
      } catch {}
    }
  }

  // 2. Fallback to .80degrees_chat.json first user message
  if (!initialPrompt) {
    const chatPath = path.join(projectPath, ".80degrees_chat.json");
    if (fsSync.existsSync(chatPath)) {
      try {
        const chat = JSON.parse(await fs.readFile(chatPath, "utf-8")) as {
          ui_events?: Array<Record<string, unknown>>;
          branches?: Record<string, Array<Record<string, unknown>>>;
          active_branch?: string;
        };
        const events =
          (chat.active_branch && chat.branches?.[chat.active_branch]) ||
          chat.branches?.main ||
          chat.ui_events ||
          [];
        for (const ev of events) {
          if (!ev || typeof ev !== "object") continue;
          const isUser =
            ev.role === "user" ||
            ev.type === "user" ||
            ev.type === "user_message" ||
            ev.sender === "user";
          if (!isUser) continue;
          const candidate =
            (typeof ev.content === "string" && ev.content) ||
            (typeof ev.text === "string" && ev.text) ||
            (typeof ev.message === "string" && ev.message) ||
            (typeof ev.prompt === "string" && ev.prompt) ||
            "";
          const clean = candidate.trim();
          if (clean && clean.toLowerCase() !== "continue") {
            initialPrompt = clean;
            break;
          }
        }
      } catch {}
    }
  }

  return { initialPrompt, manualLiveUrl };
}
