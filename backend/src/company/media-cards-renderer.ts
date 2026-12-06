import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import type { ProductTruth } from "./product-truth";
import type { PreviewCaptureAdapter } from "./preview-capture";

export type MediaAspectRatio = "16:9" | "9:16" | "4:5" | "1:1" | "1.91:1";

export type BrandedCardTemplate =
  | "ui_callout"
  | "before_after"
  | "og_card"
  | "thumbnail";

export interface BrandedCardSpec {
  template: BrandedCardTemplate;
  aspect?: MediaAspectRatio;
  eyebrow?: string;
  headline: string;
  subheadline?: string;
  beforeLabel?: string;
  beforePoints?: string[];
  afterLabel?: string;
  ctaText?: string;
  screenshotRelPath?: string;
}

export interface CarouselSlideSpec {
  eyebrow?: string;
  headline: string;
  body?: string;
  bullets?: string[];
  screenshotRelPath?: string;
  ctaText?: string;
}

export interface CarouselDeckSpec {
  title?: string;
  slides: CarouselSlideSpec[];
  includePdf?: boolean;
}

export interface DemoCaptionEntry {
  startSec: number;
  endSec: number;
  text: string;
}

export interface DemoActionStep {
  action: "click" | "fill" | "scroll" | "wait" | "navigate";
  selector?: string;
  text?: string;
  value?: string;
  ms?: number;
  y?: number;
}

export interface InspectedInteractiveElement {
  tag: string;
  text: string;
  role?: string;
  ariaLabel?: string;
  placeholder?: string;
  testId?: string;
  href?: string;
  selector: string;
}

export interface LiveAppInspectionResult {
  targetUrl: string;
  route: string;
  title: string | null;
  headings: string[];
  interactiveElements: InspectedInteractiveElement[];
  looksEmpty: boolean;
  screenshot: RenderedMediaAsset | null;
}

export type DomInspectAdapter = (params: {
  url: string;
  screenshotPath: string;
}) => Promise<{ html: string; screenshotWritten: boolean } | null>;

export type PlaywrightWalkthroughOutcome =
  | boolean
  | {
      ok: boolean;
      error?: string;
      availableElements?: string[];
    };

export type PlaywrightWalkthroughAdapter = (params: {
  url: string;
  width: number;
  height: number;
  steps: DemoActionStep[];
  captions?: DemoCaptionEntry[];
  fontSans?: string | null;
  accentColor?: string | null;
  outVideoPath: string;
}) => Promise<PlaywrightWalkthroughOutcome>;
export interface RecordDemoOptions {
  projectPath: string;
  baseUrl: string;
  route?: string;
  aspect?: "16:9" | "9:16";
  hookText?: string;
  ctaText?: string;
  steps?: DemoActionStep[];
  captions?: DemoCaptionEntry[];
  voiceoverPath?: string;
  outRelPath?: string;
  productTruth?: ProductTruth;
  captureAdapter?: PreviewCaptureAdapter;
  renderAdapter?: HtmlRenderAdapter;
  playwrightAdapter?: PlaywrightWalkthroughAdapter;
  ffmpegRunner?: FfmpegRunner;
}

export interface RenderedMediaAsset {
  relPath: string; // e.g. "artifacts/growth/card-ui-callout.png"
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
  html?: string;
}

export type HtmlRenderAdapter = (params: {
  html: string;
  outPath: string;
  width: number;
  height: number;
  deviceScaleFactor: number;
  format: "png" | "pdf";
  transparentBackground?: boolean;
}) => Promise<boolean>;

export type StorySceneItem =
  | {
      kind: "ai_clip";
      clipRelPath: string;
      trimStartSec?: number;
      durationSec?: number;
      overlayHeadline?: string;
    }
  | {
      kind: "live_walkthrough";
      clipRelPath?: string;
      route?: string;
      steps?: DemoActionStep[];
      durationSec?: number;
    }
  | {
      kind: "still_motion";
      imageRelPath: string;
      durationSec?: number;
      overlayHeadline?: string;
    }
  | {
      kind: "branded_card";
      variant?: "hook" | "cta";
      eyebrow?: string;
      headline: string;
      subheadline?: string;
      ctaText?: string;
      durationSec?: number;
    };

export interface StoryVideoSpec {
  aspect?: "16:9" | "9:16";
  transition?: "cut" | "fade";
  voiceoverRelPath?: string;
  musicRelPath?: string;
  musicVolume?: number;
  captions?: DemoCaptionEntry[];
  scenes: StorySceneItem[];
}
export type FfmpegRunner = (args: string[], outPath: string) => Promise<boolean>;

const BINARY_MEDIA_MIME_BY_EXT: Record<string, string> = {
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
};

export const ASPECT_DIMENSIONS: Record<MediaAspectRatio, { width: number; height: number }> = {
  "16:9": { width: 1280, height: 720 },
  "9:16": { width: 1080, height: 1920 },
  "4:5": { width: 1080, height: 1350 },
  "1:1": { width: 1080, height: 1080 },
  "1.91:1": { width: 1200, height: 630 },
};

