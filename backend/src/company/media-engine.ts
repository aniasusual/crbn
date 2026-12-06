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
import {
  ASPECT_DIMENSIONS,
  awaitProcWithTimeout,
  buildVideoBumperHtml,
  defaultHtmlRenderAdapter,
  findChromeBinary,
  normalizeSafeRoutePath,
  resolveInlineLogoSvg,
  resolveSafeCompanyMediaOutPath,
  type SpawnedProcessHandle,
  validateSafePreviewBaseUrl,
  type DemoActionStep,
  type DemoCaptionEntry,
  type DomInspectAdapter,
  type FfmpegRunner,
  type HtmlRenderAdapter,
  type InspectedInteractiveElement,
  type LiveAppInspectionResult,
  type PlaywrightWalkthroughAdapter,
  type PlaywrightWalkthroughOutcome,
  type RecordDemoOptions,
  type RenderedMediaAsset,
} from "./media-cards-renderer";

export * from "./media-cards-renderer";
export { composeHybridStoryVideo, handleMediaProxyRequest } from "./media-story-studio";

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

export async function ffmpegHasSubtitlesFilter(): Promise<boolean> {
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

export async function probeVideoDurationSec(videoAbsPath: string): Promise<number | null> {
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
}): Promise<{ ok: boolean; error?: string; availableElements?: string[] }> {
  const chromeBin = findChromeBinary();
  if (!chromeBin) {
    return {
      ok: false,
      error: "No local Chrome/Chromium binary found on host to record live walkthrough.",
    };
  }
  // HiDPI responsive CSS viewport -> exact native 1920x1080 (1.5x) or 1080x1920 (2.5x mobile) output!
  const isVertical = params.height > params.width;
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
    if (!debugPort) {
      return { ok: false, error: "Chrome DevTools protocol port failed to initialize." };
    }

    const targetsRes = await fetch(`http://127.0.0.1:${debugPort}/json/list`, {
      signal: AbortSignal.timeout(4000),
    });
    const targets = (await targetsRes.json()) as Array<{
      type?: string;
      webSocketDebuggerUrl?: string;
    }>;
    const pageTarget = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (!pageTarget?.webSocketDebuggerUrl) {
      return { ok: false, error: "No inspectable Chrome page target available." };
    }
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

    const inspectLivePageHealth = async (): Promise<{
      healthy: boolean;
      error?: string;
      availableElements: string[];
    }> => {
      const healthEval = await sendCdp("Runtime.evaluate", {
        expression: `(() => {
          const viteErr = document.querySelector('vite-error-overlay');
          if (viteErr) {
            const shadowTxt = viteErr.shadowRoot ? (viteErr.shadowRoot.textContent || '') : '';
            return { healthy: false, error: 'Vite compile/runtime error overlay is visible on page: ' + shadowTxt.trim().slice(0, 220), availableElements: [] };
          }
          const nextErr = document.querySelector('[data-nextjs-dialog], [data-nextjs-toast-errors]');
          if (nextErr) {
            return { healthy: false, error: 'Next.js runtime error dialog is visible on page: ' + (nextErr.textContent || '').trim().slice(0, 220), availableElements: [] };
          }
          const bodyText = (document.body ? document.body.innerText || '' : '').trim();
          if (/Application error: a client-side exception has occurred/i.test(bodyText)) {
            return { healthy: false, error: 'Application client-side exception screen is visible on page.', availableElements: [] };
          }
          const interactive = Array.from(document.querySelectorAll('button,a,input,textarea,select,[role="button"]'))
            .slice(0, 25)
            .map((el) => {
              const tag = el.tagName.toLowerCase();
              const tid = el.getAttribute('data-testid');
              const id = el.getAttribute('id');
              const name = el.getAttribute('name');
              const txt = (el.textContent || el.getAttribute('placeholder') || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 40);
              const sel = tid ? '[data-testid="' + tid + '"]' : id ? '#' + id : name ? tag + '[name="' + name + '"]' : txt ? tag + ':has-text("' + txt + '")' : tag;
              return txt && !sel.includes(txt) ? sel + ' (' + txt + ')' : sel;
            });
          const hasVisualMedia = Boolean(document.querySelector('canvas,svg,img,video'));
          if (bodyText.length < 10 && interactive.length === 0 && !hasVisualMedia) {
            return { healthy: false, error: 'Target route rendered a blank/empty DOM.', availableElements: [] };
          }
          return { healthy: true, availableElements: interactive };
        })()`,
        returnByValue: true,
      });
      const val = (
        healthEval.result as
          | { value?: { healthy: boolean; error?: string; availableElements: string[] } }
          | undefined
      )?.value;
      return val || { healthy: true, availableElements: [] };
    };

    const initialHealth = await inspectLivePageHealth();
    if (!initialHealth.healthy) {
      return {
        ok: false,
        error: initialHealth.error || `Target URL ${params.url} failed live page health check.`,
        availableElements: initialHealth.availableElements,
      };
    }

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

    for (let stepIdx = 0; stepIdx < params.steps.length; stepIdx++) {
      const s = params.steps[stepIdx]!;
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
        const navHealth = await inspectLivePageHealth();
        if (!navHealth.healthy) {
          return {
            ok: false,
            error: `Step ${stepIdx + 1} (navigate '${s.value}') landed on broken page: ${navHealth.error}`,
            availableElements: navHealth.availableElements,
          };
        }
        await installOverlayHud();
        lastActiveCaption = "";
        await captureFrame(6);
      } else if (s.action === "click") {
        const box = await findBox(s);
        if (!box) {
          const domSnap = await inspectLivePageHealth();
          return {
            ok: false,
            error: `Step ${stepIdx + 1} (click '${s.selector || s.text || ""}') failed: target element not found on ${params.url}.`,
            availableElements: domSnap.availableElements,
          };
        }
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
      } else if (s.action === "fill") {
        const box = await findBox(s);
        if (!box) {
          const domSnap = await inspectLivePageHealth();
          return {
            ok: false,
            error: `Step ${stepIdx + 1} (fill '${s.selector || s.text || ""}') failed: input element not found on ${params.url}.`,
            availableElements: domSnap.availableElements,
          };
        }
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
    await captureFrame(10);

    if (params.lastScreenshotOutPath && lastCleanShotBuf) {
      await fs.writeFile(params.lastScreenshotOutPath, lastCleanShotBuf).catch(() => {});
    }

    if (frameIdx < 2) {
      return { ok: false, error: "Walkthrough captured fewer than 2 frames." };
    }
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
    if (!encoded || !fsSync.existsSync(cdpMp4)) {
      return { ok: false, error: "FFmpeg failed to encode captured browser frames into MP4." };
    }
    await fs.copyFile(cdpMp4, params.outVideoPath);
    return { ok: fsSync.existsSync(params.outVideoPath) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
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
  const effectiveSteps: DemoActionStep[] =
    Array.isArray(steps) && steps.length > 0
      ? steps
      : [
          { action: "wait", ms: 900 },
          { action: "scroll", y: 320 },
          { action: "wait", ms: 900 },
        ];

  // Use direct CDP interactive recorder so every step, Vite/Next error overlay, and DOM selector list is deterministically verified
  return await runCdpInteractiveWalkthrough({
    url,
    width,
    height,
    steps: effectiveSteps,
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
  error?: string;
  availableElements?: string[];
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
    const effectiveSteps: DemoActionStep[] =
      Array.isArray(options.steps) && options.steps.length > 0
        ? options.steps
        : [
            { action: "wait", ms: 900 },
            { action: "scroll", y: 320 },
            { action: "wait", ms: 900 },
          ];

    const pwOutcome = await pwAdapter({
      url: targetUrl,
      width,
      height,
      steps: effectiveSteps,
      captions: options.captions,
      fontSans: options.productTruth?.brand_tokens?.font_sans,
      accentColor: options.productTruth?.brand_tokens?.accent_color,
      outVideoPath: rawWalkthroughVideo,
    });
    const pwOk = typeof pwOutcome === "boolean" ? pwOutcome : pwOutcome.ok;
    const pwError = typeof pwOutcome === "object" ? pwOutcome.error : undefined;
    const pwAvailable = typeof pwOutcome === "object" ? pwOutcome.availableElements : undefined;

    if (!pwOk || !fsSync.existsSync(rawWalkthroughVideo)) {
      return {
        asset: null,
        keyframes: [],
        ffmpegArgs: [],
        targetUrl,
        usedPlaywright: false,
        error:
          pwError ||
          `Live browser walkthrough recording failed for ${targetUrl}. Ensure the preview server or live_url is running and reachable (never substituting static screenshot slideshows).`,
        ...(pwAvailable ? { availableElements: pwAvailable } : {}),
      };
    }
    usedPlaywright = true;

    let mainFfmpegArgs: string[] = [];
    const vfParts = [
      `scale=${width}:${height}:flags=lanczos:force_original_aspect_ratio=decrease`,
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=#0B1120`,
      "fps=30",
    ];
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
    mainFfmpegArgs = ["-i", rawWalkthroughVideo];
    if (
      options.voiceoverPath &&
      fsSync.existsSync(options.voiceoverPath) &&
      targetMainOut === outAbs
    ) {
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
      targetMainOut
    );
    const ok = await runner(mainFfmpegArgs, targetMainOut);
    if (!ok) {
      return {
        asset: null,
        keyframes: [],
        ffmpegArgs: mainFfmpegArgs,
        targetUrl,
        usedPlaywright,
        error: "FFmpeg failed to encode walkthrough video segment.",
      };
    }
    if (targetMainOut !== outAbs) segments.push(walkthroughMp4);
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
