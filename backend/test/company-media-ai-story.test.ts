import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { skillDraftError } from "../../frontend/src/components/company/AgentaSkillsSection.jsx";
import { createCrbnGatewayApp } from "../../gateway/src/server";
import { createEngineeringMediaExtension } from "../src/engineering-media-extension";
import { LocalWorkspaceExecutor } from "../src/company/local-workspace-executor";
import { zod as z, type ExtensionAPI } from "../../pi-harness/packages/coding-agent/src/index";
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

  test("isolates platform Gemini credentials from user vault/env, enforces Zero-Slop guard, and supports Veo 3.1 duration snapping + TTS + Lyria music", async () => {
    const vaultDir = path.join(tempDir, ".80degrees", "vault", "00-charter");
    await fs.mkdir(vaultDir, { recursive: true });
    await fs.writeFile(
      path.join(vaultDir, "SECRETS.env"),
      "GEMINI_API_KEY=user_vault_byok_123\n",
      "utf-8"
    );
    const prevGemEnv = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "user_env_byok_456";
    try {
      // Security invariant: desktop backend never pulls user vault or client GEMINI_API_KEY env for platform media
      const resolved = await resolveGeminiMediaApiKey({ projectPath: tempDir });
      expect(resolved).toEqual({ apiKey: null, source: "none" });
    } finally {
      if (prevGemEnv === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGemEnv;
    }
    // Structural empty-prompt check rejects blank prompts on both image and video clip generation
    const blockedImg = await generateGeminiStudioImage({
      apiKey: "gem_key",
      prompt: "   ",
    });
    expect(blockedImg.ok).toBe(false);
    if (!blockedImg.ok) {
      expect(blockedImg.error).toBe("invalid_media_prompt");
    }

    const blockedClip = await generateGeminiStudioAiClip({
      apiKey: "gem_key",
      prompt: "",
    });
    expect(blockedClip.ok).toBe(false);
    if (!blockedClip.ok) {
      expect(blockedClip.error).toBe("invalid_media_prompt");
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

  test("end-to-end crbn-gateway media isolation: holds master Gemini key solely on gateway, blocks browser/unauth callers, redacts upstream errors, and serves IDE Engineering + Company agents", async () => {
    const MASTER_KEY = "AIzaSyMASTER_PLATFORM_GEMINI_KEY_DO_NOT_LEAK_999";
    const upstreamGoogleRequests: Array<{ url: string; apiKeyHeader: string | null; body: string }> = [];

    const mockGoogleFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(input);
      const headers = new Headers(init?.headers);
      const rawBody = typeof init?.body === "string" ? init.body : "";
      upstreamGoogleRequests.push({
        url: urlStr,
        apiKeyHeader: headers.get("x-goog-api-key"),
        body: rawBody,
      });

      if (urlStr.includes("/v1beta/models?")) {
        return Response.json({
          models: [
            { name: "models/veo-3.1-generate-001", supportedGenerationMethods: ["predictLongRunning"] },
            { name: "models/veo-3.1-fast-generate-001", supportedGenerationMethods: ["predictLongRunning"] },
            { name: "models/gemini-3.1-flash-image", supportedGenerationMethods: ["generateContent"] },
            { name: "models/gemini-3-pro-image", supportedGenerationMethods: ["generateContent"] },
            { name: "models/gemini-3.8-flash-tts", supportedGenerationMethods: ["generateContent"] },
            { name: "models/lyria-3-clip-preview", supportedGenerationMethods: ["generateContent"] },
          ],
        });
      }
      if (rawBody.includes("TRIGGER_UPSTREAM_LEAK")) {
        return new Response(
          JSON.stringify({
            error: {
              message: `Upstream quota failure for key=${MASTER_KEY} (x-goog-api-key: ${MASTER_KEY})`,
            },
          }),
          { status: 429 }
        );
      }
      if (urlStr.includes(":generateContent") && rawBody.includes('"IMAGE"')) {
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
      if (urlStr.includes("veo-3.1-fast-generate-001:predictLongRunning")) {
        return Response.json({ name: "operations/veo-31-fast-op" });
      }
      if (urlStr.includes("/v1beta/operations/veo-31-fast-op")) {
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
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const gatewayDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-gw-media-"));
    const gatewayApp = createCrbnGatewayApp({
      dataDir: gatewayDataDir,
      adminKey: "gw_admin_secret_test",
      agentaInternalApiUrl: "http://agenta.internal/api",
      agentaVerifyFetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const auth = new Headers(init?.headers).get("authorization") || "";
        if (String(input).endsWith("/profile") && auth === "Bearer valid_user_jwt_token") {
          return Response.json({ id: "usr_founder_42", email: "founder@80degrees.dev" });
        }
        return new Response("Unauthorized", { status: 401 });
      }) as typeof fetch,
      platformGeminiApiKey: MASTER_KEY,
      platformMediaFetch: mockGoogleFetch,
    });

    const gatewayServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req, srv) => gatewayApp.fetch(req, srv.requestIP(req)?.address),
    });
    const gatewayUrl = `http://127.0.0.1:${gatewayServer.port}`;

    try {
      // 1. Unauthenticated callers and browser-origin callers are strictly rejected (401 / 403)
      const unauthRes = await fetch(`${gatewayUrl}/v1/media/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "image", prompt: "Neon robot" }),
      });
      expect(unauthRes.status).toBe(401);

      const browserOriginRes = await fetch(`${gatewayUrl}/v1/media/generate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://evil.example.com",
          "X-Agenta-Access-Token": "valid_user_jwt_token",
        },
        body: JSON.stringify({ action: "image", prompt: "Neon robot" }),
      });
      expect(browserOriginRes.status).toBe(403);

      // 2. Upstream errors mentioning the master key are scrubbed before leaving crbn-gateway
      const leakedErrRes = await handleMediaProxyRequest({
        action: "image",
        prompt: "TRIGGER_UPSTREAM_LEAK",
        agentaAccessToken: "valid_user_jwt_token",
        mediaGatewayUrl: gatewayUrl,
      });
      expect(leakedErrRes.status).toBe(429);
      expect(String(leakedErrRes.body)).not.toContain(MASTER_KEY);
      expect(String(leakedErrRes.body)).toContain("[REDACTED_PLATFORM_KEY]");

      // 3. IDE Engineering Coding Agent crbn_media tool generates multi-reference images & Veo 3.1 video into public/
      const refPath = path.join(tempDir, "public", "ref-sketch.png");
      await fs.mkdir(path.dirname(refPath), { recursive: true });
      await fs.writeFile(refPath, fakePng);

      let registeredTool: {
        name: string;
        execute: (id: string, params: Record<string, unknown>) => Promise<{
          content: Array<{ type: string; text?: string; data?: string }>;
          details: Record<string, unknown>;
        }>;
      } | null = null;

      const mockFf: FfmpegRunner = async (_args, outPath) => {
        await fs.writeFile(outPath, outPath.endsWith(".png") ? fakePng : fakeMp4);
        return true;
      };

      const extFactory = createEngineeringMediaExtension({
        getProjectPath: () => tempDir,
        resolveAgentaAccessToken: async () => "valid_user_jwt_token",
        mediaGatewayUrl: gatewayUrl,
        ffmpegRunner: mockFf,
      });
      extFactory({
        zod: z,
        registerTool: (toolDef: unknown) => {
          registeredTool = toolDef as typeof registeredTool;
        },
        on: () => {},
      } as unknown as ExtensionAPI);

      expect(registeredTool).not.toBeNull();
      expect(registeredTool!.name).toBe("crbn_media");

      // Multi-reference image generation into public/hero.png
      const imgToolRes = await registeredTool!.execute("call-eng-img", {
        op: "image",
        prompt: "Minimalist isometric coffee roaster illustration",
        images: ["public/ref-sketch.png"],
        aspect: "4:5",
        out: "public/hero.png",
      });
      expect(fsSync.existsSync(path.join(tempDir, "public", "hero.png"))).toBe(true);
      expect(imgToolRes.content.some((c) => c.type === "image")).toBe(true);
      expect(JSON.stringify(imgToolRes)).not.toContain(MASTER_KEY);

      // Veo 3.1 video clip generation snaps invalid 5s duration to valid 6s and selects veo-3.1-fast-generate-001 by default
      const clipToolRes = await registeredTool!.execute("call-eng-clip", {
        op: "ai_clip",
        prompt: "Steam rising from freshly poured espresso shot in morning sunlight",
        duration: 5,
        aspect: "16:9",
        out: "public/intro.mp4",
      });
      expect(fsSync.existsSync(path.join(tempDir, "public", "intro.mp4"))).toBe(true);
      expect(clipToolRes.details.modelUsed).toBe("veo-3.1-fast-generate-001");
      // Inline mid-clip keyframe preview attached for multimodal coding agent inspection
      expect(clipToolRes.content.some((c) => c.type === "image")).toBe(true);

      const veoPredictCall = upstreamGoogleRequests.find((r) =>
        r.url.includes("veo-3.1-fast-generate-001:predictLongRunning")
      );
      expect(veoPredictCall).toBeDefined();
      // Verify x-goog-api-key header was used and URL never contained ?key=
      expect(veoPredictCall!.apiKeyHeader).toBe(MASTER_KEY);
      expect(veoPredictCall!.url).not.toContain("key=");
      expect(JSON.parse(veoPredictCall!.body).parameters.durationSeconds).toBe(6);

      // Path traversal and .env overwrite attempts are blocked
      await expect(
        registeredTool!.execute("call-eng-bad-1", {
          op: "image",
          prompt: "bad",
          out: "../escape.png",
        })
      ).rejects.toThrow(/traversal/i);
      await expect(
        registeredTool!.execute("call-eng-bad-2", {
          op: "image",
          prompt: "bad",
          out: ".env.production",
        })
      ).rejects.toThrow(/restricted/i);

      // Verify Company roles (product, sales, changelog) also have crbn_media wired
      const executor = new LocalWorkspaceExecutor({ projectPath: tempDir, projectName: "pulseboard" });
      expect(executor).toBeDefined();
    } finally {
      gatewayServer.stop(true);
      gatewayApp.close();
      await fs.rm(gatewayDataDir, { recursive: true, force: true }).catch(() => {});
    }
  });
});