const TEMPLATE_DEFAULT_DIMENSIONS: Record<BrandedCardTemplate, { width: number; height: number }> = {
  ui_callout: { width: 1080, height: 1350 },
  before_after: { width: 1080, height: 1350 },
  og_card: { width: 1200, height: 630 },
  thumbnail: { width: 1280, height: 720 },
};

export function getMediaMimeType(filePath: string): string | null {
  const ext = path.extname(String(filePath || "")).toLowerCase();
  return BINARY_MEDIA_MIME_BY_EXT[ext] ?? null;
}

export function isBinaryMediaPath(filePath: string): boolean {
  return getMediaMimeType(filePath) !== null;
}

/**
 * Parses an HTTP Range header (`bytes=start-end`) against a known byte length.
 */
export function parseByteRangeHeader(
  rangeHeader: string | null,
  totalLength: number
): { start: number; end: number } | "invalid" | null {
  if (!rangeHeader || !rangeHeader.trim()) return null;
  const match = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!match) return "invalid";
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return "invalid";

  if (!rawStart && rawEnd) {
    // Suffix range: bytes=-500
    const suffixLen = Number(rawEnd);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return "invalid";
    const start = Math.max(0, totalLength - suffixLen);
    return { start, end: Math.max(start, totalLength - 1) };
  }

  const start = Number(rawStart);
  const end = rawEnd ? Math.min(Number(rawEnd), totalLength - 1) : totalLength - 1;
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start >= totalLength ||
    end < start
  ) {
    return "invalid";
  }
  return { start, end };
}

/**
 * Enforces Invariant #5 (Composition Over Diffusion):
 * Diffusion models may only generate optional text-free background scenes — never fake UI,
 * typography, pricing cards, or synthetic AI talking-head avatars.
 */
const FORBIDDEN_BG_IMAGE_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  {
    re: /\b(dashboard|app\s+ui|user\s+interface|screenshot|wireframe|mockup|landing\s+page|pricing\s+card|button|navbar|sidebar|form\s+ui)\b/i,
    reason:
      "Diffusion models must never draw product UI screens or mockups. Use real PreviewPanel screenshots composed via crbn-media templates.",
  },
  {
    re: /\b(typography|headline\s+text|text\s+overlay|with\s+text|logo\s+with|words\s+saying|caption\s+text)\b/i,
    reason:
      "Diffusion models must never render typography or text overlays. Compose text in deterministic HTML/CSS templates.",
  },
  {
    re: /\b(talking[\s-]?head|ai\s+avatar|synthetic\s+avatar|spokesperson\s+avatar|ugc\s+avatar|presenter\s+face)\b/i,
    reason:
      "Synthetic AI talking-head avatars are banned by the Zero-Slop Rule.",
  },
];

export function validateBackgroundImagePrompt(prompt: string): {
  valid: boolean;
  reason?: string;
  sanitizedPrompt: string;
} {
  const clean = String(prompt || "").trim();
  if (!clean) {
    return {
      valid: false,
      reason: "Background image prompt cannot be empty.",
      sanitizedPrompt: "",
    };
  }
  for (const rule of FORBIDDEN_BG_IMAGE_PATTERNS) {
    if (rule.re.test(clean)) {
      return {
        valid: false,
        reason: rule.reason,
        sanitizedPrompt: clean,
      };
    }
  }
  return {
    valid: true,
    sanitizedPrompt: `${clean}. Clean photographic or abstract background scene only — strictly zero text, zero UI elements, zero logos, zero faces.`,
  };
}

