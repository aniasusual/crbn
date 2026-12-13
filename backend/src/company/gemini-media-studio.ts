import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  buildEmptyGeminiStudioCapabilities,
  estimateGeminiStudioCostUsd,
  GEMINI_STUDIO_RATES_USD,
  generatePlatformGeminiImageRaw,
  generatePlatformGeminiMusicRaw,
  generatePlatformGeminiTtsRaw,
  generatePlatformGeminiVeoRaw,
  inspectPlatformGeminiCapabilities,
  MAX_GEMINI_REFERENCE_IMAGES,
  normalizeGeminiAspect,
  rankVeoModelCandidates,
  scrubGoogleApiSecrets,
  snapVeoDurationSeconds,
  VALID_GEMINI_ASPECTS,
  VALID_GEMINI_VOICES,
  type GeminiImageModelId,
  type GeminiMediaAction,
  type GeminiMediaQualityTier,
  type GeminiMusicModelId,
  type GeminiReferenceImageInput,
  type GeminiStudioAspect,
  type GeminiStudioCapabilities,
  type GeminiTtsModelId,
  type GeminiVoiceName,
} from "../../../gateway/src/gemini-platform-media";
import type { ModelsService } from "../models-service";
import { isCompanyTestIsolationEnabled } from "./company-runtime-config";
import type { FfmpegRunner } from "./media-cards-renderer";

export {
  buildEmptyGeminiStudioCapabilities,
  estimateGeminiStudioCostUsd,
  GEMINI_STUDIO_RATES_USD,
  MAX_GEMINI_REFERENCE_IMAGES,
  normalizeGeminiAspect,
  rankVeoModelCandidates,
  scrubGoogleApiSecrets,
  snapVeoDurationSeconds,
  VALID_GEMINI_ASPECTS,
  VALID_GEMINI_VOICES,
  type GeminiImageModelId,
  type GeminiMediaAction,
  type GeminiMediaQualityTier,
  type GeminiMusicModelId,
  type GeminiReferenceImageInput,
  type GeminiStudioAspect,
  type GeminiStudioCapabilities,
  type GeminiTtsModelId,
  type GeminiVoiceName,
};

export function resolvePlatformMediaGatewayUrl(overrideUrl?: string | null): string {
  const candidate =
    overrideUrl?.trim() ||
    process.env.CRBN_MEDIA_GATEWAY_URL?.trim() ||
    process.env.CRBN_GATEWAY_ADMIN_URL?.trim() ||
    "http://127.0.0.1:8090";
  return candidate.replace(/\/+$/, "");
}

export async function buildPlatformMediaGatewayHeaders(options?: {
  projectPath?: string;
  projectName?: string;
  agentId?: string;
  agentaAccessToken?: string | null;
}): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Crbn-Admin-Client": "crbn-backend",
  };
  if (options?.projectName?.trim()) {
    headers["X-Crbn-Project"] = options.projectName.trim();
  }
  if (options?.agentId?.trim()) {
    headers["X-Crbn-Agent-Role"] = options.agentId.trim();
  }

  let agentaProjectId = "";
  let agentaApiKey = "";
  let gatewayBearerToken = "";

  if (options?.projectPath) {
    try {
      const companyMetaPath = path.join(options.projectPath, ".80degrees_company.json");
      if (fsSync.existsSync(companyMetaPath)) {
        const parsed = JSON.parse(await fs.readFile(companyMetaPath, "utf-8")) as {
          agentaProjectId?: string;
          agentaApiKey?: string;
          crbnGatewayBearerToken?: string;
        };
        if (typeof parsed.agentaProjectId === "string" && parsed.agentaProjectId.trim()) {
          agentaProjectId = parsed.agentaProjectId.trim();
        }
        if (typeof parsed.agentaApiKey === "string" && parsed.agentaApiKey.trim()) {
          agentaApiKey = parsed.agentaApiKey.trim();
        }
        if (
          typeof parsed.crbnGatewayBearerToken === "string" &&
          parsed.crbnGatewayBearerToken.trim()
        ) {
          gatewayBearerToken = parsed.crbnGatewayBearerToken.trim();
        }
      }
    } catch {}
  }

  if (agentaProjectId) {
    headers["X-Agenta-Project-Id"] = agentaProjectId;
  }
  if (agentaApiKey) {
    headers["X-Agenta-Api-Key"] = agentaApiKey;
  }
  const cleanUserToken = options?.agentaAccessToken?.trim() || "";
  if (cleanUserToken) {
    headers["X-Agenta-Access-Token"] = cleanUserToken;
  }

  const adminKey = process.env.CRBN_GATEWAY_ADMIN_KEY?.trim() || "";
  if (adminKey) {
    headers.Authorization = `Bearer ${adminKey}`;
  } else if (gatewayBearerToken) {
    headers.Authorization = `Bearer ${gatewayBearerToken}`;
  } else if (cleanUserToken) {
    headers.Authorization = `Bearer ${cleanUserToken}`;
  }

  return headers;
}

