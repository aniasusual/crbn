import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type {
  ExtensionAPI,
  ExtensionFactory,
} from "../../pi-harness/packages/coding-agent/src/index";
import { companyService } from "./company/company-service";
import {
  estimateGeminiStudioCostUsd,
  type GeminiMediaAction,
  type GeminiReferenceImageInput,
} from "./company/gemini-media-studio";
import {
  evaluatePolicyGate,
  getDailySpendSummary,
  loadProjectPolicyConfig,
} from "./company/governance-service";
import {
  getMediaMimeType,
  renderBrandedCard,
  type BrandedCardSpec,
  type FfmpegRunner,
  type HtmlRenderAdapter,
} from "./company/media-cards-renderer";
import { handleMediaProxyRequest } from "./company/media-story-studio";
import { extractProductTruth } from "./company/product-truth";

export interface EngineeringMediaExtensionOptions {
  getProjectPath: () => string;
  resolveAgentaAccessToken?: () => Promise<string | null>;
  mediaGatewayUrl?: string | null;
  fetchImpl?: typeof fetch;
  ffmpegRunner?: FfmpegRunner;
  renderAdapter?: HtmlRenderAdapter;
}

const MAX_INLINE_PREVIEW_BYTES = 2.5 * 1024 * 1024;

const FORBIDDEN_TOP_SEGMENTS = new Set([
  ".git",
  "node_modules",
]);

function isProtectedSecretPath(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  const base = path.posix.basename(lower);
  if (lower.startsWith(".80degrees/vault/")) return true;
  if (base === ".env" || base.startsWith(".env.")) return true;
  if (base.includes(".secrets.")) return true;
  return false;
}

export function resolveSafeEngineeringMediaPath(
  projectPath: string,
  rawRelPath: string | undefined,
  fallbackRel: string
): { relPath: string; absPath: string } {
  const candidate = (rawRelPath && rawRelPath.trim() ? rawRelPath.trim() : fallbackRel)
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "");
  if (!candidate || candidate.includes("\0")) {
    throw new Error("Invalid media file path.");
  }
  const segments = candidate.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === "..")) {
    throw new Error(`Refused path traversal in media path: "${rawRelPath || fallbackRel}"`);
  }
  if (FORBIDDEN_TOP_SEGMENTS.has(segments[0]!.toLowerCase()) || isProtectedSecretPath(candidate)) {
    throw new Error(`Refused restricted path for media asset: "${candidate}"`);
  }
  const safeRoot = path.resolve(projectPath);
  const absPath = path.resolve(safeRoot, candidate);
  if (!absPath.startsWith(safeRoot + path.sep)) {
    throw new Error(`Media path escapes workspace root: "${candidate}"`);
  }
  return { relPath: candidate, absPath };
}

async function loadReferenceImageFromWorkspace(
  projectPath: string,
  relInput: string
): Promise<GeminiReferenceImageInput> {
  const { relPath, absPath } = resolveSafeEngineeringMediaPath(projectPath, relInput, relInput);
  if (!fsSync.existsSync(absPath)) {
    throw new Error(`Reference image not found in workspace: "${relPath}"`);
  }
  const stat = await fs.stat(absPath);
  if (!stat.isFile()) {
    throw new Error(`Reference image path is not a file: "${relPath}"`);
  }
  return {
    bytes: new Uint8Array(await fs.readFile(absPath)),
    mimeType: getMediaMimeType(absPath) || "image/png",
  };
}