export function escapeHtml(raw: string): string {
  return String(raw || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function resolveBrandPalette(truth?: ProductTruth | null) {
  return {
    productName: truth?.product_name || "Product",
    tagline: truth?.tagline || "",
    primary: truth?.brand_tokens?.primary_color || "#0F766E",
    background: truth?.brand_tokens?.background_color || "#0B1120",
    accent: truth?.brand_tokens?.accent_color || "#14B8A6",
    fontSans: truth?.brand_tokens?.font_sans || "Inter",
    fontMono: truth?.brand_tokens?.font_mono || "JetBrains Mono",
  };
}

export interface SpawnedProcessHandle {
  exited: Promise<number>;
  kill: () => void;
}

export async function awaitProcWithTimeout(
  proc: SpawnedProcessHandle,
  timeoutMs: number
): Promise<number> {
  const { promise, resolve } = Promise.withResolvers<number>();
  const timer = setTimeout(() => {
    try {
      proc.kill();
    } catch {}
    resolve(-1);
  }, timeoutMs);
  try {
    return await Promise.race([proc.exited, promise]);
  } finally {
    clearTimeout(timer);
  }
}

export function validateSafePreviewBaseUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    throw new Error("Preview baseUrl cannot be empty.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid preview baseUrl: "${rawUrl}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Preview baseUrl must use http:// or https:// (received "${parsed.protocol}").`
    );
  }
  if (parsed.username || parsed.password) {
    throw new Error("Preview baseUrl must not contain embedded credentials.");
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const portNum = parsed.port
    ? Number(parsed.port)
    : parsed.protocol === "https:"
    ? 443
    : 80;
  const isLoopback =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "host.docker.internal";
  if (isLoopback) {
    const backendPort = Number(process.env.BACKEND_PORT || process.env.PORT || 8000);
    if (portNum === backendPort || portNum === 8090) {
      throw new Error(
        `Refused preview baseUrl targeting internal control-plane port ${portNum}.`
      );
    }
    return parsed.toString().replace(/\/$/, "");
  }
  if (
    host === "0.0.0.0" ||
    host === "metadata.google.internal" ||
    host === "metadata.goog" ||
    host === "instance-data" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    /^169\.254\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    /^fe[89ab]/.test(host)
  ) {
    throw new Error(`Refused preview baseUrl targeting private/internal host "${host}".`);
  }
  return parsed.toString().replace(/\/$/, "");
}

export function normalizeSafeRoutePath(rawRoute?: string): string {
  const raw = String(rawRoute || "/").trim();
  if (!raw || raw === "/") return "/";
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) || raw.startsWith("//")) {
    throw new Error(`Invalid route path "${raw}": expected relative application route.`);
  }
  const [pathnamePart, searchPart] = raw.split("?");
  const normalized = path.posix.normalize("/" + (pathnamePart || "").replace(/^\/+/, ""));
  if (normalized.split("/").includes("..")) {
    throw new Error(`Invalid route path "${raw}".`);
  }
  return searchPart !== undefined ? `${normalized}?${searchPart}` : normalized;
}

export function resolveSafeCompanyMediaOutPath(
  projectPath: string,
  rawRelPath: string | undefined,
  fallbackRel: string
): { relPath: string; absPath: string } {
  const candidate = (rawRelPath && rawRelPath.trim() ? rawRelPath.trim() : fallbackRel)
    .replace(/\\/g, "/")
    .replace(/^agent-files\/+/, "")
    .replace(/^\/+|\/+$/g, "");
  if (!candidate || candidate.includes("\0")) {
    throw new Error("Invalid media output path.");
  }
  const rawSegments = candidate.split("/");
  if (rawSegments.some((seg) => !seg || seg === "." || seg === "..")) {
    throw new Error(`Refused path traversal in media output path: "${rawRelPath || fallbackRel}"`);
  }
  const relPath = candidate.startsWith("company/") ? candidate : `company/${candidate}`;
  const safeRoot = path.resolve(projectPath);
  const absPath = path.resolve(safeRoot, relPath);
  if (!absPath.startsWith(safeRoot + path.sep)) {
    throw new Error(`Media output path escapes workspace root: "${relPath}"`);
  }
  return { relPath, absPath };
}

async function resolveScreenshotDataUri(
  projectPath: string,
  preferredRelPath?: string,
  preferMobile = false
): Promise<string | null> {
  const safeRoot = path.resolve(projectPath);
  const candidates: string[] = [];
  if (preferredRelPath) {
    const clean = preferredRelPath
      .replace(/\\/g, "/")
      .replace(/^agent-files\/+/, "")
      .replace(/^\/+/, "");
    if (clean && !clean.includes("\0") && !clean.split("/").some((s) => s === ".." || s === ".")) {
      if (clean.startsWith("project/screenshots/") || clean.startsWith("company/screenshots/")) {
        candidates.push(
          path.join(projectPath, ".80degrees", "screenshots", path.basename(clean)),
          path.join(projectPath, "company", "screenshots", path.basename(clean))
        );
      }
      candidates.push(path.join(projectPath, clean));
      if (!clean.startsWith("company/")) {
        candidates.push(path.join(projectPath, "company", clean));
      }
    }
  }
  const desktopDefaults = [
    path.join(projectPath, "company", "screenshots", "desktop-home.png"),
    path.join(projectPath, ".80degrees", "screenshots", "desktop-home.png"),
  ];
  const mobileDefaults = [
    path.join(projectPath, "company", "screenshots", "mobile-home.png"),
    path.join(projectPath, ".80degrees", "screenshots", "mobile-home.png"),
  ];
  candidates.push(
    ...(preferMobile ? [...mobileDefaults, ...desktopDefaults] : [...desktopDefaults, ...mobileDefaults])
  );
  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (!resolved.startsWith(safeRoot + path.sep)) continue;
    if (fsSync.existsSync(resolved)) {
      try {
        if (fsSync.lstatSync(resolved).isSymbolicLink()) continue;
        const buf = await fs.readFile(resolved);
        if (buf.byteLength > 0) {
          const mime = getMediaMimeType(resolved) || "image/png";
          return `data:${mime};base64,${buf.toString("base64")}`;
        }
      } catch {}
    }
  }
  return null;
}

