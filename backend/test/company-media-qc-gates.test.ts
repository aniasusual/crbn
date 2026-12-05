import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  buildBrandedCardHtml,
  composeHybridStoryVideo,
  defaultFfmpegRunner,
  EBU_LOUDNORM_FILTER,
  inspectRenderedVideoQuality,
  recordAppDemoVideo,
  resolveBundledFontFaceCss,
} from "../src/company/media-engine";

function findFfmpegOnHost(): string | null {
  for (const p of ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"]) {
    if (fsSync.existsSync(p)) return p;
  }
  return null;
}

describe("Task 6 Phase 6.1 — Media Engine Quality Gates (loudnorm, blackdetect QC, bundled fonts)", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-media-qc-"));
  });

  afterEach(async () => {
    delete process.env.CRBN_OFFLINE_FONTS;
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("embeds bundled local Geist .woff2 @font-face, document.fonts.ready script, and respects CRBN_OFFLINE_FONTS", () => {
    const css = resolveBundledFontFaceCss();
    expect(css).toContain("@font-face");
    expect(css).toContain("CRBNBundledSans");
    expect(css).toContain(".woff2");

    process.env.CRBN_OFFLINE_FONTS = "1";
    const html = buildBrandedCardHtml({
      spec: {
        template: "ui_callout",
        headline: "Zero Missed Appointments",
        subheadline: "Automated 2-way SMS reminders",
      },
      truth: {
        schema_version: 1,
        updated_at: "2026-12-01T00:00:00.000Z",
        stage: "live",
        product_name: "ChairPulse",
        tagline: "Dental SMS",
        founder_initial_prompt: null,
        brand_tokens: {
          primary_color: "#0F766E",
          background_color: "#0B1120",
          accent_color: "#14B8A6",
          font_sans: "Plus Jakarta Sans",
          font_mono: "JetBrains Mono",
          logo_mount_path: null,
        },
        verified_routes: [],
        verified_features: [],
        pricing_tiers: [],
        installed_sdks: {
          analytics: null,
          payments: null,
          error_monitoring: null,
          has_og_tags: false,
          has_sitemap: false,
          has_llms_txt: false,
          ad_pixels: [],
        },
        live_url: null,
        deployment: { url: null, source: "none", status: "none", http_status: null, checked_at: "" },
        recent_commits: [],
        screenshots: [],
      },
      width: 1200,
      height: 630,
    });

    expect(html).toContain("document.fonts.ready");
    expect(html).toContain("CRBNBundledSans");
    // Offline mode suppresses remote fonts.googleapis.com network request
    expect(html).not.toContain("fonts.googleapis.com");
  });

  test("applies -14 LUFS EBU loudnorm filter in recordAppDemoVideo and composeHybridStoryVideo", async () => {
    const voFile = path.join(tempDir, "vo.mp3");
    const musFile = path.join(tempDir, "bg.mp3");
    await fs.writeFile(voFile, "fake-vo", "utf-8");
    await fs.writeFile(musFile, "fake-music", "utf-8");

    const capturedArgs: string[][] = [];
    const mockFfmpeg = async (args: string[], outPath: string) => {
      capturedArgs.push(args);
      await fs.mkdir(path.dirname(outPath), { recursive: true });
      await fs.writeFile(outPath, "mock-mp4-bytes", "utf-8");
      return true;
    };
    const mockHtmlRender = async ({ outPath }: { outPath: string }) => {
      await fs.mkdir(path.dirname(outPath), { recursive: true });
      await fs.writeFile(outPath, "mock-png-bytes", "utf-8");
      return true;
    };

    const demoRes = await recordAppDemoVideo({
      projectPath: tempDir,
      baseUrl: "http://127.0.0.1:5173",
      voiceoverPath: voFile,
      playwrightAdapter: async ({ outVideoPath }) => {
        await fs.writeFile(outVideoPath, "mock-walkthrough-mp4", "utf-8");
        return true;
      },
      renderAdapter: mockHtmlRender,
      ffmpegRunner: mockFfmpeg,
    });
    expect(demoRes.asset).not.toBeNull();
    expect(demoRes.ffmpegArgs.join(" ")).toContain(EBU_LOUDNORM_FILTER);

    capturedArgs.length = 0;
    const storyRes = await composeHybridStoryVideo({
      projectPath: tempDir,
      spec: {
        aspect: "9:16",
        voiceoverRelPath: "vo.mp3",
        musicRelPath: "bg.mp3",
        scenes: [
          {
            kind: "branded_card",
            headline: "Fill Every Chair",
            durationSec: 2,
          },
        ],
      },
      renderAdapter: mockHtmlRender,
      ffmpegRunner: mockFfmpeg,
    });
    expect(storyRes.asset).not.toBeNull();
    const masterFilterCall = capturedArgs.find((a) => a.includes("-filter_complex"));
    expect(masterFilterCall).toBeDefined();
    expect(masterFilterCall!.join(" ")).toContain(EBU_LOUDNORM_FILTER);
  });

  test("inspectRenderedVideoQuality rejects empty/solid-black MP4s and accepts real visual frames", async () => {
    const missing = await inspectRenderedVideoQuality(path.join(tempDir, "missing.mp4"));
    expect(missing.passed).toBe(false);

    const tiny = path.join(tempDir, "tiny.mp4");
    await fs.writeFile(tiny, "123", "utf-8");
    const tinyRes = await inspectRenderedVideoQuality(tiny);
    expect(tinyRes.passed).toBe(false);

    const ffmpegBin = findFfmpegOnHost();
    if (ffmpegBin) {
      // 1. Solid black 1.5s video -> rejected by blackdetect
      const blackMp4 = path.join(tempDir, "solid-black.mp4");
      const okBlack = await defaultFfmpegRunner(
        [
          "-f",
          "lavfi",
          "-i",
          "color=c=black:s=320x240:d=1.5:r=15",
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          blackMp4,
        ],
        blackMp4
      );
      expect(okBlack).toBe(true);
      const blackQc = await inspectRenderedVideoQuality(blackMp4, { ffmpegBin });
      expect(blackQc.passed).toBe(false);
      expect(blackQc.blackRatio).toBeGreaterThanOrEqual(0.85);

      // 2. Non-black color/testsrc 1.5s video -> passes cleanly
      const tealMp4 = path.join(tempDir, "teal-card.mp4");
      const okTeal = await defaultFfmpegRunner(
        [
          "-f",
          "lavfi",
          "-i",
          "color=c=0x0F766E:s=320x240:d=1.5:r=15",
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          tealMp4,
        ],
        tealMp4
      );
      expect(okTeal).toBe(true);
      const tealQc = await inspectRenderedVideoQuality(tealMp4, { ffmpegBin });
      expect(tealQc.passed).toBe(true);
      expect(tealQc.blackRatio).toBe(0);
    }
  });
});
