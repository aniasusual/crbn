import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { skillDraftError } from "../../frontend/src/components/company/AgentaSkillsSection.jsx";
import { companyService } from "../src/company/company-service";
import { STORY_VIDEO_DIRECTOR_SKILL, mergeDefaultAgentSkills } from "../src/company/company-skills";
import {
  estimateGeminiStudioCostUsd,
  generateGeminiStudioAiClip,
  generateGeminiStudioImage,
  generateGeminiStudioMusic,
  generateGeminiStudioTts,
  inspectGeminiStudioCapabilities,
  resolveGeminiMediaApiKey,
} from "../src/company/gemini-media-studio";
import {
  composeHybridStoryVideo,
  handleMediaProxyRequest,
  type FfmpegRunner,
  type HtmlRenderAdapter,
} from "../src/company/media-engine";
import { BASELINE_COMPANY_AGENTS } from "../src/company/templates";

describe("Gemini Creative Studio, Hybrid Story Video Compositor & Story Video Director Skill", () => {
  let tempDir: string;
  const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00]);
  const fakeMp4 = new Uint8Array(Buffer.from("00000018ftypmp4200000000mp42isom", "utf-8"));

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-ai-story-test-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("attaches validated multi-file defaultSkills to creative and GTM baseline agents", async () => {
    expect(skillDraftError(STORY_VIDEO_DIRECTOR_SKILL)).toBeUndefined();

    const creative = BASELINE_COMPANY_AGENTS.find((a) => a.id === "creative")!;
    expect(creative.defaultSkills?.map((s) => s.name)).toEqual([
      "product-marketing",
      "ad-creative",
      "video",
      "image",
      "influencer-marketing",
      "story-video-director",
    ]);

    for (const gtmId of ["product", "growth", "copywriter", "creative", "sales"]) {
      const agent = BASELINE_COMPANY_AGENTS.find((a) => a.id === gtmId)!;
      expect((agent.defaultSkills?.length ?? 0) >= 2).toBe(true);
      for (const skill of agent.defaultSkills ?? []) {
        expect(skillDraftError(skill)).toBeUndefined();
      }
    }

    const merged = mergeDefaultAgentSkills(
      [{ name: "custom-brand-voice", description: "Custom", body: "# Voice" }],
      creative.defaultSkills
    );
    expect(merged.length).toBe(7);

    // Spec resolution includes multi-file defaultSkills for existing companies
    await companyService.initializeCompany(tempDir, "pulseboard", { name: "PulseBoard" });
    const spec = await companyService.getAgentSpec(tempDir, "pulseboard", "creative");
    expect(Array.isArray(spec.skills)).toBe(true);
    const adCreative = (
      spec.skills as Array<{ name?: string; files?: Array<{ path: string }> }>
    ).find((s) => s.name === "ad-creative");
    expect(adCreative).toBeDefined();
    expect(adCreative?.files?.some((f) => f.path === "references/static-ad-templates.md")).toBe(true);
  });

  test("resolves Gemini credentials, enforces Zero-Slop guard, and supports Veo polling + multi-beat motion + TTS + Lyria music", async () => {
    const vaultDir = path.join(tempDir, ".80degrees", "vault", "00-charter");
    await fs.mkdir(vaultDir, { recursive: true });
    await fs.writeFile(
      path.join(vaultDir, "SECRETS.env"),
      "GEMINI_API_KEY=gem_vault_secret_123\n",
      "utf-8"
    );
    const resolved = await resolveGeminiMediaApiKey({ projectPath: tempDir });
    expect(resolved).toEqual({ apiKey: "gem_vault_secret_123", source: "vault" });

    // Zero-Slop blocks UI/dashboard prompts on both image and video clip generation
    const blockedImg = await generateGeminiStudioImage({
      apiKey: "gem_key",
      prompt: "SaaS analytics dashboard UI with pricing cards",
    });
    expect(blockedImg.ok).toBe(false);
    if (!blockedImg.ok) {
      expect(blockedImg.error).toBe("zero_slop_policy_violation");
    }

    const blockedClip = await generateGeminiStudioAiClip({
      apiKey: "gem_key",
      prompt: "Browser window screenshot of PulseBoard status page UI",
    });
    expect(blockedClip.ok).toBe(false);
    if (!blockedClip.ok) {
      expect(blockedClip.error).toBe("zero_slop_policy_violation");
    }

    // Cost estimator scales Veo by duration and prices Flash keyframes / TTS / Lyria accurately
    expect(estimateGeminiStudioCostUsd({ action: "models" })).toBe(0);
    expect(estimateGeminiStudioCostUsd({ action: "tts" })).toBe(0.015);
    expect(estimateGeminiStudioCostUsd({ action: "music" })).toBe(0.04);
    expect(
      estimateGeminiStudioCostUsd({ action: "ai-clip", model: "veo-3.0-generate-001", durationSec: 5 })
    ).toBe(1.75);
    expect(
      estimateGeminiStudioCostUsd({ action: "ai-clip", model: "veo-3.0-generate-001", durationSec: 4 })
    ).toBe(1.4);

    // Mock Gemini endpoints: first verify NO Veo model -> honest 503 (never a static-image zoompan fallback!), then verify real Veo polling + TTS + Lyria music
    const seenUrls: string[] = [];
    const mockFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const u = String(input);
      seenUrls.push(u);
      if (u.includes("/v1beta/models?")) {
        return Response.json({
          models: [
            { name: "models/gemini-3.1-flash-image", supportedGenerationMethods: ["generateContent"] },
            { name: "models/gemini-3.8-flash-tts", supportedGenerationMethods: ["generateContent"] },
            { name: "models/lyria-3-clip-preview", supportedGenerationMethods: ["generateContent"] },
          ],
        });
      }
      if (u.includes("gemini-3.1-flash-image:generateContent")) {
        return Response.json({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: "image/png",
                      data: Buffer.from(fakePng).toString("base64"),
                    },
                  },
                ],
              },
            },
          ],
        });
      }
      if (u.includes("tts:generateContent")) {
        return Response.json({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: "audio/mpeg",
                      data: Buffer.from(fakeMp3).toString("base64"),
                    },
                  },
                ],
              },
            },
          ],
        });
      }
      if (u.includes("lyria-3-clip-preview:generateContent")) {
        return Response.json({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: "audio/mpeg",
                      data: Buffer.from(fakeMp3).toString("base64"),
                    },
                  },
                ],
              },
            },
          ],
        });
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const capsNoVeo = await inspectGeminiStudioCapabilities({
      explicitApiKey: "gem_test_1",
      fetchImpl: mockFetch,
    });
    expect(capsNoVeo.configured).toBe(true);
    expect(capsNoVeo.video.available).toBe(false);
    expect(capsNoVeo.video.mode).toBe("unavailable");
    expect(capsNoVeo.tts.defaultModel).toBe("gemini-3.8-flash-tts");
    expect(capsNoVeo.music.defaultModel).toBe("lyria-3-clip-preview");

    const ffmpegCalls: string[][] = [];
    const mockFf: FfmpegRunner = async (args, outPath) => {
      ffmpegCalls.push(args);
      await fs.writeFile(outPath, outPath.endsWith(".png") ? fakePng : fakeMp4);
      return true;
    };

    // Without Veo access on the key, `ai-clip` must fail honestly with 503 instead of generating a static-image zoompan slideshow!
    const refusedClip = await handleMediaProxyRequest({
      action: "ai-clip",
      prompt: "Tired SRE engineer at desk at 3 AM under red monitor light",
      aspect: "9:16",
      durationSec: 4.5,
      geminiApiKey: "gem_test_1",
      fetchImpl: mockFetch,
      ffmpegRunner: mockFf,
    });
    expect(refusedClip.status).toBe(503);
    expect(String(refusedClip.body)).toContain("veo_model_unavailable");
    expect(ffmpegCalls.length).toBe(0);

    // With Veo enabled on the key, `ai-clip` polls `:predictLongRunning` and normalizes real Veo video
    const veoFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes("/v1beta/models?")) {
        return Response.json({
          models: [
            { name: "models/veo-3.0-generate-001", supportedGenerationMethods: ["predictLongRunning"] },
          ],
        });
      }
      if (u.includes("veo-3.0-generate-001:predictLongRunning")) {
        return Response.json({ name: "operations/veo-op-123" });
      }
      if (u.includes("/v1beta/operations/veo-op-123")) {
        return Response.json({
          done: true,
          response: {
            generateVideoResponse: {
              generatedSamples: [
                {
                  video: {
                    bytesBase64Encoded: Buffer.from(fakeMp4).toString("base64"),
                  },
                },
              ],
            },
          },
        });
      }
      return mockFetch(input);
    }) as typeof fetch;

    const proxyClip = await handleMediaProxyRequest({
      action: "ai-clip",
      prompt: "Tired SRE engineer at desk at 3 AM under red monitor light",
      aspect: "9:16",
      durationSec: 4.5,
      geminiApiKey: "gem_test_1",
      fetchImpl: veoFetch,
      ffmpegRunner: mockFf,
    });
    expect(proxyClip.status).toBe(200);
    expect(proxyClip.contentType).toBe("video/mp4");
    expect(proxyClip.modeUsed).toBe("veo_native");
    expect(ffmpegCalls[0]?.join(" ")).toContain("1080:1920");
    const proxyTts = await handleMediaProxyRequest({
      action: "tts",
      text: "Incident updates in ten seconds.",
      voice: "Kore",
      geminiApiKey: "gem_test_1",
      fetchImpl: mockFetch,
    });
    expect(proxyTts.status).toBe(200);
    expect(proxyTts.contentType).toBe("audio/mpeg");

    const proxyMus = await handleMediaProxyRequest({
      action: "music",
      prompt: "Warm ambient synth pulse, 95 bpm",
      geminiApiKey: "gem_test_1",
      fetchImpl: mockFetch,
    });
    expect(proxyMus.status).toBe(200);
    expect(proxyMus.contentType).toBe("audio/mpeg");
  });

  test("composes multi-scene hybrid story video (ai_clip + live_walkthrough + branded_card) with captions, voiceover, and ducked music", async () => {
    const clipsDir = path.join(tempDir, "company", "artifacts", "growth", "clips");
    await fs.mkdir(clipsDir, { recursive: true });
    await fs.writeFile(path.join(clipsDir, "hook.mp4"), fakeMp4);
    await fs.writeFile(path.join(clipsDir, "ui.mp4"), fakeMp4);
    await fs.writeFile(path.join(clipsDir, "vo.mp3"), fakeMp3);
    await fs.writeFile(path.join(clipsDir, "music.mp3"), fakeMp3);

    const renderedOverlays: Array<{ transparent?: boolean }> = [];
    const mockRender: HtmlRenderAdapter = async ({ outPath, transparentBackground }) => {
      renderedOverlays.push({ transparent: transparentBackground });
      await fs.writeFile(outPath, fakePng);
      return true;
    };
    const recordedFfmpegArgs: string[][] = [];
    const mockFfmpeg: FfmpegRunner = async (args, outPath) => {
      recordedFfmpegArgs.push(args);
      await fs.writeFile(outPath, outPath.endsWith(".png") ? fakePng : fakeMp4);
      return true;
    };

    const composed = await composeHybridStoryVideo({
      projectPath: tempDir,
      outRelPath: "company/artifacts/growth/launch-story-9x16.mp4",
      renderAdapter: mockRender,
      ffmpegRunner: mockFfmpeg,
      spec: {
        aspect: "9:16",
        transition: "fade",
        voiceoverRelPath: "company/artifacts/growth/clips/vo.mp3",
        musicRelPath: "company/artifacts/growth/clips/music.mp3",
        captions: [
          { startSec: 0.2, endSec: 4.0, text: "3 AM outages should not wake Slack first." },
          { startSec: 4.2, endSec: 10.5, text: "Broadcast verified status updates in one tap." },
        ],
        scenes: [
          {
            kind: "ai_clip",
            clipRelPath: "company/artifacts/growth/clips/hook.mp4",
            durationSec: 4.2,
            overlayHeadline: "3 AM Outage Chaos?",
          },
          {
            kind: "live_walkthrough",
            clipRelPath: "company/artifacts/growth/clips/ui.mp4",
            durationSec: 6.5,
          },
          {
            kind: "branded_card",
            variant: "cta",
            headline: "Ship Incident Updates in 10s",
            ctaText: "Start Monitoring",
            durationSec: 2.8,
          },
        ],
      },
    });

    expect(composed.asset).not.toBeNull();
    expect(composed.sceneCount).toBe(3);
    expect(composed.asset?.relPath).toBe("company/artifacts/growth/launch-story-9x16.mp4");
    expect(composed.keyframes.length).toBe(3);
    expect(renderedOverlays.some((o) => o.transparent === true)).toBe(true);

    const masterEncode = recordedFfmpegArgs.find((a) =>
      a.some((tok) => tok.includes("amix=inputs=2"))
    );
    expect(masterEncode).toBeDefined();
    expect(masterEncode?.join(" ")).toContain("overlay=0:0:enable='between(t,0.20,4.00)'");
    expect(fsSync.existsSync(path.join(tempDir, "company/artifacts/growth/launch-story-9x16.mp4"))).toBe(
      true
    );
  });
});