export async function resolveInlineLogoSvg(
  projectPath: string,
  truth?: ProductTruth | null
): Promise<string | null> {
  const logoMount = truth?.brand_tokens?.logo_mount_path;
  if (!logoMount) return null;
  const rel = logoMount
    .replace(/\\/g, "/")
    .replace(/^agent-files\/project\/+/, "")
    .replace(/^\/+/, "");
  if (!rel || rel.includes("\0") || rel.split("/").some((s) => s === ".." || s === ".")) {
    return null;
  }
  const safeRoot = path.resolve(projectPath);
  const fullPath = path.resolve(safeRoot, rel);
  if (!fullPath.startsWith(safeRoot + path.sep) || !fsSync.existsSync(fullPath)) return null;
  try {
    if (fsSync.lstatSync(fullPath).isSymbolicLink()) return null;
    const raw = await fs.readFile(fullPath, "utf-8");
    if (raw.includes("<svg")) {
      return `data:image/svg+xml;base64,${Buffer.from(raw, "utf-8").toString("base64")}`;
    }
  } catch {}
  return null;
}

const BUNDLED_GEIST_WOFF2_CANDIDATES = [
  path.resolve(import.meta.dir, "../../../frontend/public/fonts/Geist_Variable-s.p.0mrjj4bg00-he.woff2"),
  path.resolve(process.cwd(), "../frontend/public/fonts/Geist_Variable-s.p.0mrjj4bg00-he.woff2"),
  path.resolve(process.cwd(), "frontend/public/fonts/Geist_Variable-s.p.0mrjj4bg00-he.woff2"),
];

export function resolveBundledFontFaceCss(): string {
  const found = BUNDLED_GEIST_WOFF2_CANDIDATES.find((p) => fsSync.existsSync(p));
  if (!found) return "";
  const fileUrl = `file://${found.replace(/\\/g, "/")}`;
  return `@font-face { font-family: "CRBNBundledSans"; src: url("${fileUrl}") format("woff2"); font-weight: 100 900; font-style: normal; font-display: block; }`;
}

const FONTS_READY_INLINE_SCRIPT = `<script>
if(document.fonts&&document.fonts.ready){document.fonts.ready.then(function(){document.documentElement.setAttribute("data-fonts-ready","1");});}
window.addEventListener("DOMContentLoaded",function(){
  var c=document.querySelector(".canvas");
  if(!c)return;
  var scales=[0.92,0.84,0.76,0.68];
  for(var i=0;i<scales.length;i++){
    if(c.scrollHeight<=c.clientHeight+2&&c.scrollWidth<=c.clientWidth+2)break;
    c.style.setProperty("--fit-scale",String(scales[i]));
  }
});
</script>`;

