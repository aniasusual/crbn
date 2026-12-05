import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelsService } from "../models-service";
import { readLocalVaultFile } from "./company-vault";
import { validateBackgroundImagePrompt, type FfmpegRunner } from "./media-engine";

export type GeminiStudioAspect = "16:9" | "9:16" | "1:1" | "4:5";

export type GeminiImageModelId =
  | "gemini-3.1-flash-image"
  | "gemini-3-pro-image"
  | "gemini-2.5-flash-image";

export type GeminiTtsModelId =
  | "gemini-3.8-flash-tts"
  | "gemini-3.1-flash-tts-preview"
  | "gemini-2.5-flash-preview-tts";

export type GeminiMusicModelId =
  | "lyria-3-clip-preview"
  | "lyria-3.5"
  | "lyria-3-pro-preview";

export type GeminiVoiceName = "Kore" | "Puck" | "Charon" | "Fenrir" | "Aoede";

const VALID_GEMINI_VOICES: Record<string, GeminiVoiceName> = {
  kore: "Kore",
  puck: "Puck",
  charon: "Charon",
  fenrir: "Fenrir",
  aoede: "Aoede",
  alloy: "Kore",
  nova: "Aoede",
  echo: "Puck",
  onyx: "Charon",
  fable: "Fenrir",
};

export interface GeminiStudioCapabilities {
  configured: boolean;
  keySource: "explicit" | "vault" | "models_service" | "env" | "none";
  video: {
    available: boolean;
    mode: "veo_native" | "gemini_cinematic_motion" | "unavailable";
    veoModels: string[];
    keyframeModels: string[];
  };
  image: {
    available: boolean;
    models: string[];
    defaultModel: string;
  };
  tts: {
    available: boolean;
    models: string[];
    defaultModel: string;
    voices: GeminiVoiceName[];
  };
  music: {
    available: boolean;
    models: string[];
    defaultModel: string;
  };
}

export const GEMINI_STUDIO_RATES_USD = {
  veoPerSec: 0.35,
  cinematicClipFlash: 0.08,
  cinematicClipPro: 0.16,
  imageFlash: 0.04,
  imagePro: 0.08,
  ttsClip: 0.015,
  musicClip: 0.04,
} as const;

export function estimateGeminiStudioCostUsd(params: {
  action: "bg-image" | "tts" | "music" | "ai-clip" | "models";
  model?: string;
  durationSec?: number;
}): number {
  const model = (params.model || "").toLowerCase();
  switch (params.action) {
    case "models":
      return 0;
    case "tts":
      return GEMINI_STUDIO_RATES_USD.ttsClip;
    case "music":
      return GEMINI_STUDIO_RATES_USD.musicClip;
    case "bg-image":
      return model.includes("pro")
        ? GEMINI_STUDIO_RATES_USD.imagePro
        : GEMINI_STUDIO_RATES_USD.imageFlash;
    case "ai-clip": {
      const dur = Math.max(3, Math.min(10, Number(params.durationSec) || 5));
      if (model.includes("veo")) {
        return Number((dur * GEMINI_STUDIO_RATES_USD.veoPerSec).toFixed(3));
      }
      return model.includes("pro")
        ? GEMINI_STUDIO_RATES_USD.cinematicClipPro
        : GEMINI_STUDIO_RATES_USD.cinematicClipFlash;
    }
    default:
      return 0.04;
  }
}