export function createEngineeringMediaExtension(
  options: EngineeringMediaExtensionOptions
): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    const z = pi.zod;

    pi.registerTool({
      name: "crbn_media",
      label: "Generate Media Asset",
      description:
        "Generate or edit in-app images, background scenes, Veo 3.1 .mp4 video clips (4/6/8s), Gemini TTS voiceovers/audio, Lyria instrumental music, or branded OG/social cards directly into the project workspace (e.g. public/...) using the Platform Gemini Media Engine. Never exposes API keys.",
      parameters: z.object({
        op: z
          .enum(["models", "image", "bg_image", "ai_clip", "tts", "music", "card"])
          .describe(
            "Media operation: 'image' (general AI image/icon/illustration generation or multi-reference editing), 'bg_image' (text-free background photo/art), 'ai_clip' (Veo 3.1 4/6/8s .mp4 video), 'tts' (voiceover audio), 'music' (Lyria instrumental track), 'card' (deterministic HTML/CSS OG or social card), or 'models' (inspect available platform media models)"
          ),
        prompt: z
          .string()
          .optional()
          .describe("Visual or musical prompt (required for image, bg_image, ai_clip, music)"),
        text: z
          .string()
          .optional()
          .describe("Spoken script text (required for tts)"),
        out: z
          .string()
          .optional()
          .describe(
            "Workspace-relative output file path (e.g. 'public/hero.png', 'public/intro.mp4', 'public/audio/welcome.mp3', 'public/og-image.png')"
          ),
        aspect: z
          .enum(["16:9", "9:16", "1:1", "4:5", "3:2", "2:3", "4:3", "3:4"])
          .optional()
          .describe("Target aspect ratio (ai_clip supports '16:9' or '9:16'; image supports all)"),
        duration: z
          .number()
          .optional()
          .describe("Veo 3.1 video clip duration in seconds (4, 6, or 8)"),
        quality: z
          .enum(["auto", "fast", "flash", "pro"])
          .optional()
          .describe("Model tier ('fast'/'flash' default for speed, 'pro' for hero assets)"),
        image: z
          .string()
          .optional()
          .describe("Workspace-relative primary reference image path (for image editing or image-to-video ai_clip)"),
        images: z
          .array(z.string())
          .optional()
          .describe("Up to 14 workspace-relative reference image paths for multi-reference image generation/editing"),
        last_frame_image: z
          .string()
          .optional()
          .describe("Optional workspace-relative ending frame image path for Veo 3.1 video interpolation"),
        progression: z
          .string()
          .optional()
          .describe("Optional camera or motion progression description for ai_clip"),
        voice: z
          .enum(["Kore", "Puck", "Charon", "Fenrir", "Aoede"])
          .optional()
          .describe("Gemini TTS voice name"),
        model: z
          .string()
          .optional()
          .describe("Optional specific Gemini/Veo/Lyria model ID"),
        spec: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("Structured BrandedCardSpec when op is 'card' (template, headline, subheadline, eyebrow, ctaText)"),
      }),
      execute: async (_toolCallId, rawParams) => {
        const projectPath = options.getProjectPath();
        const projectName = path.basename(projectPath);
        const op = rawParams.op;

        if (op === "card") {
          const fallbackOut = "public/og-image.png";
          const { relPath } = resolveSafeEngineeringMediaPath(projectPath, rawParams.out, fallbackOut);
          const truth = await extractProductTruth(projectPath, projectName).catch(() => undefined);
          const rawSpec = (rawParams.spec || {}) as Record<string, unknown>;
          const cardSpec: BrandedCardSpec = {
            template:
              rawSpec.template === "ui_callout" ||
              rawSpec.template === "before_after" ||
              rawSpec.template === "thumbnail"
                ? rawSpec.template
                : "og_card",
            headline:
              (typeof rawSpec.headline === "string" && rawSpec.headline.trim()) ||
              rawParams.prompt?.trim() ||
              truth?.product_name ||
              projectName,
            ...(typeof rawSpec.subheadline === "string" ? { subheadline: rawSpec.subheadline } : {}),
            ...(typeof rawSpec.eyebrow === "string" ? { eyebrow: rawSpec.eyebrow } : {}),
            ...(typeof rawSpec.ctaText === "string" ? { ctaText: rawSpec.ctaText } : {}),
            ...(typeof rawSpec.screenshotRelPath === "string"
              ? { screenshotRelPath: rawSpec.screenshotRelPath }
              : {}),
            ...(rawParams.aspect === "16:9" ||
            rawParams.aspect === "9:16" ||
            rawParams.aspect === "4:5" ||
            rawParams.aspect === "1:1"
              ? { aspect: rawParams.aspect }
              : {}),
          };
          const asset = await renderBrandedCard({
            projectPath,
            spec: cardSpec,
            truth,
            outRelPath: relPath,
            allowWorkspaceRoot: true,
            renderAdapter: options.renderAdapter,
          });
          if (!asset) {
            throw new Error(
              "Could not render branded HTML card (ensure headless Chrome/Chromium is available on the host)."
            );
          }
          const content: Array<
            | { type: "text"; text: string }
            | { type: "image"; data: string; mimeType: string }
          > = [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: true,
                  op: "card",
                  path: asset.relPath,
                  mimeType: asset.mimeType,
                  size: asset.bytes.byteLength,
                },
                null,
                2
              ),
            },
          ];
          if (asset.bytes.byteLength > 0 && asset.bytes.byteLength <= MAX_INLINE_PREVIEW_BYTES) {
            content.push({
              type: "image",
              data: Buffer.from(asset.bytes).toString("base64"),
              mimeType: asset.mimeType,
            });
          }
          return {
            content,
            details: { op: "card", path: asset.relPath, size: asset.bytes.byteLength },
          };
        }

        const actionMap: Record<Exclude<typeof op, "card">, GeminiMediaAction> = {
          models: "models",
          image: "image",
          bg_image: "bg-image",
          ai_clip: "ai-clip",
          tts: "tts",
          music: "music",
        };
        const action = actionMap[op];
        const agentaAccessToken = options.resolveAgentaAccessToken
          ? await options.resolveAgentaAccessToken().catch(() => null)
          : null;

        if (action === "models") {
          const modelsRes = await handleMediaProxyRequest({
            action: "models",
            projectPath,
            projectName,
            agentId: "engineering",
            agentaAccessToken,
            mediaGatewayUrl: options.mediaGatewayUrl,
            fetchImpl: options.fetchImpl,
          });
          const textBody =
            typeof modelsRes.body === "string"
              ? modelsRes.body
              : Buffer.from(modelsRes.body).toString("utf-8");
          return {
            content: [{ type: "text", text: textBody }],
            details: { op: "models", status: modelsRes.status },
          };
        }

        const defaultOutByAction: Record<Exclude<GeminiMediaAction, "models">, string> = {
          image: "public/media/generated-image.png",
          "bg-image": "public/media/generated-bg.png",
          "ai-clip": "public/media/generated-clip.mp4",
          tts: "public/media/voiceover.mp3",
          music: "public/media/music.mp3",
        };
        const { relPath: outRelPath, absPath: outAbsPath } = resolveSafeEngineeringMediaPath(
          projectPath,
          rawParams.out,
          defaultOutByAction[action]
        );

        const estimatedCost = estimateGeminiStudioCostUsd({
          action,
          model: rawParams.model,
          quality: rawParams.quality,
          durationSec: rawParams.duration,
        });

        try {
          const [policy, dailySpend] = await Promise.all([
            loadProjectPolicyConfig(projectPath),
            getDailySpendSummary(projectPath),
          ]);
          const gate = evaluatePolicyGate({
            action: "media_proxy",
            policy,
            dailySpend,
            estimatedCostUsd: estimatedCost,
          });
          if (!gate.allowed_autonomous) {
            throw new Error(`Policy gate blocked media generation: ${gate.reason}`);
          }
        } catch (err) {
          if (err instanceof Error && err.message.startsWith("Policy gate blocked")) {
            throw err;
          }
        }

        const refPaths = [
          ...(Array.isArray(rawParams.images) ? rawParams.images : []),
          ...(rawParams.image ? [rawParams.image] : []),
        ].filter((p): p is string => typeof p === "string" && Boolean(p.trim()));

        const referenceImages: GeminiReferenceImageInput[] = [];
        for (const p of refPaths) {
          referenceImages.push(await loadReferenceImageFromWorkspace(projectPath, p));
        }
        const lastFrameImage = rawParams.last_frame_image?.trim()
          ? await loadReferenceImageFromWorkspace(projectPath, rawParams.last_frame_image.trim())
          : null;

        const preferWav = outRelPath.toLowerCase().endsWith(".wav");

        const res = await handleMediaProxyRequest({
          action,
          prompt: rawParams.prompt,
          progression: rawParams.progression,
          text: rawParams.text,
          voice: rawParams.voice,
          preferWav,
          aspect: rawParams.aspect,
          durationSec: rawParams.duration,
          quality: rawParams.quality,
          model: rawParams.model,
          referenceImages,
          lastFrameImage,
          projectPath,
          projectName,
          agentId: "engineering",
          agentaAccessToken,
          mediaGatewayUrl: options.mediaGatewayUrl,
          fetchImpl: options.fetchImpl,
          ffmpegRunner: options.ffmpegRunner,
        });

        if (res.status >= 400 || typeof res.body === "string") {
          const detailText =
            typeof res.body === "string"
              ? res.body
              : Buffer.from(res.body).toString("utf-8");
          throw new Error(`[crbn_media ${op}] HTTP ${res.status}: ${detailText}`);
        }

        await fs.mkdir(path.dirname(outAbsPath), { recursive: true });
        await fs.writeFile(outAbsPath, res.body);

        if (estimatedCost > 0) {
          await companyService
            .recordCompanySpend(projectPath, projectName, {
              agentId: "engineering",
              category: "media",
              amountUsd: estimatedCost,
              detail: `engineering-media:${action}${res.modelUsed ? `:${res.modelUsed}` : ""}`,
            })
            .catch(() => {});
        }

        const content: Array<
          | { type: "text"; text: string }
          | { type: "image"; data: string; mimeType: string }
        > = [
          {
            type: "text",
            text: JSON.stringify(
              {
                success: true,
                op,
                path: outRelPath,
                mimeType: res.contentType,
                size: res.body.byteLength,
                ...(res.modelUsed ? { modelUsed: res.modelUsed } : {}),
                ...(res.modeUsed ? { videoMode: res.modeUsed } : {}),
              },
              null,
              2
            ),
          },
        ];

        if (
          (action === "image" || action === "bg-image") &&
          res.body.byteLength > 0 &&
          res.body.byteLength <= MAX_INLINE_PREVIEW_BYTES
        ) {
          content.push({
            type: "image",
            data: Buffer.from(res.body).toString("base64"),
            mimeType: res.contentType || "image/png",
          });
        } else if (
          action === "ai-clip" &&
          res.keyframePngBytes &&
          res.keyframePngBytes.byteLength > 0 &&
          res.keyframePngBytes.byteLength <= MAX_INLINE_PREVIEW_BYTES
        ) {
          content.push({
            type: "image",
            data: Buffer.from(res.keyframePngBytes).toString("base64"),
            mimeType: "image/png",
          });
        }

        return {
          content,
          details: {
            op,
            path: outRelPath,
            mimeType: res.contentType,
            size: res.body.byteLength,
            modelUsed: res.modelUsed,
          },
        };
      },
    });
  };
}