export function buildBrandedCardHtml(params: {
  spec: BrandedCardSpec;
  truth?: ProductTruth | null;
  screenshotDataUri?: string | null;
  logoDataUri?: string | null;
  width: number;
  height: number;
}): string {
  const brand = resolveBrandPalette(params.truth);
  const { spec, width, height } = params;
  const isCompact = height <= 720;

  const offlineFonts =
    process.env.CRBN_OFFLINE_FONTS === "1" || process.env.CRBN_OFFLINE_FONTS === "true";
  const fontLink =
    !offlineFonts &&
    brand.fontSans &&
    brand.fontSans !== "Inter" &&
    brand.fontSans !== "Geist"
      ? `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=${encodeURIComponent(brand.fontSans)}:wght@500;700;800&display=swap" />`
      : "";
  const bundledFontCss = resolveBundledFontFaceCss();

  const screenshotBlock = params.screenshotDataUri
    ? `<div class="device-frame">
        <div class="device-bar"><span></span><span></span><span></span></div>
        <img src="${params.screenshotDataUri}" alt="${escapeHtml(brand.productName)} live preview" />
       </div>`
    : "";

  const logoMarkup = params.logoDataUri
    ? `<img class="brand-logo" src="${params.logoDataUri}" alt="${escapeHtml(brand.productName)}" />`
    : `<span class="brand-dot"></span>`;

  let bodyInner = "";
  if (spec.template === "before_after") {
    if (!Array.isArray(spec.beforePoints) || spec.beforePoints.filter((p) => String(p || "").trim()).length === 0) {
      throw new Error(
        "Template 'before_after' requires a non-empty 'beforePoints' array describing the verified status-quo pain points."
      );
    }
    const beforeItems = spec.beforePoints
      .map((p) => String(p || "").trim())
      .filter(Boolean)
      .map((p) => `<li>${escapeHtml(p)}</li>`)
      .join("");
    bodyInner = `
      <div class="split-grid${screenshotBlock ? "" : " split-grid--single"}">
        <div class="split-panel split-panel--before">
          <div class="panel-tag">${escapeHtml(spec.beforeLabel || "BEFORE")}</div>
          <ul class="pain-list">${beforeItems}</ul>
        </div>
        ${
          screenshotBlock
            ? `<div class="split-panel split-panel--after">
                <div class="panel-tag panel-tag--accent">${escapeHtml(spec.afterLabel || `WITH ${brand.productName.toUpperCase()}`)}</div>
                ${screenshotBlock}
               </div>`
            : ""
        }
      </div>`;
  } else if (screenshotBlock) {
    bodyInner = `<div class="hero-visual">${screenshotBlock}</div>`;
  }
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
${fontLink}
${FONTS_READY_INLINE_SCRIPT}
<style>
  ${bundledFontCss}
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    background: ${brand.background};
    color: #F8FAFC;
    font-family: "${escapeHtml(brand.fontSans)}", "CRBNBundledSans", -apple-system, BlinkMacSystemFont, sans-serif;
  }
  .canvas {
    --fit-scale: 1;
    width: 100%;
    height: 100%;
    padding: ${isCompact ? "44px 56px" : "68px 64px"};
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: calc(${isCompact ? "24px" : "36px"} * var(--fit-scale));
    background: radial-gradient(circle at 85% 15%, ${brand.primary}44 0%, transparent 55%),
                radial-gradient(circle at 12% 88%, ${brand.accent}33 0%, transparent 48%),
                ${brand.background};
  }
  .brand-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .brand-pill {
    display: inline-flex;
    align-items: center;
    gap: 12px;
    font-size: ${isCompact ? "20px" : "24px"};
    font-weight: 700;
    letter-spacing: -0.02em;
  }
  .brand-logo { width: 32px; height: 32px; object-fit: contain; }
  .brand-dot {
    width: 16px; height: 16px; border-radius: 50%;
    background: ${brand.accent};
    box-shadow: 0 0 18px ${brand.accent};
  }
  .eyebrow {
    display: inline-block;
    padding: 8px 16px;
    border-radius: 999px;
    background: ${brand.primary}33;
    border: 1px solid ${brand.accent}66;
    color: ${brand.accent};
    font-size: ${isCompact ? "15px" : "18px"};
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  .copy-block { display: flex; flex-direction: column; gap: 14px; }
  h1 {
    font-size: calc(${isCompact ? "44px" : "60px"} * var(--fit-scale));
    line-height: 1.08;
    font-weight: 800;
    letter-spacing: -0.03em;
    color: #FFFFFF;
  }
  .sub {
    font-size: calc(${isCompact ? "21px" : "26px"} * var(--fit-scale));
    line-height: 1.4;
    color: #CBD5E1;
  }
  .hero-visual { flex: 1; min-height: 0; display: flex; align-items: center; }
  .device-frame {
    width: 100%;
    height: 100%;
    border-radius: 18px;
    overflow: hidden;
    border: 1px solid rgba(255,255,255,0.16);
    background: ${brand.background};
    box-shadow: 0 28px 60px rgba(0,0,0,0.48);
    display: flex;
    flex-direction: column;
  }
  .device-bar {
    height: 28px;
    padding: 0 14px;
    display: flex;
    align-items: center;
    gap: 7px;
    background: rgba(255,255,255,0.06);
    border-bottom: 1px solid rgba(255,255,255,0.08);
    flex-shrink: 0;
  }
  .device-bar span {
    width: 9px; height: 9px; border-radius: 50%;
    background: rgba(255,255,255,0.28);
  }
  .device-frame img {
    width: 100%;
    flex: 1;
    min-height: 0;
    object-fit: contain;
    object-position: top center;
    background: ${brand.background};
    display: block;
  }
  .placeholder-inner {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 36px;
    text-align: center;
    gap: 12px;
  }
  .placeholder-title { font-size: 32px; font-weight: 800; color: ${brand.accent}; }
  .placeholder-sub { font-size: 20px; color: #94A3B8; }
  .split-grid {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: 1fr 1.35fr;
    gap: 24px;
  }
  .split-panel {
    border-radius: 18px;
    padding: 24px;
    border: 1px solid rgba(255,255,255,0.12);
    background: rgba(255,255,255,0.04);
    display: flex;
    flex-direction: column;
    gap: 16px;
    min-height: 0;
  }
  .panel-tag {
    font-size: 14px;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: #F87171;
  }
  .panel-tag--accent { color: ${brand.accent}; }
  .pain-list {
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 14px;
    font-size: 22px;
    line-height: 1.35;
    color: #E2E8F0;
  }
  .cta-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 20px;
    color: #94A3B8;
  }
  .cta-pill {
    padding: 12px 24px;
    border-radius: 12px;
    background: ${brand.primary};
    color: #FFFFFF;
    font-weight: 700;
    font-size: 20px;
  }
</style>
</head>
<body>
  <div class="canvas">
    <div class="brand-row">
      <div class="brand-pill">${logoMarkup}<span>${escapeHtml(brand.productName)}</span></div>
      ${spec.eyebrow ? `<span class="eyebrow">${escapeHtml(spec.eyebrow)}</span>` : ""}
    </div>
    <div class="copy-block">
      <h1>${escapeHtml(spec.headline)}</h1>
      ${spec.subheadline ? `<p class="sub">${escapeHtml(spec.subheadline)}</p>` : ""}
    </div>
    ${bodyInner}
    ${
      spec.ctaText
        ? `<div class="cta-bar"><span>${escapeHtml(
            params.truth?.live_url ||
              (brand.tagline && brand.tagline !== spec.subheadline ? brand.tagline : "")
          )}</span><span class="cta-pill">${escapeHtml(spec.ctaText)}</span></div>`
        : ""
    }
  </div>
</body>
</html>`;
}

export function buildVideoBumperHtml(params: {
  variant: "hook" | "cta";
  eyebrow?: string;
  headline: string;
  subheadline?: string;
  ctaText?: string;
  truth?: ProductTruth | null;
  logoDataUri?: string | null;
  screenshotDataUri?: string | null;
  width: number;
  height: number;
}): string {
  const brand = resolveBrandPalette(params.truth);
  const { width, height } = params;
  const isVertical = height > width;
  const offlineFonts =
    process.env.CRBN_OFFLINE_FONTS === "1" || process.env.CRBN_OFFLINE_FONTS === "true";
  const fontLink =
    !offlineFonts &&
    brand.fontSans &&
    brand.fontSans !== "Inter" &&
    brand.fontSans !== "Geist"
      ? `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=${encodeURIComponent(brand.fontSans)}:wght@500;700;800&display=swap" />`
      : "";
  const bundledFontCss = resolveBundledFontFaceCss();
  const logoMarkup = params.logoDataUri
    ? `<img class="logo" src="${params.logoDataUri}" alt="${escapeHtml(brand.productName)}" />`
    : `<span class="dot"></span>`;
  const cleanSub =
    params.subheadline &&
    params.subheadline.trim().toLowerCase() !== params.headline.trim().toLowerCase() &&
    !params.subheadline.trim().toLowerCase().startsWith(params.headline.trim().toLowerCase() + " —")
      ? params.subheadline.trim()
      : params.subheadline?.includes("—")
      ? params.subheadline.split("—").slice(1).join("—").trim()
      : params.subheadline?.trim() || "";

  const previewCard =
    params.variant === "cta" && params.screenshotDataUri
      ? `<div class="preview-card"><img src="${params.screenshotDataUri}" alt="${escapeHtml(brand.productName)}" /></div>`
      : "";

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
${fontLink}
${FONTS_READY_INLINE_SCRIPT}
<style>
  ${bundledFontCss}
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    background: ${brand.background};
    color: #F8FAFC;
    font-family: "${escapeHtml(brand.fontSans)}", "CRBNBundledSans", -apple-system, BlinkMacSystemFont, sans-serif;
  }
  .stage {
    width: 100%;
    height: 100%;
    padding: ${isVertical ? "110px 76px" : "88px 120px"};
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    gap: ${isVertical ? "36px" : "30px"};
    background:
      radial-gradient(circle at 50% 18%, ${brand.primary}55 0%, transparent 56%),
      radial-gradient(circle at 82% 84%, ${brand.accent}38 0%, transparent 48%),
      ${brand.background};
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 12px;
    padding: 10px 22px;
    border-radius: 999px;
    background: rgba(255,255,255,0.06);
    border: 1px solid ${brand.accent}66;
    font-size: ${isVertical ? "22px" : "20px"};
    font-weight: 700;
    color: #E2E8F0;
  }
  .logo { width: 28px; height: 28px; object-fit: contain; }
  .dot {
    width: 13px; height: 13px; border-radius: 50%;
    background: ${brand.accent};
    box-shadow: 0 0 16px ${brand.accent};
  }
  h1 {
    max-width: ${isVertical ? "13ch" : "18ch"};
    font-size: ${isVertical ? "74px" : "78px"};
    line-height: 1.06;
    font-weight: 800;
    letter-spacing: -0.035em;
    color: #FFFFFF;
  }
  .sub {
    max-width: 38ch;
    font-size: ${isVertical ? "28px" : "28px"};
    line-height: 1.4;
    color: #94A3B8;
    font-weight: 500;
  }
  .accent-bar {
    width: 88px;
    height: 5px;
    border-radius: 999px;
    background: linear-gradient(90deg, ${brand.primary}, ${brand.accent});
  }
  .preview-card {
    width: ${isVertical ? "88%" : "62%"};
    max-height: ${isVertical ? "620px" : "360px"};
    border-radius: 18px;
    overflow: hidden;
    border: 1px solid rgba(255,255,255,0.16);
    box-shadow: 0 28px 64px rgba(0,0,0,0.55);
    background: ${brand.background};
  }
  .preview-card img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    object-position: top center;
    display: block;
  }
  .cta-btn {
    margin-top: 8px;
    padding: ${isVertical ? "22px 44px" : "20px 42px"};
    border-radius: 16px;
    background: linear-gradient(135deg, ${brand.primary}, ${brand.accent});
    color: #FFFFFF;
    font-size: ${isVertical ? "28px" : "26px"};
    font-weight: 800;
    letter-spacing: -0.01em;
    box-shadow: 0 18px 44px ${brand.primary}88;
  }
  .url {
    font-size: 20px;
    color: #94A3B8;
    font-weight: 600;
  }