export async function resolveGeminiMediaApiKey(options?: {
  explicitApiKey?: string;
  projectPath?: string;
  modelsService?: ModelsService | null;
}): Promise<{ apiKey: string | null; source: GeminiStudioCapabilities["keySource"] }> {
  if (options?.explicitApiKey?.trim()) {
    return { apiKey: options.explicitApiKey.trim(), source: "explicit" };
  }

  if (options?.projectPath) {
    try {
      const secretsRaw = await readLocalVaultFile(options.projectPath, "00-charter/SECRETS.env");
      if (secretsRaw) {
        const m = secretsRaw.match(/^(?:GEMINI_API_KEY|GOOGLE_API_KEY)\s*=\s*(.+)$/m);
        if (m?.[1]?.trim()) {
          return { apiKey: m[1].trim().replace(/^["']|["']$/g, ""), source: "vault" };
        }
      }
    } catch {}
  }

  if (options?.modelsService) {
    try {
      const authStorage = await options.modelsService.getAuthStorage();
      const key =
        (await authStorage.getApiKey("google")) || (await authStorage.getApiKey("gemini"));
      if (key?.trim()) {
        return { apiKey: key.trim(), source: "models_service" };
      }
    } catch {}
  }

  const envKey =
    process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim() || null;
  if (envKey) {
    return { apiKey: envKey, source: "env" };
  }

  return { apiKey: null, source: "none" };
}

interface RawGeminiModelEntry {
  name: string;
  supportedGenerationMethods: string[];
}

async function fetchGeminiModelList(
  apiKey: string,
  fetchFn: typeof fetch
): Promise<RawGeminiModelEntry[]> {
  const collected: RawGeminiModelEntry[] = [];
  let pageToken = "";
  try {
    for (let page = 0; page < 4; page++) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200${
        pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""
      }&key=${encodeURIComponent(apiKey)}`;
      const res = await fetchFn(url, { signal: AbortSignal.timeout(12_000) });
      if (!res.ok) break;
      const data = (await res.json()) as {
        models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
        nextPageToken?: string;
      };
      for (const m of data.models || []) {
        if (typeof m.name === "string") {
          collected.push({
            name: m.name.replace(/^models\//, ""),
            supportedGenerationMethods: Array.isArray(m.supportedGenerationMethods)
              ? m.supportedGenerationMethods
              : [],
          });
        }
      }
      if (!data.nextPageToken) break;
      pageToken = data.nextPageToken;
    }
  } catch {}
  return collected;
}

export async function inspectGeminiStudioCapabilities(options?: {
  explicitApiKey?: string;
  projectPath?: string;
  modelsService?: ModelsService | null;
  fetchImpl?: typeof fetch;
}): Promise<GeminiStudioCapabilities> {
  const { apiKey, source } = await resolveGeminiMediaApiKey(options);
  if (!apiKey) {
    return {
      configured: false,
      keySource: "none",
      video: { available: false, mode: "unavailable", veoModels: [], keyframeModels: [] },
      image: { available: false, models: [], defaultModel: "gemini-3.1-flash-image" },
      tts: {
        available: false,
        models: [],
        defaultModel: "gemini-3.8-flash-tts",
        voices: ["Kore", "Puck", "Charon", "Fenrir", "Aoede"],
      },
      music: { available: false, models: [], defaultModel: "lyria-3-clip-preview" },
    };
  }

  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const catalog = await fetchGeminiModelList(apiKey, fetchFn);
  const byName = new Set(catalog.map((m) => m.name));

  const veoModels = catalog
    .filter((m) => m.name.startsWith("veo-") && m.supportedGenerationMethods.includes("predictLongRunning"))
    .map((m) => m.name);

  const preferredImageModels: GeminiImageModelId[] = [
    "gemini-3.1-flash-image",
    "gemini-3-pro-image",
    "gemini-2.5-flash-image",
  ];
  const imageModels =
    byName.size > 0
      ? preferredImageModels.filter((id) => byName.has(id))
      : [...preferredImageModels];

  const preferredTtsModels: GeminiTtsModelId[] = [
    "gemini-3.8-flash-tts",
    "gemini-3.1-flash-tts-preview",
    "gemini-2.5-flash-preview-tts",
  ];
  const ttsModels =
    byName.size > 0
      ? preferredTtsModels.filter((id) => byName.has(id))
      : [...preferredTtsModels];

  const preferredMusicModels: GeminiMusicModelId[] = [
    "lyria-3-clip-preview",
    "lyria-3.5",
    "lyria-3-pro-preview",
  ];
  const musicModels =
    byName.size > 0
      ? preferredMusicModels.filter((id) => byName.has(id))
      : [...preferredMusicModels];

  const videoMode: GeminiStudioCapabilities["video"]["mode"] =
    veoModels.length > 0
      ? "veo_native"
      : imageModels.length > 0
      ? "gemini_cinematic_motion"
      : "unavailable";

  return {
    configured: true,
    keySource: source,
    video: {
      available: videoMode !== "unavailable",
      mode: videoMode,
      veoModels,
      keyframeModels: imageModels,
    },
    image: {
      available: imageModels.length > 0,
      models: imageModels,
      defaultModel: imageModels[0] || "gemini-3.1-flash-image",
    },
    tts: {
      available: ttsModels.length > 0,
      models: ttsModels,
      defaultModel: ttsModels[0] || "gemini-3.8-flash-tts",
      voices: ["Kore", "Puck", "Charon", "Fenrir", "Aoede"],
    },
    music: {
      available: musicModels.length > 0,
      models: musicModels,
      defaultModel: musicModels[0] || "lyria-3-clip-preview",
    },
  };
}

function runLocalFfmpeg(args: string[]): Promise<{ ok: boolean; stderr: string }> {
  const ffmpegBin = process.env.CRBN_FFMPEG_BIN?.trim() || "ffmpeg";
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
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
          if (timer) clearTimeout(timer);
          resolve({ ok: code === 0, stderr });
        })
        .catch((err) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          resolve({ ok: false, stderr: String(err) });
        });
    } catch (err) {
      if (timer) clearTimeout(timer);
      resolve({ ok: false, stderr: String(err) });
    }
  });
}

export async function generateGeminiStudioImage(params: {
  apiKey: string;
  prompt: string;
  aspect?: GeminiStudioAspect;
  model?: string;
  referenceImage?: { bytes: Uint8Array; mimeType: string } | null;
  skipSlopCheck?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; bytes: Uint8Array; mimeType: string; modelUsed: string }
  | { ok: false; status: number; error: string; detail: string }
> {
  const check = params.skipSlopCheck
    ? { valid: true, reason: "", sanitizedPrompt: params.prompt.trim() }
    : validateBackgroundImagePrompt(params.prompt || "");
  if (!check.valid) {
    return {
      ok: false,
      status: 400,
      error: "zero_slop_policy_violation",
      detail:
        check.reason ||
        "Prompt violated Zero-Slop rule (no fake UI, dashboards, text, or logos).",
    };
  }

  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const aspect: GeminiStudioAspect =
    params.aspect === "9:16" ||
    params.aspect === "16:9" ||
    params.aspect === "4:5" ||
    params.aspect === "1:1"
      ? params.aspect
      : "16:9";

  const requested = params.model?.trim();
  const candidates = Array.from(
    new Set([
      ...(requested && !requested.startsWith("veo") ? [requested] : []),
      "gemini-3.1-flash-image",
      "gemini-3-pro-image",
      "gemini-2.5-flash-image",
    ])
  );

  const guardedPrompt = `${check.sanitizedPrompt}. Pure photography or illustration, natural lighting, strictly NO text, NO words, NO letters, NO watermarks, NO software screens or UI.`;

  const parts: Array<Record<string, unknown>> = [];
  if (params.referenceImage?.bytes?.byteLength) {
    parts.push({
      inlineData: {
        mimeType: params.referenceImage.mimeType || "image/png",
        data: Buffer.from(params.referenceImage.bytes).toString("base64"),
      },
    });
  }
  parts.push({ text: guardedPrompt });

  let lastDetail = "Gemini image generation failed";
  let lastStatus = 502;

  for (const modelId of candidates) {
    try {
      const res = await fetchFn(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
          modelId
        )}:generateContent?key=${encodeURIComponent(params.apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: {
              responseModalities: ["IMAGE"],
              imageConfig: { aspectRatio: aspect },
            },
          }),
          signal: AbortSignal.timeout(45_000),
        }
      );
      if (!res.ok) {
        lastStatus = res.status;
        lastDetail = await res.text().catch(() => `HTTP ${res.status}`);
        if (res.status === 404 || res.status === 429 || res.status >= 500) continue;
        break;
      }
      const json = (await res.json()) as {
        candidates?: Array<{
          content?: {
            parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }>;
          };
        }>;
      };
      const imgPart = json.candidates?.[0]?.content?.parts?.find(
        (p) => typeof p.inlineData?.data === "string" && p.inlineData.data.length > 0
      );
      if (imgPart?.inlineData?.data) {
        const rawBytes = new Uint8Array(Buffer.from(imgPart.inlineData.data, "base64"));
        const rawMime = imgPart.inlineData.mimeType || "image/png";
        if (rawMime !== "image/png" && !params.fetchImpl) {
          const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-gem-img-"));
          try {
            const inFile = path.join(tmpDir, "in.jpg");
            const outFile = path.join(tmpDir, "out.png");
            await fs.writeFile(inFile, rawBytes);
            const conv = await runLocalFfmpeg(["-i", inFile, "-frames:v", "1", outFile]);
            if (conv.ok && fsSync.existsSync(outFile)) {
              return {
                ok: true,
                bytes: new Uint8Array(await fs.readFile(outFile)),
                mimeType: "image/png",
                modelUsed: modelId,
              };
            }
          } finally {
            await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
          }
        }
        return {
          ok: true,
          bytes: rawBytes,
          mimeType: rawMime,
          modelUsed: modelId,
        };
      }
    } catch (err) {
      lastDetail = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    ok: false,
    status: lastStatus >= 400 ? lastStatus : 502,
    error: "upstream_image_error",
    detail: lastDetail.slice(0, 600),
  };
}

export async function generateGeminiStudioTts(params: {
  apiKey: string;
  text: string;
  voice?: string;
  model?: string;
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
  const cleanText = String(params.text || "").trim();
  if (!cleanText) {
    return { ok: false, status: 400, error: "missing_text", detail: "TTS text is required." };
  }

  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const voiceKey = String(params.voice || "Kore").trim().toLowerCase();
  const voiceUsed: GeminiVoiceName = VALID_GEMINI_VOICES[voiceKey] || "Kore";

  const requested = params.model?.trim();
  const candidates = Array.from(
    new Set([
      ...(requested ? [requested] : []),
      "gemini-3.8-flash-tts",
      "gemini-3.1-flash-tts-preview",
      "gemini-2.5-flash-preview-tts",
    ])
  );

  let lastDetail = "Gemini TTS generation failed";
  let lastStatus = 502;

  for (const modelId of candidates) {
    try {
      const res = await fetchFn(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
          modelId
        )}:generateContent?key=${encodeURIComponent(params.apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: cleanText.slice(0, 4000) }] }],
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: voiceUsed },
                },
              },
            },
          }),
          signal: AbortSignal.timeout(45_000),
        }
      );
      if (!res.ok) {
        lastStatus = res.status;
        lastDetail = await res.text().catch(() => `HTTP ${res.status}`);
        if (res.status === 404 || res.status === 429 || res.status >= 500) continue;
        break;
      }
      const json = (await res.json()) as {
        candidates?: Array<{
          content?: {
            parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }>;
          };
        }>;
      };
      const audPart = json.candidates?.[0]?.content?.parts?.find(
        (p) => typeof p.inlineData?.data === "string" && p.inlineData.data.length > 0
      );
      if (audPart?.inlineData?.data) {
        const rawBytes = new Uint8Array(Buffer.from(audPart.inlineData.data, "base64"));
        const rawMime = (audPart.inlineData.mimeType || "audio/wav").toLowerCase();
        if (rawMime.includes("mpeg") || rawMime.includes("mp3")) {
          return {
            ok: true,
            bytes: rawBytes,
            mimeType: "audio/mpeg",
            modelUsed: modelId,
            voiceUsed,
          };
        }
        if (!params.fetchImpl) {
          const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-gem-tts-"));
          try {
            const isRawPcm = rawMime.includes("l16") || rawMime.includes("pcm");
            const rateMatch = rawMime.match(/rate=(\d+)/);
            const sampleRate = rateMatch?.[1] || "24000";
            const inPath = path.join(tmpDir, isRawPcm ? "in.pcm" : "in.wav");
            const outPath = path.join(tmpDir, "out.mp3");
            await fs.writeFile(inPath, rawBytes);
            const ffArgs = isRawPcm
              ? [
                  "-f",
                  "s16le",
                  "-ar",
                  sampleRate,
                  "-ac",
                  "1",
                  "-i",
                  inPath,
                  "-ar",
                  "44100",
                  "-ac",
                  "2",
                  "-b:a",
                  "192k",
                  outPath,
                ]
              : ["-i", inPath, "-ar", "44100", "-ac", "2", "-b:a", "192k", outPath];
            const conv = await runLocalFfmpeg(ffArgs);
            if (conv.ok && fsSync.existsSync(outPath)) {
              return {
                ok: true,
                bytes: new Uint8Array(await fs.readFile(outPath)),
                mimeType: "audio/mpeg",
                modelUsed: modelId,
                voiceUsed,
              };
            }
          } finally {
            await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
          }
        }
        return {
          ok: true,
          bytes: rawBytes,
          mimeType: "audio/wav",
          modelUsed: modelId,
          voiceUsed,
        };
      }
    } catch (err) {
      lastDetail = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    ok: false,
    status: lastStatus >= 400 ? lastStatus : 502,
    error: "upstream_tts_error",
    detail: lastDetail.slice(0, 600),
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
  const cleanPrompt = String(params.prompt || "").trim();
  if (!cleanPrompt) {
    return {
      ok: false,
      status: 400,
      error: "missing_prompt",
      detail: "Music prompt is required.",
    };
  }
  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const requested = params.model?.trim();
  const candidates = Array.from(
    new Set([
      ...(requested ? [requested] : []),
      "lyria-3-clip-preview",
      "lyria-3.5",
      "lyria-3-pro-preview",
    ])
  );

  const musicPrompt = `${cleanPrompt}. Pure instrumental background underscore, cohesive mix, strictly no vocals, no singing, no spoken words.`;
  let lastDetail = "Gemini music generation failed";
  let lastStatus = 502;

  for (const modelId of candidates) {
    try {
      const res = await fetchFn(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
          modelId
        )}:generateContent?key=${encodeURIComponent(params.apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: musicPrompt }] }],
            generationConfig: { responseModalities: ["AUDIO"] },
          }),
          signal: AbortSignal.timeout(60_000),
        }
      );
      if (!res.ok) {
        lastStatus = res.status;
        lastDetail = await res.text().catch(() => `HTTP ${res.status}`);
        if (res.status === 404 || res.status === 429 || res.status >= 500) continue;
        break;
      }
      const json = (await res.json()) as {
        candidates?: Array<{
          content?: {
            parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }>;
          };
        }>;
      };
      const audPart = json.candidates?.[0]?.content?.parts?.find(
        (p) => typeof p.inlineData?.data === "string" && p.inlineData.data.length > 0
      );
      if (audPart?.inlineData?.data) {
        const rawBytes = new Uint8Array(Buffer.from(audPart.inlineData.data, "base64"));
        const rawMime = (audPart.inlineData.mimeType || "audio/mpeg").toLowerCase();
        if (rawMime.includes("mpeg") || rawMime.includes("mp3") || params.fetchImpl) {
          return { ok: true, bytes: rawBytes, mimeType: "audio/mpeg", modelUsed: modelId };
        }
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-gem-mus-"));
        try {
          const inPath = path.join(tmpDir, "in.wav");
          const outPath = path.join(tmpDir, "out.mp3");
          await fs.writeFile(inPath, rawBytes);
          const conv = await runLocalFfmpeg([
            "-i",
            inPath,
            "-ar",
            "44100",
            "-ac",
            "2",
            "-b:a",
            "192k",
            outPath,
          ]);
          if (conv.ok && fsSync.existsSync(outPath)) {
            return {
              ok: true,
              bytes: new Uint8Array(await fs.readFile(outPath)),
              mimeType: "audio/mpeg",
              modelUsed: modelId,
            };
          }
        } finally {
          await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
        }
        return { ok: true, bytes: rawBytes, mimeType: "audio/mpeg", modelUsed: modelId };
      }
    } catch (err) {
      lastDetail = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    ok: false,
    status: lastStatus >= 400 ? lastStatus : 502,
    error: "upstream_music_error",
    detail: lastDetail.slice(0, 600),
  };
}

async function tryGenerateNativeVeoClip(params: {
  apiKey: string;
  veoModel: string;
  prompt: string;
  aspect: "16:9" | "9:16";
  durationSec: number;
  referenceImage?: { bytes: Uint8Array; mimeType: string } | null;
  fetchFn: typeof fetch;
}): Promise<Uint8Array | null> {
  try {
    const instance: Record<string, unknown> = {
      prompt: `${params.prompt}. Natural motion, strictly no text, no UI screens, no logos.`,
    };
    if (params.referenceImage?.bytes?.byteLength) {
      instance.image = {
        bytesBase64Encoded: Buffer.from(params.referenceImage.bytes).toString("base64"),
        mimeType: params.referenceImage.mimeType || "image/png",
      };
    }
    const startRes = await params.fetchFn(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        params.veoModel
      )}:predictLongRunning?key=${encodeURIComponent(params.apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instances: [instance],
          parameters: {
            aspectRatio: params.aspect,
            durationSeconds: Math.max(4, Math.min(8, Math.round(params.durationSec))),
          },
        }),
        signal: AbortSignal.timeout(30_000),
      }
    );
    if (!startRes.ok) return null;
    const startJson = (await startRes.json()) as { name?: string };
    const opName = startJson.name;
    if (!opName) return null;

    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 3_000));
      const pollRes = await params.fetchFn(
        `https://generativelanguage.googleapis.com/v1beta/${opName.replace(
          /^\/+/,
          ""
        )}?key=${encodeURIComponent(params.apiKey)}`,
        { signal: AbortSignal.timeout(15_000) }
      );
      if (!pollRes.ok) continue;
      const pollJson = (await pollRes.json()) as {
        done?: boolean;
        response?: {
          generateVideoResponse?: {
            generatedSamples?: Array<{
              video?: { uri?: string; bytesBase64Encoded?: string };
            }>;
          };
        };
      };
      if (!pollJson.done) continue;
      const vid =
        pollJson.response?.generateVideoResponse?.generatedSamples?.[0]?.video;
      if (vid?.bytesBase64Encoded) {
        return new Uint8Array(Buffer.from(vid.bytesBase64Encoded, "base64"));
      }
      if (vid?.uri) {
        const sep = vid.uri.includes("?") ? "&" : "?";
        const dl = await params.fetchFn(
          `${vid.uri}${sep}key=${encodeURIComponent(params.apiKey)}`,
          { signal: AbortSignal.timeout(45_000) }
        );
        if (dl.ok) {
          return new Uint8Array(await dl.arrayBuffer());
        }
      }
      return null;
    }
  } catch {}
  return null;
}

export async function generateGeminiStudioAiClip(params: {
  apiKey: string;
  prompt: string;
  progression?: string;
  aspect?: "16:9" | "9:16";
  durationSec?: number;
  model?: string;
  referenceImage?: { bytes: Uint8Array; mimeType: string } | null;
  fetchImpl?: typeof fetch;
  ffmpegRunner?: FfmpegRunner;
}): Promise<
  | {
      ok: true;
      videoBytes: Uint8Array;
      keyframePngBytes: Uint8Array | null;
      mode: "veo_native" | "gemini_cinematic_motion";
      modelUsed: string;
      durationSec: number;
    }
  | { ok: false; status: number; error: string; detail: string }
> {
  const check = validateBackgroundImagePrompt(params.prompt || "");
  if (!check.valid) {
    return {
      ok: false,
      status: 400,
      error: "zero_slop_policy_violation",
      detail:
        check.reason ||
        "AI video prompts must depict real-world scenes, environments, or visual metaphors — never fake app UI, dashboards, text, or logos.",
    };
  }

  const aspect: "16:9" | "9:16" = params.aspect === "9:16" ? "9:16" : "16:9";
  const durationSec = Math.max(3, Math.min(10, Number(params.durationSec) || 5));
  const width = aspect === "9:16" ? 1080 : 1920;
  const height = aspect === "9:16" ? 1920 : 1080;
  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const requestedModel = (params.model || "auto").trim();

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-gem-clip-"));
  try {
    const wantsVeo =
      requestedModel === "auto" ||
      requestedModel === "veo" ||
      requestedModel.startsWith("veo-");

    if (wantsVeo) {
      const veoCandidates: string[] = [];
      if (requestedModel.startsWith("veo-")) {
        veoCandidates.push(requestedModel);
      } else {
        const catalog = await fetchGeminiModelList(params.apiKey, fetchFn);
        for (const m of catalog) {
          if (
            m.name.startsWith("veo-") &&
            m.supportedGenerationMethods.includes("predictLongRunning")
          ) {
            veoCandidates.push(m.name);
          }
        }
      }

      for (const veoModel of veoCandidates) {
        const rawVeoBytes = await tryGenerateNativeVeoClip({
          apiKey: params.apiKey,
          veoModel,
          prompt: check.sanitizedPrompt,
          aspect,
          durationSec,
          referenceImage: params.referenceImage,
          fetchFn,
        });
        if (rawVeoBytes && rawVeoBytes.byteLength > 0) {
          const rawPath = path.join(tmpDir, "veo-raw.mp4");
          const normPath = path.join(tmpDir, "veo-norm.mp4");
          const kfPath = path.join(tmpDir, "mid.png");
          await fs.writeFile(rawPath, rawVeoBytes);

          const vfScale = `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=30,format=yuv420p`;
          const normOk = params.ffmpegRunner
            ? await params.ffmpegRunner(
                [
                  "-i",
                  rawPath,
                  "-vf",
                  vfScale,
                  "-c:v",
                  "libx264",
                  "-crf",
                  "18",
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
                  normPath,
                ])
              ).ok;

          const finalBytes =
            normOk && fsSync.existsSync(normPath)
              ? new Uint8Array(await fs.readFile(normPath))
              : rawVeoBytes;

          let kfBytes: Uint8Array | null = null;
          const kfRes = await runLocalFfmpeg([
            "-ss",
            String(Math.max(0.5, durationSec * 0.45)),
            "-i",
            normOk && fsSync.existsSync(normPath) ? normPath : rawPath,
            "-frames:v",
            "1",
            kfPath,
          ]);
          if (kfRes.ok && fsSync.existsSync(kfPath)) {
            kfBytes = new Uint8Array(await fs.readFile(kfPath));
          }
          return {
            ok: true,
            videoBytes: finalBytes,
            keyframePngBytes: kfBytes,
            mode: "veo_native",
            modelUsed: veoModel,
            durationSec,
          };
        }
      }
    }

    const imageModel =
      requestedModel &&
      requestedModel !== "auto" &&
      !requestedModel.startsWith("veo")
        ? requestedModel
        : "gemini-3.1-flash-image";

    const beat1Res = await generateGeminiStudioImage({
      apiKey: params.apiKey,
      prompt: check.sanitizedPrompt,
      aspect,
      model: imageModel,
      referenceImage: params.referenceImage,
      skipSlopCheck: true,
      fetchImpl: fetchFn,
    });
    if (!beat1Res.ok) {
      return beat1Res;
    }

    const progressionHint = params.progression?.trim()
      ? params.progression.trim()
      : "subtle natural movement, shift in expression and camera perspective 2 seconds later";

    const beat2Res = await generateGeminiStudioImage({
      apiKey: params.apiKey,
      prompt: `Exact same subject, wardrobe, environment, props, and color palette 2 seconds later: ${progressionHint}. Maintain strict visual continuity with the reference frame`,
      aspect,
      model: beat1Res.modelUsed,
      referenceImage: { bytes: beat1Res.bytes, mimeType: beat1Res.mimeType },
      skipSlopCheck: true,
      fetchImpl: fetchFn,
    });

    const beat1Path = path.join(tmpDir, "beat1.png");
    const beat2Path = path.join(tmpDir, "beat2.png");
    const outMp4Path = path.join(tmpDir, "cinematic.mp4");
    const midPngPath = path.join(tmpDir, "mid.png");

    await fs.writeFile(beat1Path, beat1Res.bytes);
    const hasBeat2 = beat2Res.ok && beat2Res.bytes.byteLength > 0;
    if (hasBeat2) {
      await fs.writeFile(beat2Path, beat2Res.bytes);
    }

    const xfadeDur = 0.65;
    const segDur = hasBeat2 ? Number(((durationSec + xfadeDur) / 2).toFixed(2)) : durationSec;
    const segFrames = Math.max(45, Math.round(segDur * 30));
    const superW = width * 2;
    const superH = height * 2;

    const ffArgs = hasBeat2
      ? [
          "-loop",
          "1",
          "-t",
          String(segDur),
          "-i",
          beat1Path,
          "-loop",
          "1",
          "-t",
          String(segDur),
          "-i",
          beat2Path,
          "-filter_complex",
          [
            `[0:v]scale=${superW}:${superH}:force_original_aspect_ratio=increase,crop=${superW}:${superH},zoompan=z='min(zoom+0.0009,1.10)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${segFrames}:s=${width}x${height}:fps=30,format=yuv420p[v0]`,
            `[1:v]scale=${superW}:${superH}:force_original_aspect_ratio=increase,crop=${superW}:${superH},zoompan=z='if(eq(on,1),1.09,max(1.01,zoom-0.0008))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${segFrames}:s=${width}x${height}:fps=30,format=yuv420p[v1]`,
            `[v0][v1]xfade=transition=fade:duration=${xfadeDur}:offset=${Number(
              (segDur - xfadeDur).toFixed(2)
            )},format=yuv420p[vout]`,
          ].join(";"),
          "-map",
          "[vout]",
          "-t",
          String(durationSec),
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
          outMp4Path,
        ]
      : [
          "-loop",
          "1",
          "-t",
          String(durationSec),
          "-i",
          beat1Path,
          "-vf",
          `scale=${superW}:${superH}:force_original_aspect_ratio=increase,crop=${superW}:${superH},zoompan=z='min(zoom+0.0009,1.10)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${Math.round(
            durationSec * 30
          )}:s=${width}x${height}:fps=30,format=yuv420p`,
          "-t",
          String(durationSec),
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
          outMp4Path,
        ];

    const encoded = params.ffmpegRunner
      ? await params.ffmpegRunner(ffArgs, outMp4Path)
      : (await runLocalFfmpeg(ffArgs)).ok;

    if (!encoded || !fsSync.existsSync(outMp4Path)) {
      return {
        ok: false,
        status: 500,
        error: "ffmpeg_encode_failed",
        detail: "Failed to encode cinematic motion MP4 clip via FFmpeg.",
      };
    }

    const videoBytes = new Uint8Array(await fs.readFile(outMp4Path));
    let kfBytes: Uint8Array | null = beat1Res.bytes;
    if (!params.ffmpegRunner) {
      const kfRes = await runLocalFfmpeg([
        "-ss",
        String(Math.max(0.4, durationSec * 0.5)),
        "-i",
        outMp4Path,
        "-frames:v",
        "1",
        midPngPath,
      ]);
      if (kfRes.ok && fsSync.existsSync(midPngPath)) {
        kfBytes = new Uint8Array(await fs.readFile(kfPathFallback(midPngPath, beat1Path)));
      }
    }

    return {
      ok: true,
      videoBytes,
      keyframePngBytes: kfBytes,
      mode: "gemini_cinematic_motion",
      modelUsed: beat1Res.modelUsed,
      durationSec,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

function kfPathFallback(primary: string, fallback: string): string {
  return fsSync.existsSync(primary) ? primary : fallback;
}
