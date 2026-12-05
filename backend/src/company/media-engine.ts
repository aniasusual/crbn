import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import type { ProductTruth } from "./product-truth";
import {
  capturePreviewScreenshots,
  resolvePreviewCaptureTarget,
  type PreviewCaptureAdapter,
} from "./preview-capture";
import type { ModelsService } from "../models-service";
import {
  generateGeminiStudioAiClip,
  generateGeminiStudioImage,
  generateGeminiStudioMusic,
  generateGeminiStudioTts,
  inspectGeminiStudioCapabilities,
  resolveGeminiMediaApiKey,
  type GeminiStudioAspect,
} from "./gemini-media-studio";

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

export type PlaywrightWalkthroughAdapter = (params: {
  url: string;
  width: number;
  height: number;
  steps: DemoActionStep[];
  captions?: DemoCaptionEntry[];
  fontSans?: string | null;
  accentColor?: string | null;
  outVideoPath: string;
}) => Promise<boolean>;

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

const ASPECT_DIMENSIONS: Record<MediaAspectRatio, { width: number; height: number }> = {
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

function escapeHtml(raw: string): string {
  return String(raw || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function resolveBrandPalette(truth?: ProductTruth | null) {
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

interface SpawnedProcessHandle {
  exited: Promise<number>;
  kill: () => void;
}

async function awaitProcWithTimeout(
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

function normalizeSafeRoutePath(rawRoute?: string): string {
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

async function resolveInlineLogoSvg(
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

const FONTS_READY_INLINE_SCRIPT = `<script>if(document.fonts&&document.fonts.ready){document.fonts.ready.then(function(){document.documentElement.setAttribute("data-fonts-ready","1");});}</script>`;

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
    : `<div class="device-frame device-frame--placeholder">
        <div class="device-bar"><span></span><span></span><span></span></div>
        <div class="placeholder-inner">
          <div class="placeholder-title">${escapeHtml(brand.productName)}</div>
          <div class="placeholder-sub">${escapeHtml(brand.tagline || spec.headline)}</div>
        </div>
       </div>`;

  const logoMarkup = params.logoDataUri
    ? `<img class="brand-logo" src="${params.logoDataUri}" alt="${escapeHtml(brand.productName)}" />`
    : `<span class="brand-dot"></span>`;

  let bodyInner = "";
  if (spec.template === "before_after") {
    const beforeItems = (spec.beforePoints && spec.beforePoints.length > 0
      ? spec.beforePoints
      : ["Manual spreadsheets & follow-ups", "Missed customer responses", "Zero visibility into conversion"])
      .map((p) => `<li>${escapeHtml(p)}</li>`)
      .join("");
    bodyInner = `
      <div class="split-grid">
        <div class="split-panel split-panel--before">
          <div class="panel-tag">${escapeHtml(spec.beforeLabel || "BEFORE")}</div>
          <ul class="pain-list">${beforeItems}</ul>
        </div>
        <div class="split-panel split-panel--after">
          <div class="panel-tag panel-tag--accent">${escapeHtml(spec.afterLabel || `WITH ${brand.productName.toUpperCase()}`)}</div>
          ${screenshotBlock}
        </div>
      </div>`;
  } else {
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
    width: 100%;
    height: 100%;
    padding: ${isCompact ? "44px 56px" : "68px 64px"};
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: ${isCompact ? "24px" : "36px"};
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
    font-size: ${isCompact ? "44px" : "60px"};
    line-height: 1.08;
    font-weight: 800;
    letter-spacing: -0.03em;
    color: #FFFFFF;
  }
  .sub {
    font-size: ${isCompact ? "21px" : "26px"};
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
function findChromeBinary(): string | null {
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

export const defaultFfmpegRunner: FfmpegRunner = async (args, outPath) => {
  const ffmpegBin =
    process.env.CRBN_FFMPEG_BIN?.trim() ||
    (fsSync.existsSync("/usr/bin/ffmpeg")
      ? "/usr/bin/ffmpeg"
      : fsSync.existsSync("/opt/homebrew/bin/ffmpeg")
      ? "/opt/homebrew/bin/ffmpeg"
      : "ffmpeg");
  try {
    const proc = Bun.spawn([ffmpegBin, "-y", ...args], {
      stdout: "ignore",
      stderr: "pipe",
    });
    const exitCode = await awaitProcWithTimeout(proc, 45_000);
    if (exitCode !== 0 || !fsSync.existsSync(outPath)) return false;
    const st = await fs.stat(outPath);
    return st.size > 0;
  } catch {
    return false;
  }
};

export interface VideoQualityInspectionResult {
  passed: boolean;
  byteSize: number;
  durationSec: number | null;
  blackDurationSec: number;
  blackRatio: number;
  reason?: string;
}

export async function inspectRenderedVideoQuality(
  videoAbsPath: string,
  options?: {
    ffmpegBin?: string;
    maxBlackRatio?: number;
    minBytes?: number;
  }
): Promise<VideoQualityInspectionResult> {
  const minBytes = options?.minBytes ?? 256;
  const maxBlackRatio = options?.maxBlackRatio ?? 0.85;
  if (!fsSync.existsSync(videoAbsPath)) {
    return {
      passed: false,
      byteSize: 0,
      durationSec: null,
      blackDurationSec: 0,
      blackRatio: 1,
      reason: "Rendered video file does not exist.",
    };
  }

  const st = await fs.stat(videoAbsPath);
  if (st.size < minBytes) {
    return {
      passed: false,
      byteSize: st.size,
      durationSec: null,
      blackDurationSec: 0,
      blackRatio: 1,
      reason: `Rendered video is empty or truncated (${st.size} bytes < ${minBytes} minBytes).`,
    };
  }

  const ffmpegBin =
    options?.ffmpegBin?.trim() ||
    process.env.CRBN_FFMPEG_BIN?.trim() ||
    (fsSync.existsSync("/usr/bin/ffmpeg")
      ? "/usr/bin/ffmpeg"
      : fsSync.existsSync("/opt/homebrew/bin/ffmpeg")
      ? "/opt/homebrew/bin/ffmpeg"
      : "ffmpeg");

  try {
    const proc = Bun.spawn(
      [
        ffmpegBin,
        "-hide_banner",
        "-i",
        videoAbsPath,
        "-vf",
        "blackdetect=d=0.4:pic_th=0.98",
        "-an",
        "-f",
        "null",
        "-",
      ],
      { stdout: "ignore", stderr: "pipe" }
    );
    const stderrPromise = proc.stderr
      ? new Response(proc.stderr).text().catch(() => "")
      : Promise.resolve("");
    const exitCode = await awaitProcWithTimeout(proc, 25_000);
    const stderrText = await stderrPromise;

    const durMatch = stderrText.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
    const durationSec = durMatch
      ? Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3])
      : null;

    if (exitCode !== 0 || durationSec === null || durationSec <= 0) {
      return {
        passed: false,
        byteSize: st.size,
        durationSec,
        blackDurationSec: 0,
        blackRatio: 1,
        reason: "Rendered MP4 failed FFmpeg stream decode / zero duration.",
      };
    }

    let blackDurationSec = 0;
    for (const m of stderrText.matchAll(/black_duration:\s*([0-9]+(?:\.[0-9]+)?)/g)) {
      blackDurationSec += Number(m[1]) || 0;
    }
    const blackRatio = Math.min(1, blackDurationSec / durationSec);
    if (blackRatio >= maxBlackRatio) {
      return {
        passed: false,
        byteSize: st.size,
        durationSec: Number(durationSec.toFixed(2)),
        blackDurationSec: Number(blackDurationSec.toFixed(2)),
        blackRatio: Number(blackRatio.toFixed(3)),
        reason: `Rendered video failed black-frame QC (${Math.round(blackRatio * 100)}% black frames >= ${Math.round(
          maxBlackRatio * 100
        )}% limit).`,
      };
    }

    return {
      passed: true,
      byteSize: st.size,
      durationSec: Number(durationSec.toFixed(2)),
      blackDurationSec: Number(blackDurationSec.toFixed(2)),
      blackRatio: Number(blackRatio.toFixed(3)),
    };
  } catch {
    // If ffmpeg binary is unavailable in minimal environment, fall back to byte-size gate
    return {
      passed: st.size >= minBytes,
      byteSize: st.size,
      durationSec: null,
      blackDurationSec: 0,
      blackRatio: 0,
    };
  }
}

export const EBU_LOUDNORM_FILTER = "loudnorm=I=-14:TP=-1.0:LRA=11";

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

function formatSrtTimestamp(seconds: number): string {
  const safe = Math.max(0, seconds);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.round((safe - Math.floor(safe)) * 1000);
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

export function buildSrtContent(captions: DemoCaptionEntry[]): string {
  return captions
    .map(
      (c, idx) =>
        `${idx + 1}\n${formatSrtTimestamp(c.startSec)} --> ${formatSrtTimestamp(c.endSec)}\n${c.text.trim()}\n`
    )
    .join("\n");
}

/**
 * Records a live-app product walkthrough `.mp4` (`16:9` 1920x1080 or `9:16` 1080x1920)
 * from the real PreviewPanel or live deployment URL, with optional hook card, captions,
 * and voiceover audio encoded via FFmpeg (`-movflags +faststart`).
 */
export function parseDomInventoryFromHtml(html: string): {
  title: string | null;
  headings: string[];
  interactiveElements: InspectedInteractiveElement[];
  looksEmpty: boolean;
} {
  const clean = (s: string) =>
    s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch?.[1] ? clean(titleMatch[1]) : null;

  const headings: string[] = [];
  const seenHeadings = new Set<string>();
  for (const m of html.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi)) {
    const text = clean(m[1] || "");
    if (text && text.length <= 140 && !seenHeadings.has(text.toLowerCase())) {
      seenHeadings.add(text.toLowerCase());
      headings.push(text);
    }
  }

  const interactiveElements: InspectedInteractiveElement[] = [];
  const seenSel = new Set<string>();
  const readAttr = (attrs: string, name: string): string | undefined => {
    const m = attrs.match(new RegExp(`\\b${name}=["']([^"']+)["']`, "i"));
    return m?.[1]?.trim() || undefined;
  };

  for (const m of html.matchAll(/<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
    const tag = m[1].toLowerCase();
    const attrs = m[2] || "";
    const text = clean(m[3] || "");
    const ariaLabel = readAttr(attrs, "aria-label");
    const testId = readAttr(attrs, "data-testid");
    const idAttr = readAttr(attrs, "id");
    const href = tag === "a" ? readAttr(attrs, "href") : undefined;
    if (!text && !ariaLabel && !testId) continue;
    const selector = testId
      ? `[data-testid="${testId}"]`
      : idAttr
      ? `#${idAttr}`
      : ariaLabel
      ? `${tag}[aria-label="${ariaLabel}"]`
      : `${tag}:has-text("${text.slice(0, 40)}")`;
    if (seenSel.has(selector)) continue;
    seenSel.add(selector);
    interactiveElements.push({
      tag,
      text: text.slice(0, 80),
      ariaLabel,
      testId,
      href,
      selector,
    });
    if (interactiveElements.length >= 40) break;
  }

  for (const m of html.matchAll(/<(input|textarea|select)\b([^>]*)>/gi)) {
    if (interactiveElements.length >= 40) break;
    const tag = m[1].toLowerCase();
    const attrs = m[2] || "";
    const typeAttr = readAttr(attrs, "type");
    if (typeAttr === "hidden") continue;
    const placeholder = readAttr(attrs, "placeholder");
    const ariaLabel = readAttr(attrs, "aria-label");
    const nameAttr = readAttr(attrs, "name");
    const testId = readAttr(attrs, "data-testid");
    const idAttr = readAttr(attrs, "id");
    const selector = testId
      ? `[data-testid="${testId}"]`
      : idAttr
      ? `#${idAttr}`
      : nameAttr
      ? `${tag}[name="${nameAttr}"]`
      : placeholder
      ? `${tag}[placeholder="${placeholder}"]`
      : tag;
    if (seenSel.has(selector)) continue;
    seenSel.add(selector);
    interactiveElements.push({
      tag,
      text: placeholder || ariaLabel || nameAttr || tag,
      ariaLabel,
      placeholder,
      testId,
      selector,
    });
  }

  const bodyTextLen = clean(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
  ).length;
  const looksEmpty =
    bodyTextLen < 40 ||
    /\b(no items yet|nothing here yet|empty state|get started by adding)\b/i.test(html);

  return { title, headings: headings.slice(0, 12), interactiveElements, looksEmpty };
}

const defaultDomInspectAdapter: DomInspectAdapter = async ({ url, screenshotPath }) => {
  const chromeBin = findChromeBinary();
  if (!chromeBin) return null;
  const tmpProfileRoot = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-dom-prof-"));
  try {
    const domProfile = path.join(tmpProfileRoot, "dom");
    const shotProfile = path.join(tmpProfileRoot, "shot");
    await fs.mkdir(domProfile, { recursive: true });
    await fs.mkdir(shotProfile, { recursive: true });
    const domProc = Bun.spawn(
      [
        chromeBin,
        "--headless=new",
        `--user-data-dir=${domProfile}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--password-store=basic",
        "--use-mock-keychain",
        "--disable-gpu",
        "--no-sandbox",
        "--virtual-time-budget=2500",
        "--dump-dom",
        url,
      ],
      { stdout: "pipe", stderr: "ignore" }
    );
    const html = await new Response(domProc.stdout).text().catch(() => "");
    await awaitProcWithTimeout(domProc, 15_000);

    const shotProc = Bun.spawn(
      [
        chromeBin,
        "--headless=new",
        `--user-data-dir=${shotProfile}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--password-store=basic",
        "--use-mock-keychain",
        "--disable-gpu",
        "--no-sandbox",
        "--hide-scrollbars",
        "--window-size=1440,900",
        "--force-device-scale-factor=2",
        `--screenshot=${screenshotPath}`,
        "--virtual-time-budget=2500",
        url,
      ],
      { stdout: "ignore", stderr: "ignore" }
    );
    await awaitProcWithTimeout(shotProc, 15_000);
    return { html, screenshotWritten: fsSync.existsSync(screenshotPath) };
  } catch {
    return null;
  } finally {
    await fs.rm(tmpProfileRoot, { recursive: true, force: true }).catch(() => {});
  }
};

/**
 * Phase 1 (Explore): Inspects a live app route and returns visible interactive DOM
 * elements + a fresh screenshot so the `creative` agent plans a custom storyboard.
 */
export async function inspectLiveAppRoute(params: {
  projectPath: string;
  baseUrl: string;
  route?: string;
  inspectAdapter?: DomInspectAdapter;
}): Promise<LiveAppInspectionResult> {
  const safeBaseUrl = validateSafePreviewBaseUrl(params.baseUrl);
  const route = normalizeSafeRoutePath(params.route);
  const targetUrl = route === "/" ? `${safeBaseUrl}/` : `${safeBaseUrl}${route}`;
  const slug =
    route
      .replace(/^\/+|\/+$/g, "")
      .replace(/[^a-z0-9]+/gi, "-")
      .toLowerCase() || "home";
  const screenshotRelPath = `company/artifacts/growth/inspect-${slug}.png`;
  const screenshotAbs = path.join(params.projectPath, screenshotRelPath);
  await fs.mkdir(path.dirname(screenshotAbs), { recursive: true });

  const adapter = params.inspectAdapter ?? defaultDomInspectAdapter;
  const inspected = await adapter({ url: targetUrl, screenshotPath: screenshotAbs });
  const parsed = parseDomInventoryFromHtml(inspected?.html || "");

  let screenshot: RenderedMediaAsset | null = null;
  if (inspected?.screenshotWritten && fsSync.existsSync(screenshotAbs)) {
    const bytes = new Uint8Array(await fs.readFile(screenshotAbs));
    if (bytes.byteLength > 0) {
      screenshot = {
        relPath: screenshotRelPath,
        fileName: path.basename(screenshotRelPath),
        mimeType: "image/png",
        bytes,
      };
    }
  }

  return {
    targetUrl,
    route,
    ...parsed,
    screenshot,
  };
}

let cachedHasSubtitlesFilter: boolean | null = null;

async function ffmpegHasSubtitlesFilter(): Promise<boolean> {
  if (cachedHasSubtitlesFilter !== null) return cachedHasSubtitlesFilter;
  const ffmpegBin = process.env.CRBN_FFMPEG_BIN?.trim() || "ffmpeg";
  try {
    const proc = Bun.spawn([ffmpegBin, "-hide_banner", "-filters"], {
      stdout: "pipe",
      stderr: "ignore",
    });
    const out = await new Response(proc.stdout).text().catch(() => "");
    await awaitProcWithTimeout(proc, 4000);
    cachedHasSubtitlesFilter = /\bsubtitles\b/.test(out);
  } catch {
    cachedHasSubtitlesFilter = false;
  }
  return cachedHasSubtitlesFilter;
}

async function probeVideoDurationSec(videoAbsPath: string): Promise<number | null> {
  const ffprobeBin = process.env.CRBN_FFPROBE_BIN?.trim() || "ffprobe";
  try {
    const proc = Bun.spawn(
      [
        ffprobeBin,
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        videoAbsPath,
      ],
      { stdout: "pipe", stderr: "ignore" }
    );
    const out = (await new Response(proc.stdout).text().catch(() => "")).trim();
    const code = await awaitProcWithTimeout(proc, 5000);
    if (code !== 0) return null;
    const parsed = Number(out);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

async function runCdpInteractiveWalkthrough(params: {
  url: string;
  width: number;
  height: number;
  steps: DemoActionStep[];
  captions?: DemoCaptionEntry[];
  fontSans?: string | null;
  accentColor?: string | null;
  outVideoPath: string;
  lastScreenshotOutPath?: string;
}): Promise<boolean> {
  const chromeBin = findChromeBinary();
  if (!chromeBin) return false;
  const isVertical = params.height > params.width;
  // HiDPI responsive CSS viewport -> exact native 1920x1080 (1.5x) or 1080x1920 (2.5x mobile) output!
  const dpr = isVertical ? 2.5 : 1.5;
  const logicalWidth = Math.round(params.width / dpr);
  const logicalHeight = Math.round(params.height / dpr);
  const captureFps = 12;
  const accent = params.accentColor || "#14B8A6";
  const fontFamily = params.fontSans || "Inter";
  const captionsList = Array.isArray(params.captions) ? params.captions : [];

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-cdp-walk-"));
  const userDataDir = path.join(tmpDir, "profile");
  let chromeProc: SpawnedProcessHandle | null = null;
  let ws: WebSocket | null = null;
  try {
    await fs.mkdir(userDataDir, { recursive: true });
    chromeProc = Bun.spawn(
      [
        chromeBin,
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--hide-scrollbars",
        "--remote-debugging-port=0",
        `--user-data-dir=${userDataDir}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--password-store=basic",
        "--use-mock-keychain",
        `--window-size=${logicalWidth},${logicalHeight}`,
        "about:blank",
      ],
      { stdout: "ignore", stderr: "pipe" }
    );

    const devToolsFile = path.join(userDataDir, "DevToolsActivePort");
    let debugPort = 0;
    for (let i = 0; i < 60; i++) {
      if (fsSync.existsSync(devToolsFile)) {
        const txt = await fs.readFile(devToolsFile, "utf-8").catch(() => "");
        const p = Number(txt.split("\n")[0]?.trim());
        if (p > 0) {
          debugPort = p;
          break;
        }
      }
      await Bun.sleep(100);
    }
    if (!debugPort) return false;

    const targetsRes = await fetch(`http://127.0.0.1:${debugPort}/json/list`, {
      signal: AbortSignal.timeout(4000),
    });
    const targets = (await targetsRes.json()) as Array<{
      type?: string;
      webSocketDebuggerUrl?: string;
    }>;
    const pageTarget = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (!pageTarget?.webSocketDebuggerUrl) return false;

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    const wsOpen = Promise.withResolvers<void>();
    const wsTimer = setTimeout(() => wsOpen.reject(new Error("CDP ws open timeout")), 5000);
    ws.addEventListener("open", () => {
      clearTimeout(wsTimer);
      wsOpen.resolve();
    });
    ws.addEventListener("error", (e) => {
      clearTimeout(wsTimer);
      wsOpen.reject(e);
    });
    await wsOpen.promise;

    let msgId = 0;
    const pending = new Map<
      number,
      { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }
    >();
    ws.addEventListener("message", (evt) => {
      try {
        const parsed = JSON.parse(String(evt.data)) as {
          id?: number;
          result?: Record<string, unknown>;
          error?: { message?: string };
        };
        if (parsed.id && pending.has(parsed.id)) {
          const p = pending.get(parsed.id)!;
          pending.delete(parsed.id);
          if (parsed.error) p.reject(new Error(parsed.error.message || "CDP error"));
          else p.resolve(parsed.result || {});
        }
      } catch {}
    });
    const sendCdp = (method: string, cdpParams: Record<string, unknown> = {}) => {
      const { promise, resolve, reject } = Promise.withResolvers<Record<string, unknown>>();
      const id = ++msgId;
      const t = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 8000);
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(t);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(t);
          reject(e);
        },
      });
      ws!.send(JSON.stringify({ id, method, params: cdpParams }));
      return promise;
    };

    await sendCdp("Page.enable");
    await sendCdp("Runtime.enable");
    await sendCdp("Emulation.setDeviceMetricsOverride", {
      width: logicalWidth,
      height: logicalHeight,
      deviceScaleFactor: dpr,
      mobile: isVertical,
    });
    await sendCdp("Page.navigate", { url: params.url });
    await Bun.sleep(900);

    const installOverlayHud = async () => {
      await sendCdp("Runtime.evaluate", {
        expression: `(() => {
          if (document.getElementById('__crbn_cursor')) return true;
          const st = document.createElement('style');
          st.textContent = [
            'body{padding-bottom:${isVertical ? "148px" : "88px"} !important;}',
            '#__crbn_cursor{position:fixed;z-index:2147483647;left:0;top:0;width:26px;height:26px;pointer-events:none;filter:drop-shadow(0 4px 10px rgba(0,0,0,0.55));transform-origin:3px 2px;}',
            '#__crbn_ripple{position:fixed;z-index:2147483646;left:0;top:0;width:36px;height:36px;border-radius:50%;border:2.5px solid ${accent};background:${accent}28;pointer-events:none;transform:translate(-50%,-50%) scale(0.2);opacity:0;}',
            '#__crbn_caption{position:fixed;z-index:2147483645;left:50%;bottom:${isVertical ? "28px" : "24px"};transform:translateX(-50%);width:max-content;max-width:90%;padding:${isVertical ? "10px 18px" : "11px 24px"};border-radius:999px;background:rgba(11,17,32,0.92);border:1px solid rgba(255,255,255,0.22);box-shadow:0 12px 32px rgba(0,0,0,0.6);color:#FFFFFF;font-family:${JSON.stringify(fontFamily)},-apple-system,sans-serif;font-size:${isVertical ? "14px" : "18px"};font-weight:700;line-height:1.3;text-align:center;letter-spacing:-0.01em;pointer-events:none;display:none;}'
          ].join('');
          document.head.appendChild(st);
          const cur = document.createElement('div');
          cur.id = '__crbn_cursor';
          cur.style.left = '${Math.round(logicalWidth * 0.55)}px';
          cur.style.top = '${Math.round(logicalHeight * 0.55)}px';
          cur.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M3.2 2.4L20.4 10.7C21.3 11.1 21.2 12.4 20.2 12.7L13.1 14.7L9.8 21.3C9.4 22.2 8.1 22.0 7.9 21.0L2.0 3.6C1.8 2.7 2.5 2.0 3.2 2.4Z" fill="#0F172A" stroke="#FFFFFF" stroke-width="2" stroke-linejoin="round"/></svg>';
          document.body.appendChild(cur);
          const rip = document.createElement('div');
          rip.id = '__crbn_ripple';
          document.body.appendChild(rip);
          const cap = document.createElement('div');
          cap.id = '__crbn_caption';
          document.body.appendChild(cap);
          return true;
        })()`,
        returnByValue: true,
      });
    };
    await installOverlayHud();

    let frameIdx = 0;
    let lastActiveCaption = "";
    let lastCleanShotBuf: Buffer | null = null;

    const syncCaptionForFrame = async (nextFrameIdx: number) => {
      if (captionsList.length === 0) return;
      const sec = nextFrameIdx / captureFps;
      const hit =
        captionsList.find((c) => sec >= c.startSec && sec <= c.endSec) ||
        (sec > (captionsList[captionsList.length - 1]?.endSec ?? 0)
          ? captionsList[captionsList.length - 1]
          : undefined);
      const nextText = hit?.text?.trim() || "";
      if (nextText === lastActiveCaption) return;
      lastActiveCaption = nextText;
      await sendCdp("Runtime.evaluate", {
        expression: `(() => {
          const el = document.getElementById('__crbn_caption');
          if (!el) return;
          const txt = ${JSON.stringify(nextText)};
          el.textContent = txt;
          el.style.display = txt ? 'block' : 'none';
        })()`,
      });
    };

    const captureFrame = async (repeat = 1) => {
      await syncCaptionForFrame(frameIdx + 1);
      const res = await sendCdp("Page.captureScreenshot", { format: "png" });
      const b64 = typeof res.data === "string" ? res.data : "";
      if (!b64) return;
      const buf = Buffer.from(b64, "base64");
      lastCleanShotBuf = buf;
      for (let r = 0; r < repeat; r++) {
        frameIdx++;
        const fp = path.join(tmpDir, `frame_${String(frameIdx).padStart(4, "0")}.png`);
        await fs.writeFile(fp, buf);
      }
    };

    let curX = Math.round(logicalWidth * 0.55);
    let curY = Math.round(logicalHeight * 0.55);
    await captureFrame(6);

    const findBox = async (
      step: DemoActionStep
    ): Promise<{ x: number; y: number; width: number; height: number } | null> => {
      const selJson = JSON.stringify(step.selector || "");
      const txtJson = JSON.stringify(step.text || "");
      const evalRes = await sendCdp("Runtime.evaluate", {
        expression: `(() => {
          const sel = ${selJson};
          const txt = ${txtJson};
          let el = null;
          if (sel) {
            try { el = document.querySelector(sel); } catch {}
          }
          if (!el && txt) {
            const all = Array.from(document.querySelectorAll('button,a,input,label,[role="button"]'));
            el = all.find((n) => (n.textContent || '').toLowerCase().includes(txt.toLowerCase())) || null;
          }
          if (!el) return null;
          const r0 = el.getBoundingClientRect();
          if (r0.bottom > window.innerHeight - ${isVertical ? 150 : 96} || r0.top < 24) {
            window.scrollBy(0, r0.top - Math.round(window.innerHeight * 0.34));
          }
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height };
        })()`,
        returnByValue: true,
      });
      const val = (
        evalRes.result as
          | { value?: { x: number; y: number; width: number; height: number } | null }
          | undefined
      )?.value;
      return val && Number.isFinite(val.x) && Number.isFinite(val.y) ? val : null;
    };

    const moveCursorSmooth = async (tx: number, ty: number) => {
      const interpSteps = 8;
      const sx = curX;
      const sy = curY;
      for (let i = 1; i <= interpSteps; i++) {
        const t = i / interpSteps;
        // Smooth cubic ease-in-out
        const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        const nx = Math.round(sx + (tx - sx) * eased);
        const ny = Math.round(sy + (ty - sy) * eased);
        await sendCdp("Runtime.evaluate", {
          expression: `(() => { const el = document.getElementById('__crbn_cursor'); if (el) { el.style.left = '${nx}px'; el.style.top = '${ny}px'; } })()`,
        });
        await captureFrame(1);
      }
      curX = Math.round(tx);
      curY = Math.round(ty);
    };

    for (const s of params.steps) {
      if (s.action === "wait") {
        const ms = Math.min(3000, Math.max(200, Number(s.ms) || 600));
        await Bun.sleep(Math.min(300, ms));
        await captureFrame(Math.max(4, Math.round((ms / 1000) * captureFps)));
      } else if (s.action === "scroll") {
        const dy = Number(s.y) || 360;
        for (let i = 0; i < 6; i++) {
          await sendCdp("Runtime.evaluate", {
            expression: `window.scrollBy(0, ${Math.round(dy / 6)})`,
          });
          await captureFrame(1);
        }
      } else if (s.action === "navigate" && s.value) {
        const nextUrl = new URL(s.value, params.url).toString();
        await sendCdp("Page.navigate", { url: nextUrl });
        await Bun.sleep(650);
        await installOverlayHud();
        lastActiveCaption = "";
        await captureFrame(6);
      } else if (s.action === "click") {
        const box = await findBox(s);
        if (box) {
          // Land pointer slightly right of center so button label stays 100% readable
          const targetX = Math.min(logicalWidth - 18, Math.round(box.x + Math.min(48, box.width * 0.22)));
          const targetY = Math.round(box.y + 4);
          await moveCursorSmooth(targetX, targetY);
          await sendCdp("Runtime.evaluate", {
            expression: `(() => {
              const c = document.getElementById('__crbn_cursor');
              const r = document.getElementById('__crbn_ripple');
              if (c) c.style.transform = 'scale(0.88)';
              if (r) { r.style.left = '${targetX}px'; r.style.top = '${targetY}px'; r.style.transform = 'translate(-50%,-50%) scale(0.55)'; r.style.opacity = '0.95'; }
            })()`,
          });
          await sendCdp("Input.dispatchMouseEvent", {
            type: "mousePressed",
            x: box.x,
            y: box.y,
            button: "left",
            clickCount: 1,
          });
          await sendCdp("Input.dispatchMouseEvent", {
            type: "mouseReleased",
            x: box.x,
            y: box.y,
            button: "left",
            clickCount: 1,
          });
          await captureFrame(2);
          await sendCdp("Runtime.evaluate", {
            expression: `(() => {
              const c = document.getElementById('__crbn_cursor');
              const r = document.getElementById('__crbn_ripple');
              if (c) c.style.transform = 'scale(1)';
              if (r) { r.style.transform = 'translate(-50%,-50%) scale(1.35)'; r.style.opacity = '0.45'; }
            })()`,
          });
          await captureFrame(2);
          await sendCdp("Runtime.evaluate", {
            expression: `(() => { const r = document.getElementById('__crbn_ripple'); if (r) r.style.opacity = '0'; })()`,
          });
          await Bun.sleep(180);
          await captureFrame(8);
        }
      } else if (s.action === "fill") {
        const box = await findBox(s);
        if (box) {
          await moveCursorSmooth(box.x, box.y);
          await sendCdp("Input.dispatchMouseEvent", {
            type: "mousePressed",
            x: box.x,
            y: box.y,
            button: "left",
            clickCount: 1,
          });
          await sendCdp("Input.dispatchMouseEvent", {
            type: "mouseReleased",
            x: box.x,
            y: box.y,
            button: "left",
            clickCount: 1,
          });
          const val = String(s.value || "");
          const chunkSize = Math.max(1, Math.ceil(val.length / 8));
          for (let i = 0; i < val.length; i += chunkSize) {
            await sendCdp("Input.insertText", { text: val.slice(i, i + chunkSize) });
            await captureFrame(1);
          }
          await captureFrame(4);
        }
      }
    }
    await captureFrame(10);

    if (params.lastScreenshotOutPath && lastCleanShotBuf) {
      await fs.writeFile(params.lastScreenshotOutPath, lastCleanShotBuf).catch(() => {});
    }

    if (frameIdx < 2) return false;
    const cdpMp4 = path.join(tmpDir, "cdp-walkthrough.mp4");
    const encoded = await defaultFfmpegRunner(
      [
        "-framerate",
        String(captureFps),
        "-i",
        path.join(tmpDir, "frame_%04d.png"),
        "-vf",
        `scale=${params.width}:${params.height}:flags=lanczos:force_original_aspect_ratio=decrease,pad=${params.width}:${params.height}:(ow-iw)/2:(oh-ih)/2:color=#0B1120,fps=30`,
        "-c:v",
        "libx264",
        "-crf",
        "18",
        "-preset",
        "fast",
        "-pix_fmt",
        "yuv420p",
        cdpMp4,
      ],
      cdpMp4
    );
    if (!encoded || !fsSync.existsSync(cdpMp4)) return false;
    await fs.copyFile(cdpMp4, params.outVideoPath);
    return fsSync.existsSync(params.outVideoPath);
  } catch {
    return false;
  } finally {
    try {
      ws?.close();
    } catch {}
    try {
      chromeProc?.kill();
      if (chromeProc) await awaitProcWithTimeout(chromeProc, 2000);
    } catch {}
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

let cachedPlaywrightAvailable: boolean | null = null;

async function isPlaywrightPackageResolvable(nodeBin: string): Promise<boolean> {
  if (cachedPlaywrightAvailable !== null) return cachedPlaywrightAvailable;
  try {
    const proc = Bun.spawn(
      [nodeBin, "-e", 'import("playwright").then(()=>process.exit(0)).catch(()=>process.exit(1))'],
      { stdout: "ignore", stderr: "ignore" }
    );
    const code = await awaitProcWithTimeout(proc, 2500);
    cachedPlaywrightAvailable = code === 0;
  } catch {
    cachedPlaywrightAvailable = false;
  }
  return cachedPlaywrightAvailable;
}

const defaultPlaywrightWalkthroughAdapter: PlaywrightWalkthroughAdapter = async ({
  url,
  width,
  height,
  steps,
  captions,
  fontSans,
  accentColor,
  outVideoPath,
}) => {
  if (!Array.isArray(steps) || steps.length === 0) return false;
  const nodeBin = fsSync.existsSync("/usr/local/bin/node")
    ? "/usr/local/bin/node"
    : "node";

  if (await isPlaywrightPackageResolvable(nodeBin)) {
    const isVertical = height > width;
    const dpr = isVertical ? 2.5 : 1.5;
    const logicalW = Math.round(width / dpr);
    const logicalH = Math.round(height / dpr);
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-pw-rec-"));
    const scriptPath = path.join(tmpDir, "record.mjs");
    const scriptBody = `
      import { chromium } from "playwright";
      import fs from "node:fs";
      const [url, wRaw, hRaw, lwRaw, lhRaw, dprRaw, stepsJson, capsJson, videoDir, outPath] = process.argv.slice(2);
      const width = Number(wRaw) || 1920;
      const height = Number(hRaw) || 1080;
      const logicalW = Number(lwRaw) || 1280;
      const logicalH = Number(lhRaw) || 720;
      const dpr = Number(dprRaw) || 1.5;
      const steps = JSON.parse(stepsJson || "[]");
      const captions = JSON.parse(capsJson || "[]");
      const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
      const context = await browser.newContext({
        viewport: { width: logicalW, height: logicalH },
        deviceScaleFactor: dpr,
        isMobile: height > width,
        recordVideo: { dir: videoDir, size: { width, height } },
      });
      const page = await context.newPage();
      const tStart = Date.now();
      await page.goto(url, { waitUntil: "networkidle", timeout: 15000 }).catch(() => {});
      await page.addStyleTag({ content: "#__crbn_cursor{position:fixed;z-index:2147483647;width:26px;height:26px;pointer-events:none;transition:left .26s cubic-bezier(.22,1,.36,1),top .26s cubic-bezier(.22,1,.36,1),transform .15s ease;filter:drop-shadow(0 4px 10px rgba(0,0,0,0.55));}#__crbn_caption{position:fixed;z-index:2147483645;left:50%;bottom:30px;transform:translateX(-50%);max-width:88%;padding:11px 22px;border-radius:999px;background:rgba(11,17,32,0.9);border:1px solid rgba(255,255,255,0.2);color:#fff;font-weight:700;font-size:17px;text-align:center;pointer-events:none;display:none;}" }).catch(() => {});
      await page.evaluate(() => {
        const el = document.createElement("div"); el.id = "__crbn_cursor"; el.style.left = "55%"; el.style.top = "55%";
        el.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none"><path d="M3.2 2.4L20.4 10.7C21.3 11.1 21.2 12.4 20.2 12.7L13.1 14.7L9.8 21.3C9.4 22.2 8.1 22.0 7.9 21.0L2.0 3.6C1.8 2.7 2.5 2.0 3.2 2.4Z" fill="#0F172A" stroke="#FFFFFF" stroke-width="2"/></svg>';
        document.body.appendChild(el);
        const cap = document.createElement("div"); cap.id = "__crbn_caption"; document.body.appendChild(cap);
      }).catch(() => {});
      const syncCap = async () => {
        if (!captions.length) return;
        const sec = (Date.now() - tStart) / 1000;
        const hit = captions.find((c) => sec >= c.startSec && sec <= c.endSec) || captions[0];
        const txt = hit ? String(hit.text || "").trim() : "";
        await page.evaluate((t) => { const c = document.getElementById("__crbn_caption"); if (c) { c.textContent = t; c.style.display = t ? "block" : "none"; } }, txt).catch(() => {});
      };
      const moveCursor = async (loc) => {
        await syncCap();
        const box = await loc.boundingBox().catch(() => null);
        if (box) {
          const x = box.x + box.width * 0.65;
          const y = box.y + box.height / 2;
          await page.evaluate(([cx, cy]) => { const el = document.getElementById("__crbn_cursor"); if (el) { el.style.left = cx + "px"; el.style.top = cy + "px"; } }, [x, y]).catch(() => {});
          await page.waitForTimeout(300);
        }
      };
      await syncCap();
      await page.waitForTimeout(500);
      for (const s of steps) {
        try {
          await syncCap();
          if (s.action === "wait") { await page.waitForTimeout(Math.min(5000, Number(s.ms) || 600)); }
          else if (s.action === "scroll") { await page.evaluate((dy) => window.scrollBy({ top: dy, behavior: "smooth" }), Number(s.y) || 400); await page.waitForTimeout(500); }
          else if (s.action === "navigate" && s.value) { const nextUrl = new URL(s.value, url).toString(); await page.goto(nextUrl, { waitUntil: "networkidle", timeout: 10000 }); await page.waitForTimeout(500); }
          else if (s.action === "click") {
            const loc = s.selector ? page.locator(s.selector).first() : s.text ? page.getByText(s.text).first() : null;
            if (loc) { await moveCursor(loc); await loc.click({ timeout: 5000 }); await page.waitForTimeout(550); }
          } else if (s.action === "fill") {
            const loc = s.selector ? page.locator(s.selector).first() : null;
            if (loc) { await moveCursor(loc); await loc.click({ timeout: 5000 }); await loc.pressSequentially(String(s.value || ""), { delay: 40 }); await page.waitForTimeout(350); }
          }
        } catch {}
      }
      await syncCap();
      await page.waitForTimeout(900);
      const vid = page.video();
      await context.close();
      await browser.close();
      if (vid) {
        const src = await vid.path();
        if (src && fs.existsSync(src)) fs.copyFileSync(src, outPath);
      }
    `;
    try {
      await fs.writeFile(scriptPath, scriptBody, "utf-8");
      const proc = Bun.spawn(
        [
          nodeBin,
          scriptPath,
          url,
          String(width),
          String(height),
          String(logicalW),
          String(logicalH),
          String(dpr),
          JSON.stringify(steps),
          JSON.stringify(captions || []),
          tmpDir,
          outVideoPath,
        ],
        { stdout: "ignore", stderr: "ignore" }
      );
      const code = await awaitProcWithTimeout(proc, 35_000);
      if (code === 0 && fsSync.existsSync(outVideoPath)) return true;
    } catch {
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
  return await runCdpInteractiveWalkthrough({
    url,
    width,
    height,
    steps,
    captions,
    fontSans,
    accentColor,
    outVideoPath,
  });
};

export async function extractVideoKeyframes(params: {
  projectPath: string;
  videoAbsPath: string;
  baseRelDir: string;
  prefix: string;
  ffmpegRunner?: FfmpegRunner;
}): Promise<RenderedMediaAsset[]> {
  const runner = params.ffmpegRunner ?? defaultFfmpegRunner;
  const isCustomRunner = Boolean(
    params.ffmpegRunner && params.ffmpegRunner !== defaultFfmpegRunner
  );
  const duration = isCustomRunner ? null : await probeVideoDurationSec(params.videoAbsPath);
  const offsets = duration
    ? [
        { label: "start", sec: Math.min(1.0, Math.max(0.2, duration * 0.12)).toFixed(2) },
        { label: "mid", sec: (duration * 0.55).toFixed(2) },
        { label: "end", sec: Math.max(0.6, duration - 1.0).toFixed(2) },
      ]
    : [
        { label: "start", sec: "0.3" },
        { label: "mid", sec: "2.5" },
        { label: "end", sec: "4.5" },
      ];
  const frames: RenderedMediaAsset[] = [];
  for (const item of offsets) {
    const rawRel = `${params.baseRelDir}/${params.prefix}-keyframe-${item.label}.png`.replace(
      /^\/+/,
      ""
    );
    const relPath = rawRel.startsWith("company/") ? rawRel : `company/${rawRel}`;
    const outAbs = path.join(params.projectPath, relPath);
    await fs.mkdir(path.dirname(outAbs), { recursive: true });
    const ok = await runner(
      ["-ss", item.sec, "-i", params.videoAbsPath, "-frames:v", "1", "-q:v", "2", outAbs],
      outAbs
    );
    if (ok && fsSync.existsSync(outAbs)) {
      const bytes = new Uint8Array(await fs.readFile(outAbs));
      if (bytes.byteLength > 0) {
        frames.push({
          relPath,
          fileName: path.basename(relPath),
          mimeType: "image/png",
          bytes,
        });
      }
    }
  }
  return frames;
}
/**
 * Phase 2 + Phase 3: Records a live-app product walkthrough `.mp4` (`16:9` or `9:16`)
 * with optional 2.5s Branded Hook Card + interactive Playwright steps (animated cursor)
 * + 2.5s Branded CTA End Card + burned captions + 3 visual self-check keyframes.
 */
export async function recordAppDemoVideo(
  options: RecordDemoOptions
): Promise<{
  asset: RenderedMediaAsset | null;
  keyframes: RenderedMediaAsset[];
  ffmpegArgs: string[];
  targetUrl: string;
  usedPlaywright: boolean;
}> {
  const aspect = options.aspect || "16:9";
  const width = aspect === "9:16" ? 1080 : 1920;
  const height = aspect === "9:16" ? 1920 : 1080;
  const safeBaseUrl = validateSafePreviewBaseUrl(options.baseUrl);
  const route = normalizeSafeRoutePath(options.route);
  const targetUrl = route === "/" ? `${safeBaseUrl}/` : `${safeBaseUrl}${route}`;

  const { relPath, absPath: outAbs } = resolveSafeCompanyMediaOutPath(
    options.projectPath,
    options.outRelPath,
    `company/artifacts/growth/demo-${aspect.replace(":", "x")}-${Date.now()}.mp4`
  );
  await fs.mkdir(path.dirname(outAbs), { recursive: true });
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-demo-video-"));
  const runner = options.ffmpegRunner ?? defaultFfmpegRunner;
  const renderAdapter = options.renderAdapter ?? defaultHtmlRenderAdapter;
  let usedPlaywright = false;

  try {
    const segments: string[] = [];
    const logoDataUri = await resolveInlineLogoSvg(options.projectPath, options.productTruth);

    if (options.hookText?.trim()) {
      const hookHtml = buildVideoBumperHtml({
        variant: "hook",
        eyebrow: options.productTruth?.product_name || "Live Product Demo",
        headline: options.hookText.trim(),
        truth: options.productTruth,
        logoDataUri,
        width,
        height,
      });
      const hookPng = path.join(tmpDir, "hook.png");
      const hookMp4 = path.join(tmpDir, "seg-hook.mp4");
      const hookRendered = await renderAdapter({
        html: hookHtml,
        outPath: hookPng,
        width,
        height,
        deviceScaleFactor: 1,
        format: "png",
      });
      if (hookRendered && fsSync.existsSync(hookPng)) {
        const ok = await runner(
          [
            "-i",
            hookPng,
            "-vf",
            `scale=${width}:${height}:flags=lanczos:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=#0B1120,zoompan=z='min(zoom+0.0005,1.035)':d=66:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${width}x${height}:fps=30`,
            "-t",
            "2.2",
            "-c:v",
            "libx264",
            "-crf",
            "18",
            "-preset",
            "fast",
            "-pix_fmt",
            "yuv420p",
            hookMp4,
          ],
          hookMp4
        );
        if (ok) segments.push(hookMp4);
      }
    }

    const pwAdapter = options.playwrightAdapter ?? defaultPlaywrightWalkthroughAdapter;
    const rawWalkthroughVideo = path.join(tmpDir, "walkthrough.mp4");
    const walkthroughMp4 = path.join(tmpDir, "seg-walkthrough.mp4");
    const usingDefaultPwAdapter = !options.playwrightAdapter;
    if (Array.isArray(options.steps) && options.steps.length > 0) {
      const pwOk = await pwAdapter({
        url: targetUrl,
        width,
        height,
        steps: options.steps,
        captions: options.captions,
        fontSans: options.productTruth?.brand_tokens?.font_sans,
        accentColor: options.productTruth?.brand_tokens?.accent_color,
        outVideoPath: rawWalkthroughVideo,
      });
      if (pwOk && fsSync.existsSync(rawWalkthroughVideo)) {
        usedPlaywright = true;
      }
    }

    let mainFfmpegArgs: string[] = [];
    if (usedPlaywright) {
      const vfParts = [
        `scale=${width}:${height}:flags=lanczos:force_original_aspect_ratio=decrease`,
        `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=#0B1120`,
        "fps=30",
      ];
      // Default adapter already burns crisp HTML/CSS captions inside the browser viewport;
      // only apply FFmpeg `subtitles=` when a custom adapter or mock ffmpegRunner is supplied.
      const shouldApplyFfmpegSubtitles =
        Boolean(options.captions && options.captions.length > 0) &&
        !usingDefaultPwAdapter &&
        (options.ffmpegRunner ? true : await ffmpegHasSubtitlesFilter());
      if (shouldApplyFfmpegSubtitles && options.captions) {
        const srtPath = path.join(tmpDir, "captions.srt");
        await fs.writeFile(srtPath, buildSrtContent(options.captions), "utf-8");
        const escapedSrt = srtPath.replace(/\\/g, "/").replace(/:/g, "\\:");
        vfParts.push(
          `subtitles='${escapedSrt}':force_style='Fontsize=22,PrimaryColour=&H00FFFFFF&,OutlineColour=&H00000000&,Outline=2'`
        );
      }
      const targetMainOut = segments.length > 0 || options.ctaText ? walkthroughMp4 : outAbs;
      mainFfmpegArgs = [
        "-i",
        rawWalkthroughVideo,
        "-vf",
        vfParts.join(","),
        "-c:v",
        "libx264",
        "-crf",
        "18",
        "-preset",
        "fast",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        targetMainOut,
      ];
      const ok = await runner(mainFfmpegArgs, targetMainOut);
      if (!ok) return { asset: null, keyframes: [], ffmpegArgs: mainFfmpegArgs, targetUrl, usedPlaywright };
      if (targetMainOut !== outAbs) segments.push(walkthroughMp4);
    } else {
      const shots = await capturePreviewScreenshots({
        projectPath: options.projectPath,
        baseUrl: options.baseUrl,
        routes: [route],
        captureAdapter: options.captureAdapter,
      });
      const preferredShot =
        shots.find((s) => (aspect === "9:16" ? s.viewport === "mobile" : s.viewport === "desktop")) ||
        shots[0];
      const framePath = path.join(tmpDir, "frame.png");
      if (preferredShot) {
        await fs.writeFile(framePath, preferredShot.bytes);
      } else {
        const existing = path.join(
          options.projectPath,
          ".80degrees",
          "screenshots",
          aspect === "9:16" ? "mobile-home.png" : "desktop-home.png"
        );
        if (fsSync.existsSync(existing)) {
          await fs.copyFile(existing, framePath);
        } else {
          return { asset: null, keyframes: [], ffmpegArgs: [], targetUrl, usedPlaywright };
        }
      }

      const canBurnSubtitles = options.ffmpegRunner
        ? true
        : await ffmpegHasSubtitlesFilter();
      // When FFmpeg lacks `libass` on host OS, composite caption pill via HTML renderer before zoompan
      if (options.captions && options.captions.length > 0 && !canBurnSubtitles && !options.renderAdapter) {
        try {
          const rawShotB64 = (await fs.readFile(framePath)).toString("base64");
          const capText = escapeHtml(options.captions[0]?.text || "");
          const capOverlayHtml = `<!doctype html><html><body style="margin:0;width:${width}px;height:${height}px;background:#0B1120;position:relative;overflow:hidden;font-family:-apple-system,sans-serif;"><img src="data:image/png;base64,${rawShotB64}" style="width:100%;height:100%;object-fit:contain;"/><div style="position:absolute;left:50%;bottom:${aspect === "9:16" ? "96px" : "48px"};transform:translateX(-50%);max-width:86%;padding:16px 32px;border-radius:999px;background:rgba(11,17,32,0.9);border:1px solid rgba(255,255,255,0.2);color:#fff;font-size:${aspect === "9:16" ? "32px" : "28px"};font-weight:700;text-align:center;">${capText}</div></body></html>`;
          const captionedPng = path.join(tmpDir, "frame-captioned.png");
          const capOk = await renderAdapter({
            html: capOverlayHtml,
            outPath: captionedPng,
            width,
            height,
            deviceScaleFactor: 1,
            format: "png",
          });
          if (capOk && fsSync.existsSync(captionedPng)) {
            await fs.copyFile(captionedPng, framePath);
          }
        } catch {}
      }

      const filterParts: string[] = [
        `scale=${width}:${height}:flags=lanczos:force_original_aspect_ratio=decrease`,
        `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=#0B1120`,
        `zoompan=z='min(zoom+0.0008,1.08)':d=150:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${width}x${height}:fps=30`,
      ];
      if (options.captions && options.captions.length > 0 && canBurnSubtitles) {
        const srtPath = path.join(tmpDir, "captions.srt");
        await fs.writeFile(srtPath, buildSrtContent(options.captions), "utf-8");
        const escapedSrt = srtPath.replace(/\\/g, "/").replace(/:/g, "\\:");
        filterParts.push(
          `subtitles='${escapedSrt}':force_style='Fontsize=22,PrimaryColour=&H00FFFFFF&,OutlineColour=&H00000000&,Outline=2'`
        );
      }
      const targetMainOut = segments.length > 0 || options.ctaText ? walkthroughMp4 : outAbs;
      mainFfmpegArgs = ["-i", framePath];
      if (options.voiceoverPath && fsSync.existsSync(options.voiceoverPath) && targetMainOut === outAbs) {
        mainFfmpegArgs.push(
          "-i",
          options.voiceoverPath,
          "-af",
          EBU_LOUDNORM_FILTER,
          "-c:a",
          "aac",
          "-b:a",
          "192k",
          "-shortest"
        );
      }
      mainFfmpegArgs.push(
        "-vf",
        filterParts.join(","),
        "-t",
        "5",
        "-c:v",
        "libx264",
        "-crf",
        "18",
        "-preset",
        "fast",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        targetMainOut
      );
      const ok = await runner(mainFfmpegArgs, targetMainOut);
      if (!ok) return { asset: null, keyframes: [], ffmpegArgs: mainFfmpegArgs, targetUrl, usedPlaywright };
      if (targetMainOut !== outAbs) segments.push(walkthroughMp4);
    }

    if (options.ctaText?.trim()) {
      const ctaHtml = buildVideoBumperHtml({
        variant: "cta",
        eyebrow: "Ready to Launch",
        headline: options.productTruth?.product_name || "Try It Today",
        subheadline: options.productTruth?.tagline || undefined,
        ctaText: options.ctaText.trim(),
        truth: options.productTruth,
        logoDataUri,
        width,
        height,
      });
      const ctaPng = path.join(tmpDir, "cta.png");
      const ctaMp4 = path.join(tmpDir, "seg-cta.mp4");
      const ctaRendered = await renderAdapter({
        html: ctaHtml,
        outPath: ctaPng,
        width,
        height,
        deviceScaleFactor: 1,
        format: "png",
      });
      if (ctaRendered && fsSync.existsSync(ctaPng)) {
        const ok = await runner(
          [
            "-i",
            ctaPng,
            "-vf",
            `scale=${width}:${height}:flags=lanczos:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=#0B1120,zoompan=z='min(zoom+0.0004,1.03)':d=75:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${width}x${height}:fps=30`,
            "-t",
            "2.5",
            "-c:v",
            "libx264",
            "-crf",
            "18",
            "-preset",
            "fast",
            "-pix_fmt",
            "yuv420p",
            ctaMp4,
          ],
          ctaMp4
        );
        if (ok) segments.push(ctaMp4);
      }
    }

    if (segments.length > 0) {
      const listFile = path.join(tmpDir, "concat.txt");
      await fs.writeFile(
        listFile,
        segments.map((s) => `file '${s.replace(/'/g, "'\\''")}'`).join("\n") + "\n",
        "utf-8"
      );
      const concatArgs = ["-f", "concat", "-safe", "0", "-i", listFile];
      if (options.voiceoverPath && fsSync.existsSync(options.voiceoverPath)) {
        concatArgs.push(
          "-i",
          options.voiceoverPath,
          "-af",
          EBU_LOUDNORM_FILTER,
          "-c:a",
          "aac",
          "-b:a",
          "192k",
          "-shortest"
        );
      }
      concatArgs.push(
        "-c:v",
        "libx264",
        "-crf",
        "18",
        "-preset",
        "fast",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        outAbs
      );
      const stitchedOk = await runner(concatArgs, outAbs);
      if (!stitchedOk) {
        return { asset: null, keyframes: [], ffmpegArgs: concatArgs, targetUrl, usedPlaywright };
      }
      mainFfmpegArgs = concatArgs;
    }
    if (!fsSync.existsSync(outAbs)) {
      return { asset: null, keyframes: [], ffmpegArgs: mainFfmpegArgs, targetUrl, usedPlaywright };
    }
    if (runner === defaultFfmpegRunner) {
      const qc = await inspectRenderedVideoQuality(outAbs);
      if (!qc.passed) {
        return { asset: null, keyframes: [], ffmpegArgs: mainFfmpegArgs, targetUrl, usedPlaywright };
      }
    }

    const bytes = new Uint8Array(await fs.readFile(outAbs));
    const baseRelDir = path.dirname(relPath).replace(/^\.$/, "artifacts/growth");
    const prefix = path.basename(relPath, path.extname(relPath));
    const keyframes = await extractVideoKeyframes({
      projectPath: options.projectPath,
      videoAbsPath: outAbs,
      baseRelDir,
      prefix,
      ffmpegRunner: runner,
    });

    return {
      asset: {
        relPath,
        fileName: path.basename(relPath),
        mimeType: "video/mp4",
        bytes,
      },
      keyframes,
      ffmpegArgs: mainFfmpegArgs,
      targetUrl,
      usedPlaywright,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

function resolveWorkspaceMediaAbsPath(projectPath: string, relOrDirty: string): string | null {
  const clean = String(relOrDirty || "")
    .trim()
    .replace(/^agent-files\/+/, "")
    .replace(/^\/+/, "");
  if (!clean || clean.includes("..")) return null;
  const safeRoot = path.resolve(projectPath);
  const candidates = [
    path.join(projectPath, clean),
    path.join(projectPath, "company", clean),
  ];
  for (const cand of candidates) {
    const resolved = path.resolve(cand);
    if (resolved.startsWith(safeRoot + path.sep) && fsSync.existsSync(resolved)) {
      return resolved;
    }
  }
  return null;
}

function buildTransparentOverlayPillHtml(params: {
  text: string;
  position: "top" | "bottom";
  width: number;
  height: number;
  truth?: ProductTruth | null;
}): string {
  const brand = resolveBrandPalette(params.truth);
  const isVertical = params.height > params.width;
  const posCss =
    params.position === "top"
      ? `top:${isVertical ? "118px" : "44px"};`
      : `bottom:${isVertical ? "148px" : "52px"};`;
  const fontSize =
    params.position === "top"
      ? isVertical
        ? 38
        : 34
      : isVertical
      ? 34
      : 30;
  const safeFontFamily = `${brand.fontSans}, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
  return `<!doctype html><html><head><meta charset="utf-8"/></head><body style="margin:0;width:${params.width}px;height:${params.height}px;background:transparent;position:relative;overflow:hidden;font-family:${safeFontFamily};"><div style="position:absolute;left:50%;${posCss}transform:translateX(-50%);max-width:86%;padding:${isVertical ? "16px 30px" : "14px 28px"};border-radius:999px;background:rgba(11,17,32,0.88);border:1.5px solid rgba(255,255,255,0.22);box-shadow:0 16px 40px rgba(0,0,0,0.55);color:#FFFFFF;font-size:${fontSize}px;font-weight:700;line-height:1.25;letter-spacing:-0.015em;text-align:center;">${escapeHtml(
    params.text
  )}</div></body></html>`;
}

/**
 * Multi-scene hybrid story video compositor (`crbn-media compose`):
 * Combines AI B-roll clips, live Playwright Retina app walkthroughs, motion stills,
 * and branded HTML bumpers with timed frosted-pill captions, human TTS voiceover,
 * and ducked instrumental music into a single broadcast-grade H.264 `.mp4`.
 */
export async function composeHybridStoryVideo(options: {
  projectPath: string;
  spec: StoryVideoSpec;
  outRelPath?: string;
  baseUrl?: string | null;
  productTruth?: ProductTruth;
  renderAdapter?: HtmlRenderAdapter;
  captureAdapter?: PreviewCaptureAdapter;
  playwrightAdapter?: PlaywrightWalkthroughAdapter;
  ffmpegRunner?: FfmpegRunner;
}): Promise<{
  asset: RenderedMediaAsset | null;
  keyframes: RenderedMediaAsset[];
  sceneCount: number;
}> {
  const scenes = Array.isArray(options.spec?.scenes) ? options.spec.scenes : [];
  if (scenes.length === 0) {
    return { asset: null, keyframes: [], sceneCount: 0 };
  }

  const aspect: "16:9" | "9:16" = options.spec.aspect === "9:16" ? "9:16" : "16:9";
  const width = aspect === "9:16" ? 1080 : 1920;
  const height = aspect === "9:16" ? 1920 : 1080;
  const { relPath, absPath: outAbs } = resolveSafeCompanyMediaOutPath(
    options.projectPath,
    options.outRelPath,
    `company/artifacts/growth/story-${aspect.replace(":", "x")}.mp4`
  );
  await fs.mkdir(path.dirname(outAbs), { recursive: true });

  const runner = options.ffmpegRunner ?? defaultFfmpegRunner;
  const renderAdapter = options.renderAdapter ?? defaultHtmlRenderAdapter;
  const logoDataUri = await resolveInlineLogoSvg(options.projectPath, options.productTruth);
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-story-compose-"));

  try {
    const segmentFiles: Array<{ path: string; durationSec: number }> = [];

    for (let i = 0; i < scenes.length; i++) {
      const rawSc = scenes[i] as unknown as Record<string, unknown>;
      const rawKind = typeof rawSc?.kind === "string" ? rawSc.kind : "";
      const sc: StorySceneItem =
        rawKind === "title_card" || rawKind === "card"
          ? {
              kind: "branded_card",
              headline: String(rawSc.headline || "Highlight"),
              ...(typeof rawSc.subheadline === "string" ? { subheadline: rawSc.subheadline } : {}),
              ...(typeof rawSc.eyebrow === "string"
                ? { eyebrow: rawSc.eyebrow }
                : typeof rawSc.badge === "string"
                ? { eyebrow: rawSc.badge }
                : {}),
              ...(typeof rawSc.ctaText === "string" ? { ctaText: rawSc.ctaText } : {}),
              ...(typeof rawSc.durationSec === "number" ? { durationSec: rawSc.durationSec } : {}),
            }
          : rawKind === "image_pan" || rawKind === "screenshot" || rawKind === "image"
          ? {
              kind: "still_motion",
              imageRelPath: String(rawSc.imageRelPath || rawSc.path || ""),
              ...(typeof rawSc.overlayHeadline === "string"
                ? { overlayHeadline: rawSc.overlayHeadline }
                : typeof rawSc.caption === "string"
                ? { overlayHeadline: rawSc.caption }
                : {}),
              ...(typeof rawSc.durationSec === "number" ? { durationSec: rawSc.durationSec } : {}),
            }
          : scenes[i]!;
      const segOut = path.join(tmpDir, `scene-${String(i).padStart(2, "0")}.mp4`);
      if (sc.kind === "ai_clip") {
        const srcAbs = resolveWorkspaceMediaAbsPath(options.projectPath, sc.clipRelPath);
        if (!srcAbs) continue;
        const trimArgs: string[] = [];
        if (typeof sc.trimStartSec === "number" && sc.trimStartSec > 0) {
          trimArgs.push("-ss", String(sc.trimStartSec));
        }
        let targetDur =
          typeof sc.durationSec === "number" && sc.durationSec > 0 ? sc.durationSec : 0;
        if (!targetDur && !options.ffmpegRunner) {
          targetDur = (await probeVideoDurationSec(srcAbs)) || 4.5;
        }
        if (!targetDur) targetDur = 4.5;

        let headlinePng: string | null = null;
        if (sc.overlayHeadline?.trim()) {
          const hPng = path.join(tmpDir, `headline-${i}.png`);
          const okH = await renderAdapter({
            html: buildTransparentOverlayPillHtml({
              text: sc.overlayHeadline.trim(),
              position: "top",
              width,
              height,
              truth: options.productTruth,
            }),
            outPath: hPng,
            width,
            height,
            deviceScaleFactor: 1,
            format: "png",
            transparentBackground: true,
          });
          if (okH && fsSync.existsSync(hPng)) headlinePng = hPng;
        }

        const args = headlinePng
          ? [
              ...trimArgs,
              "-i",
              srcAbs,
              "-i",
              headlinePng,
              "-filter_complex",
              `[0:v]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=30,format=yuv420p[base];[base][1:v]overlay=0:0,format=yuv420p[vout]`,
              "-map",
              "[vout]",
              "-t",
              String(targetDur),
              "-an",
              "-c:v",
              "libx264",
              "-preset",
              "fast",
              "-crf",
              "18",
              "-pix_fmt",
              "yuv420p",
              segOut,
            ]
          : [
              ...trimArgs,
              "-i",
              srcAbs,
              "-vf",
              `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=30,format=yuv420p`,
              "-t",
              String(targetDur),
              "-an",
              "-c:v",
              "libx264",
              "-preset",
              "fast",
              "-crf",
              "18",
              "-pix_fmt",
              "yuv420p",
              segOut,
            ];
        if (await runner(args, segOut)) {
          segmentFiles.push({ path: segOut, durationSec: targetDur });
        }
      } else if (sc.kind === "live_walkthrough") {
        let walkSrcAbs = sc.clipRelPath
          ? resolveWorkspaceMediaAbsPath(options.projectPath, sc.clipRelPath)
          : null;
        if (!walkSrcAbs && options.baseUrl) {
          const inlineOutRel = `company/artifacts/growth/.tmp-inline-walk-${i}-${Date.now()}.mp4`;
          const inlineRec = await recordAppDemoVideo({
            projectPath: options.projectPath,
            baseUrl: options.baseUrl,
            route: sc.route || "/",
            aspect,
            steps: sc.steps,
            outRelPath: inlineOutRel,
            productTruth: options.productTruth,
            renderAdapter,
            captureAdapter: options.captureAdapter,
            playwrightAdapter: options.playwrightAdapter,
            ffmpegRunner: runner,
          });
          if (inlineRec.asset) {
            walkSrcAbs = path.join(options.projectPath, inlineRec.asset.relPath);
          }
        }
        if (!walkSrcAbs) continue;
        const probed = !options.ffmpegRunner ? await probeVideoDurationSec(walkSrcAbs) : null;
        const dur =
          typeof sc.durationSec === "number" && sc.durationSec > 0
            ? sc.durationSec
            : probed || 6;
        const ok = await runner(
          [
            "-i",
            walkSrcAbs,
            "-vf",
            `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=#0B1120,fps=30,format=yuv420p`,
            "-t",
            String(dur),
            "-an",
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            segOut,
          ],
          segOut
        );
        if (sc.clipRelPath === undefined && walkSrcAbs.includes(".tmp-inline-walk-")) {
          await fs.unlink(walkSrcAbs).catch(() => {});
        }
        if (ok) {
          segmentFiles.push({ path: segOut, durationSec: dur });
        }
      } else if (sc.kind === "still_motion") {
        const imgAbs = resolveWorkspaceMediaAbsPath(options.projectPath, sc.imageRelPath);
        if (!imgAbs) continue;
        const dur = Math.max(2, Math.min(10, Number(sc.durationSec) || 4));
        const frames = Math.round(dur * 30);
        const superW = width * 2;
        const superH = height * 2;
        const ok = await runner(
          [
            "-loop",
            "1",
            "-t",
            String(dur),
            "-i",
            imgAbs,
            "-vf",
            `scale=${superW}:${superH}:force_original_aspect_ratio=increase,crop=${superW}:${superH},zoompan=z='min(zoom+0.0008,1.09)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=30,format=yuv420p`,
            "-t",
            String(dur),
            "-an",
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            segOut,
          ],
          segOut
        );
        if (ok) {
          segmentFiles.push({ path: segOut, durationSec: dur });
        }
      } else if (sc.kind === "branded_card") {
        const dur = Math.max(1.8, Math.min(8, Number(sc.durationSec) || 2.8));
        const frames = Math.round(dur * 30);
        const cardPng = path.join(tmpDir, `card-${i}.png`);
        const html = buildVideoBumperHtml({
          variant: sc.variant || "cta",
          eyebrow: sc.eyebrow || (sc.variant === "hook" ? options.productTruth?.product_name || "Spotlight" : "Ready to Launch"),
          headline: sc.headline,
          subheadline: sc.subheadline || options.productTruth?.tagline || undefined,
          ctaText: sc.ctaText,
          truth: options.productTruth,
          logoDataUri,
          width,
          height,
        });
        const rendered = await renderAdapter({
          html,
          outPath: cardPng,
          width,
          height,
          deviceScaleFactor: 1,
          format: "png",
        });
        if (rendered && fsSync.existsSync(cardPng)) {
          const ok = await runner(
            [
              "-loop",
              "1",
              "-t",
              String(dur),
              "-i",
              cardPng,
              "-vf",
              `scale=${width * 2}:${height * 2},zoompan=z='min(zoom+0.0004,1.04)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=30,format=yuv420p`,
              "-t",
              String(dur),
              "-an",
              "-c:v",
              "libx264",
              "-preset",
              "fast",
              "-crf",
              "18",
              "-pix_fmt",
              "yuv420p",
              segOut,
            ],
            segOut
          );
          if (ok) {
            segmentFiles.push({ path: segOut, durationSec: dur });
          }
        }
      }
    }

    if (segmentFiles.length === 0) {
      return { asset: null, keyframes: [], sceneCount: 0 };
    }

    // Step 2: Stitch video segments (with optional fade transitions) into `stitchedVideoMp4`
    const stitchedVideoMp4 = path.join(tmpDir, "stitched-video.mp4");
    let totalDurationSec = segmentFiles.reduce((acc, s) => acc + s.durationSec, 0);

    if (segmentFiles.length === 1) {
      await fs.copyFile(segmentFiles[0]!.path, stitchedVideoMp4);
    } else if (
      options.spec.transition === "fade" &&
      segmentFiles.every((s) => s.durationSec >= 1.2)
    ) {
      const fadeDur = 0.4;
      const inputs: string[] = [];
      for (const seg of segmentFiles) {
        inputs.push("-i", seg.path);
      }
      const filterChain: string[] = [];
      let offset = segmentFiles[0]!.durationSec - fadeDur;
      let prevLabel = "[0:v]";
      for (let idx = 1; idx < segmentFiles.length; idx++) {
        const outLabel = idx === segmentFiles.length - 1 ? "[vcat]" : `[vx${idx}]`;
        filterChain.push(
          `${prevLabel}[${idx}:v]xfade=transition=fade:duration=${fadeDur}:offset=${Number(
            Math.max(0.1, offset).toFixed(2)
          )}${outLabel}`
        );
        prevLabel = outLabel;
        offset += segmentFiles[idx]!.durationSec - fadeDur;
      }
      totalDurationSec = Math.max(1, offset + fadeDur);
      const fadeOk = await runner(
        [
          ...inputs,
          "-filter_complex",
          filterChain.join(";"),
          "-map",
          "[vcat]",
          "-c:v",
          "libx264",
          "-preset",
          "fast",
          "-crf",
          "18",
          "-pix_fmt",
          "yuv420p",
          stitchedVideoMp4,
        ],
        stitchedVideoMp4
      );
      if (!fadeOk) {
        const listPath = path.join(tmpDir, "concat.txt");
        await fs.writeFile(
          listPath,
          segmentFiles.map((s) => `file '${s.path.replace(/'/g, "'\\''")}'`).join("\n") + "\n",
          "utf-8"
        );
        await runner(
          ["-f", "concat", "-safe", "0", "-i", listPath, "-c:v", "copy", stitchedVideoMp4],
          stitchedVideoMp4
        );
      }
    } else {
      const listPath = path.join(tmpDir, "concat.txt");
      await fs.writeFile(
        listPath,
        segmentFiles.map((s) => `file '${s.path.replace(/'/g, "'\\''")}'`).join("\n") + "\n",
        "utf-8"
      );
      const concatOk = await runner(
        [
          "-f",
          "concat",
          "-safe",
          "0",
          "-i",
          listPath,
          "-c:v",
          "libx264",
          "-preset",
          "fast",
          "-crf",
          "18",
          "-pix_fmt",
          "yuv420p",
          stitchedVideoMp4,
        ],
        stitchedVideoMp4
      );
      if (!concatOk) {
        return { asset: null, keyframes: [], sceneCount: 0 };
      }
    }

    // Step 3: Render timed frosted-pill captions (RGBA PNGs) + mix voiceover and ducked music
    const captions = (options.spec.captions || []).filter(
      (c) => c && typeof c.text === "string" && c.text.trim() && c.endSec > c.startSec
    );
    const captionPngs: Array<{ path: string; startSec: number; endSec: number }> = [];
    for (let cIdx = 0; cIdx < captions.length; cIdx++) {
      const cap = captions[cIdx]!;
      const capPngPath = path.join(tmpDir, `cap-${cIdx}.png`);
      const okCap = await renderAdapter({
        html: buildTransparentOverlayPillHtml({
          text: cap.text.trim(),
          position: "bottom",
          width,
          height,
          truth: options.productTruth,
        }),
        outPath: capPngPath,
        width,
        height,
        deviceScaleFactor: 1,
        format: "png",
        transparentBackground: true,
      });
      if (okCap && fsSync.existsSync(capPngPath)) {
        captionPngs.push({
          path: capPngPath,
          startSec: Math.max(0, Number(cap.startSec) || 0),
          endSec: Number(cap.endSec),
        });
      }
    }

    const voAbs = options.spec.voiceoverRelPath
      ? resolveWorkspaceMediaAbsPath(options.projectPath, options.spec.voiceoverRelPath)
      : null;
    const musAbs = options.spec.musicRelPath
      ? resolveWorkspaceMediaAbsPath(options.projectPath, options.spec.musicRelPath)
      : null;

    const finalArgs: string[] = ["-i", stitchedVideoMp4];
    for (const cp of captionPngs) {
      finalArgs.push("-i", cp.path);
    }
    const voInputIdx = voAbs ? 1 + captionPngs.length : -1;
    if (voAbs) finalArgs.push("-i", voAbs);
    const musInputIdx = musAbs ? 1 + captionPngs.length + (voAbs ? 1 : 0) : -1;
    if (musAbs) finalArgs.push("-stream_loop", "-1", "-i", musAbs);

    const complexParts: string[] = [];
    let currentVideoLabel = "[0:v]";
    for (let k = 0; k < captionPngs.length; k++) {
      const cp = captionPngs[k]!;
      const nextLabel = `[vc${k}]`;
      complexParts.push(
        `${currentVideoLabel}[${k + 1}:v]overlay=0:0:enable='between(t,${cp.startSec.toFixed(
          2
        )},${cp.endSec.toFixed(2)})'${nextLabel}`
      );
      currentVideoLabel = nextLabel;
    }

    const musVol = Math.max(0.03, Math.min(0.6, Number(options.spec.musicVolume) || 0.14));
    const fadeOutStart = Math.max(0, totalDurationSec - 1.2).toFixed(2);
    let audioMapLabel: string | null = null;
    if (voInputIdx >= 0 && musInputIdx >= 0) {
      complexParts.push(
        `[${voInputIdx}:a]aresample=44100,volume=1.0[avo]`,
        `[${musInputIdx}:a]aresample=44100,atrim=0:${totalDurationSec.toFixed(
          2
        )},afade=t=out:st=${fadeOutStart}:d=1.2,volume=${musVol}[amus]`,
        `[avo][amus]amix=inputs=2:duration=longest:dropout_transition=2,${EBU_LOUDNORM_FILTER}[aout]`
      );
      audioMapLabel = "[aout]";
    } else if (voInputIdx >= 0) {
      complexParts.push(`[${voInputIdx}:a]aresample=44100,${EBU_LOUDNORM_FILTER}[aout]`);
      audioMapLabel = "[aout]";
    } else if (musInputIdx >= 0) {
      complexParts.push(
        `[${musInputIdx}:a]aresample=44100,atrim=0:${totalDurationSec.toFixed(
          2
        )},afade=t=out:st=${fadeOutStart}:d=1.2,volume=${Math.min(0.28, musVol * 1.4)},loudnorm=I=-24:TP=-2.0:LRA=11[aout]`
      );
      audioMapLabel = "[aout]";
    }

    if (complexParts.length > 0) {
      finalArgs.push("-filter_complex", complexParts.join(";"));
      finalArgs.push("-map", currentVideoLabel);
      if (audioMapLabel) {
        finalArgs.push("-map", audioMapLabel, "-c:a", "aac", "-b:a", "192k");
      }
    } else {
      finalArgs.push("-map", "0:v");
    }

    finalArgs.push(
      "-t",
      String(Number(totalDurationSec.toFixed(2))),
      "-c:v",
      "libx264",
      "-preset",
      "fast",
      "-crf",
      "18",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      outAbs
    );

    const masterOk = await runner(finalArgs, outAbs);
    if (!masterOk || !fsSync.existsSync(outAbs)) {
      return { asset: null, keyframes: [], sceneCount: 0 };
    }
    if (runner === defaultFfmpegRunner) {
      const qc = await inspectRenderedVideoQuality(outAbs);
      if (!qc.passed) {
        return { asset: null, keyframes: [], sceneCount: 0 };
      }
    }

    const bytes = new Uint8Array(await fs.readFile(outAbs));
    const baseRelDir = path.dirname(relPath).replace(/^\.$/, "company/artifacts/growth");
    const prefix = path.basename(relPath, path.extname(relPath));
    const keyframes = await extractVideoKeyframes({
      projectPath: options.projectPath,
      videoAbsPath: outAbs,
      baseRelDir,
      prefix,
      ffmpegRunner: runner,
    });

    return {
      asset: {
        relPath,
        fileName: path.basename(relPath),
        mimeType: "video/mp4",
        bytes,
      },
      keyframes,
      sceneCount: segmentFiles.length,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function handleMediaProxyRequest(params: {
  action: "tts" | "bg-image" | "music" | "ai-clip" | "models";
  text?: string;
  voice?: string;
  prompt?: string;
  progression?: string;
  aspect?: string;
  durationSec?: number;
  model?: string;
  size?: string;
  referenceImageBytes?: Uint8Array;
  referenceImageMimeType?: string;
  projectPath?: string;
  modelsService?: ModelsService | null;
  geminiApiKey?: string;
  fetchImpl?: typeof fetch;
  ffmpegRunner?: FfmpegRunner;
}): Promise<{
  status: number;
  contentType: string;
  body: Uint8Array | string;
  keyframePngBytes?: Uint8Array | null;
  modelUsed?: string;
  modeUsed?: string;
}> {
  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const resolvedGemini = await resolveGeminiMediaApiKey({
    explicitApiKey: params.geminiApiKey,
    projectPath: params.projectPath,
    modelsService: params.modelsService,
  });
  const geminiKey = resolvedGemini.apiKey;

  if (params.action === "models") {
    const caps = await inspectGeminiStudioCapabilities({
      explicitApiKey: geminiKey || undefined,
      projectPath: params.projectPath,
      modelsService: params.modelsService,
      fetchImpl: fetchFn,
    });
    return {
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(caps, null, 2),
    };
  }

  if (params.action === "ai-clip") {
    const check = validateBackgroundImagePrompt(params.prompt || "");
    if (!check.valid) {
      return {
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({
          error: "zero_slop_policy_violation",
          detail: check.reason,
        }),
      };
    }
    if (!geminiKey) {
      return {
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: "media_provider_not_configured",
          detail:
            "No Gemini API key configured for AI video clip generation. Connect Google/Gemini in Model Settings or fall back to crbn-demo live UI capture + branded HTML cards.",
        }),
      };
    }
    const clipRes = await generateGeminiStudioAiClip({
      apiKey: geminiKey,
      prompt: params.prompt || "",
      progression: params.progression,
      aspect: params.aspect === "9:16" ? "9:16" : "16:9",
      durationSec: params.durationSec,
      model: params.model,
      referenceImage: params.referenceImageBytes
        ? {
            bytes: params.referenceImageBytes,
            mimeType: params.referenceImageMimeType || "image/png",
          }
        : null,
      fetchImpl: params.fetchImpl,
      ffmpegRunner: params.ffmpegRunner,
    });
    if (!clipRes.ok) {
      return {
        status: clipRes.status,
        contentType: "application/json",
        body: JSON.stringify({ error: clipRes.error, detail: clipRes.detail }),
      };
    }
    return {
      status: 200,
      contentType: "video/mp4",
      body: clipRes.videoBytes,
      keyframePngBytes: clipRes.keyframePngBytes,
      modelUsed: clipRes.modelUsed,
      modeUsed: clipRes.mode,
    };
  }

  if (params.action === "music") {
    if (!geminiKey) {
      return {
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: "media_provider_not_configured",
          detail: "No Gemini API key configured for Lyria music generation.",
        }),
      };
    }
    const musRes = await generateGeminiStudioMusic({
      apiKey: geminiKey,
      prompt: params.prompt || params.text || "",
      model: params.model,
      fetchImpl: params.fetchImpl,
    });
    if (!musRes.ok) {
      return {
        status: musRes.status,
        contentType: "application/json",
        body: JSON.stringify({ error: musRes.error, detail: musRes.detail }),
      };
    }
    return {
      status: 200,
      contentType: "audio/mpeg",
      body: musRes.bytes,
      modelUsed: musRes.modelUsed,
    };
  }

  if (params.action === "bg-image") {
    const check = validateBackgroundImagePrompt(params.prompt || "");
    if (!check.valid) {
      return {
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({
          error: "zero_slop_policy_violation",
          detail: check.reason,
        }),
      };
    }

    if (geminiKey) {
      const inferredAspect: GeminiStudioAspect =
        params.aspect === "9:16" ||
        params.aspect === "16:9" ||
        params.aspect === "4:5" ||
        params.aspect === "1:1"
          ? params.aspect
          : params.size === "1024x1536"
          ? "9:16"
          : params.size === "1536x1024"
          ? "16:9"
          : "16:9";
      const gemImg = await generateGeminiStudioImage({
        apiKey: geminiKey,
        prompt: check.sanitizedPrompt,
        aspect: inferredAspect,
        model: params.model,
        referenceImage: params.referenceImageBytes
          ? {
              bytes: params.referenceImageBytes,
              mimeType: params.referenceImageMimeType || "image/png",
            }
          : null,
        skipSlopCheck: true,
        fetchImpl: params.fetchImpl,
      });
      if (gemImg.ok) {
        return {
          status: 200,
          contentType: gemImg.mimeType,
          body: gemImg.bytes,
          modelUsed: gemImg.modelUsed,
        };
      }
      return {
        status: gemImg.status,
        contentType: "application/json",
        body: JSON.stringify({ error: gemImg.error, detail: gemImg.detail }),
      };
    }

    const openaiKey = process.env.OPENAI_API_KEY?.trim();
    if (!openaiKey) {
      return {
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: "media_provider_not_configured",
          detail:
            "No Gemini API key configured for scene image generation. Connect Google/Gemini in Model Settings or proceed using HTML/CSS templates and live PreviewPanel captures.",
        }),
      };
    }

    const res = await fetchFn("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${openaiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-image-1",
        prompt: check.sanitizedPrompt,
        size: params.size || "1024x1024",
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      return {
        status: res.status,
        contentType: "application/json",
        body: JSON.stringify({
          error: "upstream_image_error",
          detail: await res.text().catch(() => `HTTP ${res.status}`),
        }),
      };
    }
    const json = (await res.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
    const b64 = json.data?.[0]?.b64_json;
    if (b64) {
      return {
        status: 200,
        contentType: "image/png",
        body: new Uint8Array(Buffer.from(b64, "base64")),
      };
    }
    return {
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({ error: "empty_image_response" }),
    };
  }

  if (params.action === "tts") {
    const cleanText = String(params.text || "").trim();
    if (!cleanText) {
      return {
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({ error: "missing_text", detail: "TTS text is required." }),
      };
    }

    if (geminiKey) {
      const gemTts = await generateGeminiStudioTts({
        apiKey: geminiKey,
        text: cleanText,
        voice: params.voice,
        model: params.model,
        fetchImpl: params.fetchImpl,
      });
      if (gemTts.ok) {
        return {
          status: 200,
          contentType: gemTts.mimeType === "audio/wav" ? "audio/wav" : "audio/mpeg",
          body: gemTts.bytes,
          modelUsed: gemTts.modelUsed,
        };
      }
      return {
        status: gemTts.status,
        contentType: "application/json",
        body: JSON.stringify({ error: gemTts.error, detail: gemTts.detail }),
      };
    }

    const openaiKey = process.env.OPENAI_API_KEY?.trim();
    const elevenLabsKey = process.env.ELEVENLABS_API_KEY?.trim();
    if (!openaiKey && !elevenLabsKey) {
      return {
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: "media_provider_not_configured",
          detail:
            "No Gemini API key configured for TTS voiceover. Connect Google/Gemini in Model Settings or proceed with burned captions.",
        }),
      };
    }

    if (!openaiKey && elevenLabsKey) {
      const voiceId =
        params.voice && /^[a-zA-Z0-9]{15,32}$/.test(params.voice.trim())
          ? params.voice.trim()
          : "21m00Tcm4TlvDq8ikWAM";
      const elRes = await fetchFn(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`,
        {
          method: "POST",
          headers: {
            "xi-api-key": elevenLabsKey,
            "Content-Type": "application/json",
            Accept: "audio/mpeg",
          },
          body: JSON.stringify({
            text: cleanText.slice(0, 4000),
            model_id: "eleven_multilingual_v2",
          }),
          signal: AbortSignal.timeout(30_000),
        }
      );
      if (!elRes.ok) {
        return {
          status: elRes.status,
          contentType: "application/json",
          body: JSON.stringify({
            error: "upstream_tts_error",
            detail: await elRes.text().catch(() => `HTTP ${elRes.status}`),
          }),
        };
      }
      return {
        status: 200,
        contentType: "audio/mpeg",
        body: new Uint8Array(await elRes.arrayBuffer()),
      };
    }
    const res = await fetchFn("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${openaiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-4o-mini-tts",
        voice: params.voice || "alloy",
        input: cleanText.slice(0, 4000),
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      return {
        status: res.status,
        contentType: "application/json",
        body: JSON.stringify({
          error: "upstream_tts_error",
          detail: await res.text().catch(() => `HTTP ${res.status}`),
        }),
      };
    }
    return {
      status: 200,
      contentType: "audio/mpeg",
      body: new Uint8Array(await res.arrayBuffer()),
    };
  }

  return {
    status: 400,
    contentType: "application/json",
    body: JSON.stringify({ error: "unsupported_action" }),
  };
}

export { resolvePreviewCaptureTarget };