</style>
</head>
<body>
  <div class="stage">
    <div class="pill">${logoMarkup}<span>${escapeHtml(params.eyebrow || brand.productName)}</span></div>
    <h1>${escapeHtml(params.headline)}</h1>
    ${cleanSub ? `<p class="sub">${escapeHtml(cleanSub)}</p>` : `<div class="accent-bar"></div>`}
    ${previewCard}
    ${params.ctaText ? `<div class="cta-btn">${escapeHtml(params.ctaText)} →</div>` : ""}
    ${params.variant === "cta" && params.truth?.live_url ? `<div class="url">${escapeHtml(params.truth.live_url.replace(/^https?:\/\//, ""))}</div>` : ""}
  </div>
</body>
</html>`;
}
export function findChromeBinary(): string | null {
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

export const defaultHtmlRenderAdapter: HtmlRenderAdapter = async ({
  html,
  outPath,
  width,
  height,
  deviceScaleFactor,
  format,
  transparentBackground,
}) => {
  const chromeBin = findChromeBinary();
  if (!chromeBin) return false;

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-media-render-"));
  const htmlPath = path.join(tmpDir, "template.html");
  const profileDir = path.join(tmpDir, "chrome-profile");
  try {
    await fs.mkdir(profileDir, { recursive: true });
    await fs.writeFile(htmlPath, html, "utf-8");
    const args = [
      chromeBin,
      "--headless=new",
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--password-store=basic",
      "--use-mock-keychain",
      "--disable-gpu",
      "--no-sandbox",
      "--hide-scrollbars",
      ...(transparentBackground ? ["--default-background-color=00000000"] : []),
      `--window-size=${width},${height}`,
      `--force-device-scale-factor=${deviceScaleFactor}`,
      format === "pdf" ? `--print-to-pdf=${outPath}` : `--screenshot=${outPath}`,
      "--virtual-time-budget=2500",
      `file://${htmlPath}`,
    ];
    const proc = Bun.spawn(args, { stdout: "ignore", stderr: "ignore" });
    const exitCode = await awaitProcWithTimeout(proc, 15_000);
    if (!fsSync.existsSync(outPath)) return false;
    const st = await fs.stat(outPath);
    return exitCode === 0 ? st.size > 0 : st.size > 512;
  } catch {
    return false;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
};

