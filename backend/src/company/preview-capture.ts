import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import type { ProductTruthDeployment, ProductTruthRoute } from "./product-truth";

export interface CapturedScreenshot {
  relPath: string; // e.g. "project/screenshots/desktop-home.png"
  fileName: string;
  route: string;
  viewport: "desktop" | "mobile";
  bytes: Uint8Array;
}

export interface PreviewTargetResolution {
  baseUrl: string;
  mode: "local" | "live";
}

export type PreviewCaptureAdapter = (params: {
  url: string;
  outPath: string;
  width: number;
  height: number;
  deviceScaleFactor: number;
}) => Promise<boolean>;

export interface CapturePreviewOptions {
  projectPath: string;
  baseUrl: string;
  routes?: Array<string | ProductTruthRoute>;
  captureAdapter?: PreviewCaptureAdapter;
}

const SCREENSHOTS_SUBDIR = path.join(".80degrees", "screenshots");

/**
 * Resolves whether screenshots should target the local PreviewPanel dev server or the
 * live public deployment URL.
 * - Uses local dev server when running and the working tree has uncommitted edits (or no live URL).
 * - Uses live deployment URL when `deployment.status === "live"` and local tree is clean or dev server is stopped.
 */
export function resolvePreviewCaptureTarget(params: {
  localDevUrl?: string | null;
  deployment?: ProductTruthDeployment | null;
  isWorkingTreeDirty?: boolean;
}): PreviewTargetResolution | null {
  const localUrl = params.localDevUrl?.trim().replace(/\/$/, "") || null;
  const liveUrl =
    params.deployment?.status === "live" && params.deployment.url
      ? params.deployment.url.trim().replace(/\/$/, "")
      : null;

  if (localUrl && (params.isWorkingTreeDirty || !liveUrl)) {
    return { baseUrl: localUrl, mode: "local" };
  }
  if (liveUrl) {
    return { baseUrl: liveUrl, mode: "live" };
  }
  if (localUrl) {
    return { baseUrl: localUrl, mode: "local" };
  }
  return null;
}

function routeToSlug(routePath: string): string {
  const clean = routePath.replace(/^\/+|\/+$/g, "");
  if (!clean) return "home";
  return clean
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "page";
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

let warnedNoBrowser = false;

export const defaultBrowserCaptureAdapter: PreviewCaptureAdapter = async ({
  url,
  outPath,
  width,
  height,
  deviceScaleFactor,
}) => {
  const chromeBin = findChromeBinary();
  if (!chromeBin) {
    if (!warnedNoBrowser) {
      warnedNoBrowser = true;
      console.warn(
        "[PreviewCapture] No local Chromium/Chrome binary detected; skipping automatic preview screenshots."
      );
    }
    return false;
  }

  const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-shot-prof-"));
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
        "--hide-scrollbars",
        `--window-size=${width},${height}`,
        `--force-device-scale-factor=${deviceScaleFactor}`,
        `--screenshot=${outPath}`,
        "--virtual-time-budget=2500",
        url,
      ],
      { stdout: "ignore", stderr: "ignore" }
    );
    const { promise: timeoutPromise, resolve } = Promise.withResolvers<number>();
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {}
      resolve(-1);
    }, 15_000);
    const exitCode = await Promise.race([proc.exited, timeoutPromise]).finally(() => {
      clearTimeout(timer);
    });
    if (!fsSync.existsSync(outPath)) return false;
    const st = await fs.stat(outPath);
    return exitCode === 0 ? st.size > 0 : st.size > 512;
  } catch {
    return false;
  } finally {
    await fs.rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }
};

export async function capturePreviewScreenshots(
  options: CapturePreviewOptions
): Promise<CapturedScreenshot[]> {
  const baseUrl = options.baseUrl.trim().replace(/\/$/, "");
  if (!baseUrl) return [];

  const screenshotsDir = path.join(options.projectPath, SCREENSHOTS_SUBDIR);
  await fs.mkdir(screenshotsDir, { recursive: true });

  const normalizedRoutes: string[] = ["/"];
  const seen = new Set<string>(["/"]);
  for (const r of options.routes || []) {
    const routePath = typeof r === "string" ? r : r.kind === "api" ? "" : r.path;
    if (!routePath || routePath.includes(":") || routePath.includes("*")) continue;
    const clean = routePath.startsWith("/") ? routePath : `/${routePath}`;
    if (!seen.has(clean)) {
      seen.add(clean);
      normalizedRoutes.push(clean);
    }
    if (normalizedRoutes.length >= 3) break;
  }

  const jobs: Array<{
    route: string;
    viewport: "desktop" | "mobile";
    fileName: string;
    width: number;
    height: number;
  }> = [
    {
      route: "/",
      viewport: "desktop",
      fileName: "desktop-home.png",
      width: 1440,
      height: 900,
    },
    {
      route: "/",
      viewport: "mobile",
      fileName: "mobile-home.png",
      width: 390,
      height: 844,
    },
  ];

  for (const extraRoute of normalizedRoutes.slice(1)) {
    const slug = routeToSlug(extraRoute);
    jobs.push({
      route: extraRoute,
      viewport: "desktop",
      fileName: `feature-${slug}.png`,
      width: 1440,
      height: 900,
    });
  }

  const adapter = options.captureAdapter ?? defaultBrowserCaptureAdapter;
  const captured: CapturedScreenshot[] = [];

  for (const job of jobs) {
    const targetUrl = job.route === "/" ? `${baseUrl}/` : `${baseUrl}${job.route}`;
    const outPath = path.join(screenshotsDir, job.fileName);
    const ok = await adapter({
      url: targetUrl,
      outPath,
      width: job.width,
      height: job.height,
      deviceScaleFactor: 2,
    });
    if (ok && fsSync.existsSync(outPath)) {
      try {
        const bytes = new Uint8Array(await fs.readFile(outPath));
        if (bytes.byteLength > 0) {
          captured.push({
            relPath: `project/screenshots/${job.fileName}`,
            fileName: job.fileName,
            route: job.route,
            viewport: job.viewport,
            bytes,
          });
        }
      } catch {}
    }
  }

  return captured;
}

export async function readCachedProjectScreenshots(
  projectPath: string
): Promise<Array<{ relPath: string; bytes: Uint8Array }>> {
  const screenshotsDir = path.join(projectPath, SCREENSHOTS_SUBDIR);
  if (!fsSync.existsSync(screenshotsDir)) return [];
  const results: Array<{ relPath: string; bytes: Uint8Array }> = [];
  try {
    const entries = await fs.readdir(screenshotsDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".png")) continue;
      const fullPath = path.join(screenshotsDir, entry.name);
      const bytes = new Uint8Array(await fs.readFile(fullPath));
      if (bytes.byteLength > 0) {
        results.push({
          relPath: `project/screenshots/${entry.name}`,
          bytes,
        });
      }
    }
  } catch {}
  return results;
}
