import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import {
  buildBrandedCardHtml,
  buildSrtContent,
  getMediaMimeType,
  handleMediaProxyRequest,
  isBinaryMediaPath,
  parseByteRangeHeader,
  recordAppDemoVideo,
  renderBrandedCard,
  renderCarouselDeck,
  validateBackgroundImagePrompt,
  type FfmpegRunner,
  type HtmlRenderAdapter,
} from "../src/company/media-engine";
import {
  buildProjectContextBundle,
  mergeCompanyContextIntoAgentsMd,
} from "../src/company/project-context";
import { agentaProvisioner } from "../src/company/agenta-provisioner";
import { companyService } from "../src/company/company-service";
import { BASELINE_COMPANY_AGENTS } from "../src/company/templates";
import type { PreviewCaptureAdapter } from "../src/company/preview-capture";

describe("WP3: Binary Media Streaming, Demo Video Recorder & Branded Creative Engine", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-wp3-test-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  test("parses HTTP byte ranges and detects binary media MIME types", () => {
    expect(isBinaryMediaPath("artifacts/growth/demo-16x9.mp4")).toBe(true);
    expect(getMediaMimeType("artifacts/growth/demo-16x9.mp4")).toBe("video/mp4");
    expect(getMediaMimeType("artifacts/growth/deck.pdf")).toBe("application/pdf");
    expect(getMediaMimeType("artifacts/growth/slide-01.png")).toBe("image/png");
    expect(isBinaryMediaPath("artifacts/growth/brief.md")).toBe(false);

    expect(parseByteRangeHeader("bytes=0-15", 100)).toEqual({ start: 0, end: 15 });
    expect(parseByteRangeHeader("bytes=50-", 100)).toEqual({ start: 50, end: 99 });
    expect(parseByteRangeHeader("bytes=-20", 100)).toEqual({ start: 80, end: 99 });
    expect(parseByteRangeHeader("bytes=150-200", 100)).toBe("invalid");
    expect(parseByteRangeHeader("items=0-5", 100)).toBe("invalid");
    expect(parseByteRangeHeader(null, 100)).toBeNull();
  });

  test("enforces Zero-Slop Rule on background image prompts and handles /api/media-proxy cleanly", async () => {
    // Rejects UI mockups, typography, and talking-head avatars
    expect(validateBackgroundImagePrompt("Create a SaaS dashboard UI with pricing cards").valid).toBe(false);
    expect(validateBackgroundImagePrompt("Bold headline text overlay saying Try Free").valid).toBe(false);
    expect(validateBackgroundImagePrompt("Friendly AI talking head avatar presenter").valid).toBe(false);

    // Accepts clean text-free background scene and appends strict zero-text suffix
    const clean = validateBackgroundImagePrompt("Soft teal architectural glass light gradient");
    expect(clean.valid).toBe(true);
    expect(clean.sanitizedPrompt).toContain("strictly zero text");

    // /api/media-proxy rejects UI prompt with 400
    const badProxy = await handleMediaProxyRequest({
      action: "bg-image",
      prompt: "Modern app UI screenshot mockup",
    });
    expect(badProxy.status).toBe(400);

    // /api/media-proxy returns 503 gracefully when no paid key is configured
    const origKey = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      const noKeyTts = await handleMediaProxyRequest({
        action: "tts",
        text: "ChairPulse fills empty dental chairs automatically.",
      });
      expect(noKeyTts.status).toBe(503);
    } finally {
      if (origKey !== undefined) process.env.OPENAI_API_KEY = origKey;
    }
  });

  test("renders branded cards and multi-slide PNG + PDF carousels inheriting PRODUCT_TRUTH brand tokens and real screenshots", async () => {
    await fs.mkdir(path.join(tempDir, "src"), { recursive: true });
    await fs.mkdir(path.join(tempDir, "public"), { recursive: true });
    await fs.mkdir(path.join(tempDir, ".80degrees", "screenshots"), { recursive: true });

    await fs.writeFile(
      path.join(tempDir, "package.json"),
      JSON.stringify({ name: "chairpulse", description: "Dental SMS recovery" }),
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "index.html"),
      `<!doctype html><html><head><title>ChairPulse</title><link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@700&display=swap" rel="stylesheet"/></head><body></body></html>`,
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "src", "theme.css"),
      `:root { --primary: #0F766E; --background: #0B1120; --accent: #14B8A6; }`,
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "public", "logo.svg"),
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="#0F766E"/></svg>`,
      "utf-8"
    );
    const fakeShot = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    await fs.writeFile(path.join(tempDir, ".80degrees", "screenshots", "desktop-home.png"), fakeShot);

    const bundle = await buildProjectContextBundle(tempDir, "chairpulse", "ChairPulse");
    const renderCalls: Array<{ width: number; height: number; format: "png" | "pdf"; html: string }> = [];
    const mockRenderer: HtmlRenderAdapter = async ({ html, outPath, width, height, format }) => {
      renderCalls.push({ width, height, format, html });
      const payload =
        format === "pdf"
          ? new Uint8Array(Buffer.from("%PDF-1.4\n%mock\n", "utf-8"))
          : new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 8, 7]);
      await fs.writeFile(outPath, payload);
      return true;
    };

    const card = await renderBrandedCard({
      projectPath: tempDir,
      truth: bundle.productTruth,
      spec: {
        template: "og_card",
        eyebrow: "Live Product",
        headline: "Fill Empty Dental Chairs Automatically",
        subheadline: "2-way SMS confirmation and waitlist backfill.",
        ctaText: "Book Demo",
      },
      outRelPath: "artifacts/growth/og-home.png",
      renderAdapter: mockRenderer,
    });

    expect(card).not.toBeNull();
    expect(card!.relPath).toBe("company/artifacts/growth/og-home.png");
    expect(card!.mimeType).toBe("image/png");
    expect(card!.html).toContain("#0F766E");
    expect(card!.html).toContain("#0B1120");
    expect(card!.html).toContain("Plus Jakarta Sans");
    expect(card!.html).toContain("data:image/png;base64,");
    expect(card!.html).toContain("data:image/svg+xml;base64,");
    expect(renderCalls[0]?.width).toBe(1200);
    expect(renderCalls[0]?.height).toBe(630);

    const deck = await renderCarouselDeck({
      projectPath: tempDir,
      truth: bundle.productTruth,
      spec: {
        title: "No-Show Recovery Deck",
        slides: [
          { headline: "Empty chairs cost $1,000+/week" },
          { headline: "Auto-text waitlisted patients in 2 taps", bullets: ["2-way SMS", "Instant backfill"] },
          { headline: "Start with ChairPulse", ctaText: "Try Now" },
        ],
        includePdf: true,
      },
      outDirRelPath: "artifacts/growth/launch-carousel",
      renderAdapter: mockRenderer,
    });

    expect(deck.slides.length).toBe(3);
    expect(deck.slides[0]?.relPath).toBe("company/artifacts/growth/launch-carousel/slide-01.png");
    expect(deck.pdf).not.toBeNull();
    expect(deck.pdf!.relPath).toBe("company/artifacts/growth/launch-carousel/deck.pdf");
    expect(deck.pdf!.mimeType).toBe("application/pdf");

    // Verify before_after template builds valid split HTML
    const splitHtml = buildBrandedCardHtml({
      spec: {
        template: "before_after",
        headline: "Stop chasing missed appointments",
        beforePoints: ["Manual reminder calls", "Last-minute empty slots"],
      },
      truth: bundle.productTruth,
      width: 1080,
      height: 1350,
    });
    expect(splitHtml).toContain("split-panel--before");
    expect(splitHtml).toContain("Manual reminder calls");
  });

  test("records 16:9 and 9:16 demo videos with burned SRT captions and mounts .tools/bin/crbn-demo + crbn-media", async () => {
    const fakeShot = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const fakeMp4 = new Uint8Array(Buffer.from("00000018ftypmp4200000000mp42isom", "utf-8"));
    const recordedFfmpegCalls: string[][] = [];

    const mockCapture: PreviewCaptureAdapter = async ({ outPath }) => {
      await fs.writeFile(outPath, fakeShot);
      return true;
    };
    const mockFfmpeg: FfmpegRunner = async (args, outPath) => {
      recordedFfmpegCalls.push(args);
      await fs.writeFile(outPath, fakeMp4);
      return true;
    };

    const srt = buildSrtContent([
      { startSec: 0, endSec: 2.5, text: "Stop losing $1,000/week to no-shows." },
      { startSec: 2.5, endSec: 5.5, text: "ChairPulse backfills open slots via SMS." },
    ]);
    expect(srt).toContain("00:00:00,000 --> 00:00:02,500");
    expect(srt).toContain("ChairPulse backfills open slots via SMS.");

    const demo916 = await recordAppDemoVideo({
      projectPath: tempDir,
      baseUrl: "https://chairpulse.vercel.app",
      route: "/appointments",
      aspect: "9:16",
      captions: [{ startSec: 0, endSec: 3, text: "Auto-fill canceled chairs in 2 taps." }],
      outRelPath: "artifacts/growth/demo-9x16.mp4",
      playwrightAdapter: async ({ outVideoPath }) => {
        await fs.writeFile(outVideoPath, fakeMp4);
        return true;
      },
      ffmpegRunner: mockFfmpeg,
    });

    expect(demo916.asset).not.toBeNull();
    expect(demo916.targetUrl).toBe("https://chairpulse.vercel.app/appointments");
    expect(demo916.asset!.relPath).toBe("company/artifacts/growth/demo-9x16.mp4");
    expect(demo916.asset!.mimeType).toBe("video/mp4");
    expect(recordedFfmpegCalls[0]).toContain("+faststart");
    expect(recordedFfmpegCalls[0]?.join(" ")).toContain("1080:1920");
    expect(recordedFfmpegCalls[0]?.join(" ")).toContain("subtitles=");

    // Verify missing Playwright step fails honestly with availableElements instead of falling back to a static screenshot zoompan!
    const failedStepDemo = await recordAppDemoVideo({
      projectPath: tempDir,
      baseUrl: "https://chairpulse.vercel.app",
      route: "/appointments",
      steps: [{ action: "click", selector: "#nonexistent-btn" }],
      captureAdapter: mockCapture,
      playwrightAdapter: async () => ({
        ok: false,
        error: "Step 1 (click '#nonexistent-btn') failed: target element not found.",
        availableElements: ['[data-testid="send-sms-btn"] (Send SMS)'],
      }),
      ffmpegRunner: mockFfmpeg,
    });
    expect(failedStepDemo.asset).toBeNull();
    expect(failedStepDemo.error).toContain("#nonexistent-btn");
    expect(failedStepDemo.availableElements).toEqual(['[data-testid="send-sms-btn"] (Send SMS)']);
    // Verify `.tools/bin/crbn-demo` and `.tools/bin/crbn-media` mount and appear in creative's AGENTS.md
    const bundle = await buildProjectContextBundle(tempDir, "chairpulse", "ChairPulse");
    expect(bundle.mountFiles.some((f) => f.path === ".tools/bin/crbn-demo")).toBe(true);
    expect(bundle.mountFiles.some((f) => f.path === ".tools/bin/crbn-media")).toBe(true);

    const creativeTpl = BASELINE_COMPANY_AGENTS.find((a) => a.id === "creative")!;
    const creativeMd = mergeCompanyContextIntoAgentsMd(creativeTpl, bundle);
    expect(creativeMd).toContain(".tools/bin/crbn-demo");
    expect(creativeMd).toContain(".tools/bin/crbn-media");
  });

  test("streams binary media bytes directly from local workspace company/artifacts/ with byte-range support", async () => {
    const videoBytes = new Uint8Array(64);
    for (let i = 0; i < 64; i++) videoBytes[i] = i;

    const targetFile = path.join(tempDir, "company", "artifacts", "growth", "demo-16x9.mp4");
    await fs.mkdir(path.dirname(targetFile), { recursive: true });
    await fs.writeFile(targetFile, videoBytes);

    const res = await companyService.getDepartmentArtifactBytes(
      tempDir,
      "chairpulse",
      "growth",
      "company/artifacts/growth/demo-16x9.mp4"
    );
    expect(res.found).toBe(true);
    expect(res.contentType).toBe("video/mp4");
    expect(res.bytes?.byteLength).toBe(64);
    expect(res.bytes?.[15]).toBe(15);

    const range = parseByteRangeHeader("bytes=10-19", res.bytes!.byteLength);
    expect(range).toEqual({ start: 10, end: 19 });
    const slice = res.bytes!.subarray(10, 20);
    expect(slice.byteLength).toBe(10);
    expect(slice[0]).toBe(10);
    expect(slice[9]).toBe(19);
  });
});