export async function renderBrandedCard(params: {
  projectPath: string;
  spec: BrandedCardSpec;
  truth?: ProductTruth | null;
  outRelPath?: string;
  renderAdapter?: HtmlRenderAdapter;
}): Promise<RenderedMediaAsset | null> {
  const rawSpecRec = (params.spec || {}) as unknown as Record<string, unknown>;
  const rawTpl = typeof rawSpecRec.template === "string" ? rawSpecRec.template : "";
  const safeTemplate: BrandedCardTemplate = Object.hasOwn(TEMPLATE_DEFAULT_DIMENSIONS, rawTpl)
    ? (rawTpl as BrandedCardTemplate)
    : "og_card";
  const rawAspect = typeof rawSpecRec.aspect === "string" ? rawSpecRec.aspect : "";
  const safeAspect: MediaAspectRatio | undefined = Object.hasOwn(ASPECT_DIMENSIONS, rawAspect)
    ? (rawAspect as MediaAspectRatio)
    : undefined;
  const dims =
    (safeAspect ? ASPECT_DIMENSIONS[safeAspect] : undefined) ??
    TEMPLATE_DEFAULT_DIMENSIONS[safeTemplate] ?? { width: 1200, height: 630 };

  const normalizedSpec: BrandedCardSpec = {
    ...params.spec,
    template: safeTemplate,
    ...(safeAspect ? { aspect: safeAspect } : {}),
    headline:
      typeof params.spec?.headline === "string" && params.spec.headline.trim()
        ? params.spec.headline
        : "Product Highlight",
    eyebrow:
      params.spec?.eyebrow ||
      (typeof rawSpecRec.badge === "string" ? rawSpecRec.badge : undefined),
  };

  const preferMobileShot = safeAspect === "9:16";
  const [screenshotDataUri, logoDataUri] = await Promise.all([
    resolveScreenshotDataUri(params.projectPath, normalizedSpec.screenshotRelPath, preferMobileShot),
    resolveInlineLogoSvg(params.projectPath, params.truth),
  ]);

  if (safeTemplate === "ui_callout" && normalizedSpec.screenshotRelPath && !screenshotDataUri) {
    throw new Error(
      `Screenshot '${normalizedSpec.screenshotRelPath}' was not found on disk. Capture a real screenshot via crbn_demo screenshot before rendering a ui_callout card.`
    );
  }

  const html = buildBrandedCardHtml({
    spec: normalizedSpec,
    truth: params.truth,
    screenshotDataUri,
    logoDataUri,
    width: dims.width,
    height: dims.height,
  });
  const { relPath, absPath: outAbs } = resolveSafeCompanyMediaOutPath(
    params.projectPath,
    params.outRelPath,
    `company/artifacts/growth/${safeTemplate}-${Date.now()}.png`
  );
  await fs.mkdir(path.dirname(outAbs), { recursive: true });
  const adapter = params.renderAdapter ?? defaultHtmlRenderAdapter;
  const ok = await adapter({
    html,
    outPath: outAbs,
    width: dims.width,
    height: dims.height,
    deviceScaleFactor: 2,
    format: "png",
  });
  if (!ok || !fsSync.existsSync(outAbs)) return null;

  const bytes = new Uint8Array(await fs.readFile(outAbs));
  return {
    relPath,
    fileName: path.basename(relPath),
    mimeType: "image/png",
    bytes,
    html,
  };
}