/**
 * Security contract: Media generation runs strictly on the platform's own Gemini key
 * hosted inside `crbn-gateway`. User BYOK chat keys (`modelsService`), workspace vault
 * `SECRETS.env`, and client `GEMINI_API_KEY` / `GOOGLE_API_KEY` env vars are NEVER read
 * or exposed here. Only an explicit in-memory key (for isolated unit tests) resolves locally.
 */
export async function resolveGeminiMediaApiKey(options?: {
  explicitApiKey?: string;
  projectPath?: string;
  modelsService?: ModelsService | null;
}): Promise<{ apiKey: string | null; source: GeminiStudioCapabilities["keySource"] }> {
  if (options?.explicitApiKey?.trim()) {
    return { apiKey: options.explicitApiKey.trim(), source: "explicit" };
  }
  return { apiKey: null, source: "none" };
}

function runLocalFfmpeg(args: string[]): Promise<{ ok: boolean; stderr: string }> {
  const ffmpegBin = process.env.CRBN_FFMPEG_BIN?.trim() || "ffmpeg";
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const proc = Bun.spawn([ffmpegBin, "-y", ...args], {
        stdout: "ignore",
        stderr: "pipe",
      });
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          proc.kill();
        } catch {}
        resolve({ ok: false, stderr: "ffmpeg timed out" });
      }, 90_000);
      Promise.all([new Response(proc.stderr).text(), proc.exited])
        .then(([stderr, code]) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ ok: code === 0, stderr });
        })
        .catch((err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ ok: false, stderr: String(err) });
        });
    } catch (err) {
      clearTimeout(timer);
      resolve({ ok: false, stderr: String(err) });
    }
  });
}