export async function renderCarouselDeck(params: {
  projectPath: string;
  spec: CarouselDeckSpec;
  truth?: ProductTruth | null;
  outDirRelPath?: string;
  renderAdapter?: HtmlRenderAdapter;
}): Promise<{ slides: RenderedMediaAsset[]; pdf: RenderedMediaAsset | null }> {
  const { relPath: outDirRel } = resolveSafeCompanyMediaOutPath(
    params.projectPath,
    params.outDirRelPath,
    `company/artifacts/growth/carousel-${Date.now()}`
  );
  const adapter = params.renderAdapter ?? defaultHtmlRenderAdapter;
  const slides: RenderedMediaAsset[] = [];
  const slideHtmlPages: string[] = [];
  const logoDataUri = await resolveInlineLogoSvg(params.projectPath, params.truth);

  for (let i = 0; i < params.spec.slides.length; i++) {
    const slide = params.spec.slides[i];
    const screenshotDataUri = await resolveScreenshotDataUri(
      params.projectPath,
      slide.screenshotRelPath
    );
    const subParts = [
      slide.body,
      Array.isArray(slide.bullets) && slide.bullets.length > 0
        ? slide.bullets.map((b) => `• ${b}`).join("  ")
        : "",
    ].filter(Boolean);

    const html = buildBrandedCardHtml({
      spec: {
        template: "ui_callout",
        aspect: "4:5",
        eyebrow: slide.eyebrow || `Slide ${i + 1} / ${params.spec.slides.length}`,
        headline: slide.headline,
        subheadline: subParts.join(" — ") || undefined,
        ctaText: slide.ctaText,
      },
      truth: params.truth,
      screenshotDataUri,
      logoDataUri,
      width: 1080,
      height: 1350,
    });
    slideHtmlPages.push(html);

    const relPath = `${outDirRel}/slide-${String(i + 1).padStart(2, "0")}.png`;
    const outAbs = path.join(params.projectPath, relPath);
    await fs.mkdir(path.dirname(outAbs), { recursive: true });
    const ok = await adapter({
      html,
      outPath: outAbs,
      width: 1080,
      height: 1350,
      deviceScaleFactor: 2,
      format: "png",
    });
    if (ok && fsSync.existsSync(outAbs)) {
      slides.push({
        relPath,
        fileName: path.basename(relPath),
        mimeType: "image/png",
        bytes: new Uint8Array(await fs.readFile(outAbs)),
        html,
      });
    }
  }

  let pdf: RenderedMediaAsset | null = null;
  if (params.spec.includePdf !== false && slideHtmlPages.length > 0) {
    const combinedPages = slideHtmlPages
      .map((pageHtml) => {
        const bodyMatch = pageHtml.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
        return `<div class="pdf-slide">${bodyMatch ? bodyMatch[1] : pageHtml}</div>`;
      })
      .join("\n");
    const styleMatch = slideHtmlPages[0]?.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
    const combinedHtml = `<!doctype html><html><head><meta charset="utf-8" /><style>
      @page { size: 1080px 1350px; margin: 0; }
      ${styleMatch ? styleMatch[1] : ""}
      html, body { height: auto !important; overflow: visible !important; }
      .pdf-slide { width: 1080px; height: 1350px; page-break-after: always; overflow: hidden; }
    </style></head><body>${combinedPages}</body></html>`;

    const pdfRel = `${outDirRel}/deck.pdf`;
    const pdfAbs = path.join(params.projectPath, pdfRel);
    await fs.mkdir(path.dirname(pdfAbs), { recursive: true });
    const ok = await adapter({
      html: combinedHtml,
      outPath: pdfAbs,
      width: 1080,
      height: 1350,
      deviceScaleFactor: 1,
      format: "pdf",
    });
    if (ok && fsSync.existsSync(pdfAbs)) {
      pdf = {
        relPath: pdfRel,
        fileName: "deck.pdf",
        mimeType: "application/pdf",
        bytes: new Uint8Array(await fs.readFile(pdfAbs)),
        html: combinedHtml,
      };
    }
  }

  return { slides, pdf };
}