export async function postProcessGeneratedImageBytes(params: {
  bytes: Uint8Array;
  mimeType: string;
  targetFormat?: "png" | "preserve";
  skipFfmpeg?: boolean;
}): Promise<{ bytes: Uint8Array; mimeType: string }> {
  const rawMime = (params.mimeType || "image/png").toLowerCase();
  if (
    rawMime === "image/png" ||
    params.targetFormat === "preserve" ||
    params.skipFfmpeg
  ) {
    return { bytes: params.bytes, mimeType: params.mimeType || "image/png" };
  }
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-gem-img-"));
  try {
    const ext = rawMime.includes("webp") ? ".webp" : ".jpg";
    const inFile = path.join(tmpDir, `in${ext}`);
    const outFile = path.join(tmpDir, "out.png");
    await fs.writeFile(inFile, params.bytes);
    const conv = await runLocalFfmpeg(["-i", inFile, "-frames:v", "1", outFile]);
    if (conv.ok && fsSync.existsSync(outFile)) {
      return {
        bytes: new Uint8Array(await fs.readFile(outFile)),
        mimeType: "image/png",
      };
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
  return { bytes: params.bytes, mimeType: params.mimeType || "image/png" };
}

export async function postProcessGeneratedTtsBytes(params: {
  bytes: Uint8Array;
  mimeType: string;
  preferWav?: boolean;
  skipFfmpeg?: boolean;
}): Promise<{ bytes: Uint8Array; mimeType: "audio/mpeg" | "audio/wav" }> {
  const rawMime = (params.mimeType || "audio/wav").toLowerCase();
  if (!params.preferWav && (rawMime.includes("mpeg") || rawMime.includes("mp3"))) {
    return { bytes: params.bytes, mimeType: "audio/mpeg" };
  }
  if (params.preferWav && rawMime.includes("wav") && !rawMime.includes("l16")) {
    return { bytes: params.bytes, mimeType: "audio/wav" };
  }
  if (!params.skipFfmpeg) {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-gem-tts-"));
    try {
      const isRawPcm = rawMime.includes("l16") || rawMime.includes("pcm");
      const rateMatch = rawMime.match(/rate=(\d+)/);
      const sampleRate = rateMatch?.[1] || "24000";
      const inPath = path.join(tmpDir, isRawPcm ? "in.pcm" : "in.wav");
      const outExt = params.preferWav ? "wav" : "mp3";
      const outPath = path.join(tmpDir, `out.${outExt}`);
      await fs.writeFile(inPath, params.bytes);
      const inputArgs = isRawPcm
        ? ["-f", "s16le", "-ar", sampleRate, "-ac", "1", "-i", inPath]
        : ["-i", inPath];
      const outputArgs = params.preferWav
        ? ["-ar", "44100", "-ac", "2", outPath]
        : ["-ar", "44100", "-ac", "2", "-b:a", "192k", outPath];
      const conv = await runLocalFfmpeg([...inputArgs, ...outputArgs]);
      if (conv.ok && fsSync.existsSync(outPath)) {
        return {
          bytes: new Uint8Array(await fs.readFile(outPath)),
          mimeType: params.preferWav ? "audio/wav" : "audio/mpeg",
        };
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
  return {
    bytes: params.bytes,
    mimeType: rawMime.includes("mpeg") || rawMime.includes("mp3") ? "audio/mpeg" : "audio/wav",
  };
}

export async function postProcessGeneratedMusicBytes(params: {
  bytes: Uint8Array;
  mimeType: string;
  skipFfmpeg?: boolean;
}): Promise<{ bytes: Uint8Array; mimeType: "audio/mpeg" }> {
  const rawMime = (params.mimeType || "audio/mpeg").toLowerCase();
  if (rawMime.includes("mpeg") || rawMime.includes("mp3") || params.skipFfmpeg) {
    return { bytes: params.bytes, mimeType: "audio/mpeg" };
  }
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-gem-mus-"));
  try {
    const isRawPcm = rawMime.includes("l16") || rawMime.includes("pcm");
    const rateMatch = rawMime.match(/rate=(\d+)/);
    const sampleRate = rateMatch?.[1] || "44100";
    const inPath = path.join(tmpDir, isRawPcm ? "in.pcm" : "in.wav");
    const outPath = path.join(tmpDir, "out.mp3");
    await fs.writeFile(inPath, params.bytes);
    const inputArgs = isRawPcm
      ? ["-f", "s16le", "-ar", sampleRate, "-ac", "2", "-i", inPath]
      : ["-i", inPath];
    const conv = await runLocalFfmpeg([...inputArgs, "-ar", "44100", "-ac", "2", "-b:a", "192k", outPath]);
    if (conv.ok && fsSync.existsSync(outPath)) {
      return {
        bytes: new Uint8Array(await fs.readFile(outPath)),
        mimeType: "audio/mpeg",
      };
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
  return { bytes: params.bytes, mimeType: "audio/mpeg" };
}

export async function postProcessGeneratedVeoClipBytes(params: {
  rawVideoBytes: Uint8Array;
  aspect: "16:9" | "9:16";
  durationSec: number;
  ffmpegRunner?: FfmpegRunner;
}): Promise<
  | { ok: true; videoBytes: Uint8Array; keyframePngBytes: Uint8Array | null }
  | { ok: false; status: number; error: string; detail: string }
> {
  const width = params.aspect === "9:16" ? 1080 : 1920;
  const height = params.aspect === "9:16" ? 1920 : 1080;
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-gem-clip-"));
  try {
    const rawPath = path.join(tmpDir, "veo-raw.mp4");
    const normPath = path.join(tmpDir, "veo-norm.mp4");
    const kfPath = path.join(tmpDir, "mid.png");
    await fs.writeFile(rawPath, params.rawVideoBytes);

    const vfScale = `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=30,format=yuv420p`;
    const normOk = params.ffmpegRunner
      ? await params.ffmpegRunner(
          [
            "-i",
            rawPath,
            "-vf",
            vfScale,
            "-map",
            "0:v:0",
            "-map",
            "0:a?",
            "-c:v",
            "libx264",
            "-crf",
            "18",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            normPath,
          ],
          normPath
        )
      : (
          await runLocalFfmpeg([
            "-i",
            rawPath,
            "-vf",
            vfScale,
            "-map",
            "0:v:0",
            "-map",
            "0:a?",
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            normPath,
          ])
        ).ok;

    if (!normOk || !fsSync.existsSync(normPath)) {
      return {
        ok: false,
        status: 500,
        error: "ffmpeg_encode_failed",
        detail: "Veo returned video bytes, but local FFmpeg H.264 normalization failed.",
      };
    }

    const finalBytes = new Uint8Array(await fs.readFile(normPath));
    let kfBytes: Uint8Array | null = null;
    const seekSec = String(Math.max(0.5, params.durationSec * 0.45));
    if (params.ffmpegRunner) {
      const okKf = await params.ffmpegRunner(
        ["-ss", seekSec, "-i", normPath, "-frames:v", "1", kfPath],
        kfPath
      );
      if (okKf && fsSync.existsSync(kfPath)) {
        kfBytes = new Uint8Array(await fs.readFile(kfPath));
      }
    } else {
      const kfRes = await runLocalFfmpeg([
        "-ss",
        seekSec,
        "-i",
        normPath,
        "-frames:v",
        "1",
        kfPath,
      ]);
      if (kfRes.ok && fsSync.existsSync(kfPath)) {
        kfBytes = new Uint8Array(await fs.readFile(kfPath));
      }
    }

    return {
      ok: true,
      videoBytes: finalBytes,
      keyframePngBytes: kfBytes,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function inspectGeminiStudioCapabilities(options?: {
  explicitApiKey?: string;
  projectPath?: string;
  projectName?: string;
  agentaAccessToken?: string | null;
  mediaGatewayUrl?: string | null;
  modelsService?: ModelsService | null;
  fetchImpl?: typeof fetch;
}): Promise<GeminiStudioCapabilities> {
  const { apiKey } = await resolveGeminiMediaApiKey({
    explicitApiKey: options?.explicitApiKey,
  });
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;

  if (apiKey) {
    return await inspectPlatformGeminiCapabilities({
      apiKey,
      keySource: "explicit",
      fetchImpl: fetchFn,
    });
  }

  if (
    isCompanyTestIsolationEnabled() &&
    !options?.mediaGatewayUrl &&
    !options?.fetchImpl &&
    !process.env.CRBN_MEDIA_GATEWAY_URL
  ) {
    return buildEmptyGeminiStudioCapabilities("none");
  }
  const gatewayBase = resolvePlatformMediaGatewayUrl(options?.mediaGatewayUrl);
  try {
    const headers = await buildPlatformMediaGatewayHeaders({
      projectPath: options?.projectPath,
      projectName: options?.projectName,
      agentaAccessToken: options?.agentaAccessToken,
    });
    const res = await fetchFn(`${gatewayBase}/v1/media/models`, {
      method: "POST",
      headers,
      body: JSON.stringify({ projectName: options?.projectName }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) {
      return buildEmptyGeminiStudioCapabilities("none");
    }
    const caps = (await res.json()) as GeminiStudioCapabilities;
    if (caps && typeof caps.configured === "boolean") {
      return caps;
    }
  } catch {}
  return buildEmptyGeminiStudioCapabilities("none");
}

export async function generateGeminiStudioImage(params: {
  apiKey: string;
  prompt: string;
  mode?: "image" | "bg-image";
  aspect?: GeminiStudioAspect;
  quality?: GeminiMediaQualityTier | string;
  model?: string;
  referenceImage?: GeminiReferenceImageInput | null;
  referenceImages?: GeminiReferenceImageInput[];
  skipSlopCheck?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; bytes: Uint8Array; mimeType: string; modelUsed: string }
  | { ok: false; status: number; error: string; detail: string }
> {
  const refs: GeminiReferenceImageInput[] = [
    ...(params.referenceImages || []),
    ...(params.referenceImage ? [params.referenceImage] : []),
  ];
  const rawRes = await generatePlatformGeminiImageRaw({
    apiKey: params.apiKey,
    prompt: params.prompt,
    mode: params.mode ?? "bg-image",
    aspect: params.aspect,
    quality: params.quality,
    model: params.model,
    referenceImages: refs,
    skipSlopCheck: params.skipSlopCheck,
    fetchImpl: params.fetchImpl,
  });
  if (!rawRes.ok) return rawRes;

  const processed = await postProcessGeneratedImageBytes({
    bytes: rawRes.bytes,
    mimeType: rawRes.mimeType,
    skipFfmpeg: Boolean(params.fetchImpl),
  });
  return {
    ok: true,
    bytes: processed.bytes,
    mimeType: processed.mimeType,
    modelUsed: rawRes.modelUsed,
  };
}

export async function generateGeminiStudioTts(params: {
  apiKey: string;
  text: string;
  voice?: string;
  model?: string;
  preferWav?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<
  | {
      ok: true;
      bytes: Uint8Array;
      mimeType: "audio/mpeg" | "audio/wav";
      modelUsed: string;
      voiceUsed: GeminiVoiceName;
    }
  | { ok: false; status: number; error: string; detail: string }
> {
  const rawRes = await generatePlatformGeminiTtsRaw({
    apiKey: params.apiKey,
    text: params.text,
    voice: params.voice,
    model: params.model,
    fetchImpl: params.fetchImpl,
  });
  if (!rawRes.ok) return rawRes;

  const processed = await postProcessGeneratedTtsBytes({
    bytes: rawRes.bytes,
    mimeType: rawRes.mimeType,
    preferWav: params.preferWav,
    skipFfmpeg: Boolean(params.fetchImpl),
  });
  return {
    ok: true,
    bytes: processed.bytes,
    mimeType: processed.mimeType,
    modelUsed: rawRes.modelUsed,
    voiceUsed: rawRes.voiceUsed,
  };
}

export async function generateGeminiStudioMusic(params: {
  apiKey: string;
  prompt: string;
  model?: string;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; bytes: Uint8Array; mimeType: "audio/mpeg"; modelUsed: string }
  | { ok: false; status: number; error: string; detail: string }
> {
  const rawRes = await generatePlatformGeminiMusicRaw({
    apiKey: params.apiKey,
    prompt: params.prompt,
    model: params.model,
    fetchImpl: params.fetchImpl,
  });
  if (!rawRes.ok) return rawRes;

  const processed = await postProcessGeneratedMusicBytes({
    bytes: rawRes.bytes,
    mimeType: rawRes.mimeType,
    skipFfmpeg: Boolean(params.fetchImpl),
  });
  return {
    ok: true,
    bytes: processed.bytes,
    mimeType: processed.mimeType,
    modelUsed: rawRes.modelUsed,
  };
}

export async function generateGeminiStudioAiClip(params: {
  apiKey: string;
  prompt: string;
  progression?: string;
  aspect?: "16:9" | "9:16";
  durationSec?: number;
  quality?: GeminiMediaQualityTier | string;
  model?: string;
  referenceImage?: GeminiReferenceImageInput | null;
  lastFrameImage?: GeminiReferenceImageInput | null;
  fetchImpl?: typeof fetch;
  ffmpegRunner?: FfmpegRunner;
}): Promise<
  | {
      ok: true;
      videoBytes: Uint8Array;
      keyframePngBytes: Uint8Array | null;
      mode: "omni_native" | "veo_native";
      modelUsed: string;
      durationSec: number;
    }
  | { ok: false; status: number; error: string; detail: string }
> {
  const aspect: "16:9" | "9:16" = params.aspect === "9:16" ? "9:16" : "16:9";
  const rawVeo = await generatePlatformGeminiVeoRaw({
    apiKey: params.apiKey,
    prompt: params.prompt,
    progression: params.progression,
    aspect,
    durationSec: params.durationSec,
    quality: params.quality,
    model: params.model,
    referenceImage: params.referenceImage,
    lastFrameImage: params.lastFrameImage,
    fetchImpl: params.fetchImpl,
  });
  if (!rawVeo.ok) return rawVeo;

  const norm = await postProcessGeneratedVeoClipBytes({
    rawVideoBytes: rawVeo.videoBytes,
    aspect,
    durationSec: rawVeo.durationSec,
    ffmpegRunner: params.ffmpegRunner,
  });
  if (!norm.ok) return norm;

  return {
    ok: true,
    videoBytes: norm.videoBytes,
    keyframePngBytes: norm.keyframePngBytes,
    mode: rawVeo.mode,
    modelUsed: rawVeo.modelUsed,
    durationSec: rawVeo.durationSec,
  };
}

export async function callPlatformMediaGatewayGenerate(params: {
  action: Exclude<GeminiMediaAction, "models">;
  prompt?: string;
  progression?: string;
  text?: string;
  voice?: string;
  aspect?: string;
  size?: string;
  durationSec?: number;
  quality?: string;
  model?: string;
  preferWav?: boolean;
  referenceImages?: GeminiReferenceImageInput[];
  lastFrameImage?: GeminiReferenceImageInput | null;
  projectPath?: string;
  projectName?: string;
  agentId?: string;
  agentaAccessToken?: string | null;
  mediaGatewayUrl?: string | null;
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
  if (
    isCompanyTestIsolationEnabled() &&
    !params.mediaGatewayUrl &&
    !params.fetchImpl &&
    !process.env.CRBN_MEDIA_GATEWAY_URL
  ) {
    return {
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        error: "media_provider_not_configured",
        detail: "Platform Media Gateway is disabled in isolated unit-test mode.",
      }),
    };
  }
  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const gatewayBase = resolvePlatformMediaGatewayUrl(params.mediaGatewayUrl);
  const headers = await buildPlatformMediaGatewayHeaders({
    projectPath: params.projectPath,
    projectName: params.projectName,
    agentId: params.agentId,
    agentaAccessToken: params.agentaAccessToken,
  });

  const encodedRefs = (params.referenceImages || [])
    .filter((r) => r?.bytes?.byteLength > 0)
    .map((r) => ({
      base64: Buffer.from(r.bytes).toString("base64"),
      mimeType: r.mimeType || "image/png",
    }));
  const encodedLastFrame =
    params.lastFrameImage?.bytes?.byteLength
      ? {
          base64: Buffer.from(params.lastFrameImage.bytes).toString("base64"),
          mimeType: params.lastFrameImage.mimeType || "image/png",
        }
      : undefined;

  let res: Response;
  try {
    res = await fetchFn(`${gatewayBase}/v1/media/generate`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: params.action,
        prompt: params.prompt,
        progression: params.progression,
        text: params.text,
        voice: params.voice,
        aspect: params.aspect,
        size: params.size,
        durationSec: params.durationSec,
        quality: params.quality,
        model: params.model,
        projectName: params.projectName,
        agentId: params.agentId,
        ...(encodedRefs.length > 0 ? { referenceImages: encodedRefs } : {}),
        ...(encodedLastFrame ? { lastFrameImage: encodedLastFrame } : {}),
      }),
      signal: AbortSignal.timeout(240_000),
    });
  } catch (err) {
    return {
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        error: "media_gateway_unreachable",
        detail: `Platform Media Gateway (${gatewayBase}) is unreachable: ${scrubGoogleApiSecrets(
          err instanceof Error ? err.message : String(err)
        )}`,
      }),
    };
  }

  if (!res.ok) {
    const errText = scrubGoogleApiSecrets(await res.text().catch(() => `HTTP ${res.status}`));
    return {
      status: res.status,
      contentType: "application/json",
      body: errText.startsWith("{")
        ? errText
        : JSON.stringify({ error: "media_gateway_error", detail: errText }),
    };
  }

  const rawBytes = new Uint8Array(await res.arrayBuffer());
  const rawMime = res.headers.get("content-type") || "application/octet-stream";
  const modelUsed = res.headers.get("x-crbn-media-model") || undefined;
  const modeUsed = res.headers.get("x-crbn-media-mode") || undefined;
  const skipFfmpeg = Boolean(params.fetchImpl && !params.ffmpegRunner);

  if (params.action === "ai-clip") {
    const aspect: "16:9" | "9:16" = params.aspect === "9:16" ? "9:16" : "16:9";
    const durHeader = Number(res.headers.get("x-crbn-media-duration-sec"));
    const durationSec = Number.isFinite(durHeader) && durHeader > 0 ? durHeader : 6;
    const norm = await postProcessGeneratedVeoClipBytes({
      rawVideoBytes: rawBytes,
      aspect,
      durationSec,
      ffmpegRunner: params.ffmpegRunner,
    });
    if (!norm.ok) {
      return {
        status: norm.status,
        contentType: "application/json",
        body: JSON.stringify({ error: norm.error, detail: norm.detail }),
      };
    }
    return {
      status: 200,
      contentType: "video/mp4",
      body: norm.videoBytes,
      keyframePngBytes: norm.keyframePngBytes,
      modelUsed,
      modeUsed: modeUsed || "veo_native",
    };
  }

  if (params.action === "image" || params.action === "bg-image") {
    const processed = await postProcessGeneratedImageBytes({
      bytes: rawBytes,
      mimeType: rawMime,
      skipFfmpeg,
    });
    return {
      status: 200,
      contentType: processed.mimeType,
      body: processed.bytes,
      modelUsed,
    };
  }

  if (params.action === "tts") {
    const processed = await postProcessGeneratedTtsBytes({
      bytes: rawBytes,
      mimeType: rawMime,
      preferWav: params.preferWav,
      skipFfmpeg,
    });
    return {
      status: 200,
      contentType: processed.mimeType,
      body: processed.bytes,
      modelUsed,
    };
  }

  const processedMus = await postProcessGeneratedMusicBytes({
    bytes: rawBytes,
    mimeType: rawMime,
    skipFfmpeg,
  });
  return {
    status: 200,
    contentType: processedMus.mimeType,
    body: processedMus.bytes,
    modelUsed,
  };
}
