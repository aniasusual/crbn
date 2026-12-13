export type GeminiStudioAspect =
  | "16:9"
  | "9:16"
  | "1:1"
  | "4:5"
  | "3:2"
  | "2:3"
  | "4:3"
  | "3:4";

export type GeminiMediaAction =
  | "models"
  | "image"
  | "bg-image"
  | "ai-clip"
  | "tts"
  | "music";

export type GeminiMediaQualityTier = "auto" | "fast" | "flash" | "pro" | "standard";

export type GeminiImageModelId =
  | "gemini-nano-banana-3"
  | "gemini-nano-banana-2.1"
  | "gemini-3.1-flash-image"
  | "gemini-3.1-flash-lite-image"
  | "gemini-3-pro-image"
  | "gemini-2.5-flash-image";

export type GeminiVideoModelId =
  | "gemini-omni-1.2-flash"
  | "gemini-omni-1.1-flash"
  | "gemini-omni-flash-preview";

export type GeminiTtsModelId =
  | "gemini-3.8-flash-tts"
  | "gemini-3.8-flash-lite-tts"
  | "gemini-3.1-flash-tts-preview"
  | "gemini-2.5-flash-preview-tts";

export type GeminiMusicModelId =
  | "lyria-3-clip-preview"
  | "lyria-3.5"
  | "lyria-3-pro-preview";

export type GeminiVoiceName = "Kore" | "Puck" | "Charon" | "Fenrir" | "Aoede";

export const VALID_GEMINI_ASPECTS: ReadonlySet<GeminiStudioAspect> = new Set([
  "16:9",
  "9:16",
  "1:1",
  "4:5",
  "3:2",
  "2:3",
  "4:3",
  "3:4",
]);

export const VALID_GEMINI_VOICES: Record<string, GeminiVoiceName> = {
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

export interface GeminiReferenceImageInput {
  bytes: Uint8Array;
  mimeType: string;
}

export interface GeminiStudioCapabilities {
  configured: boolean;
  keySource: "platform_gateway" | "explicit" | "none";
  video: {
    available: boolean;
    mode: "omni_native" | "veo_native" | "unavailable";
    veoModels: string[];
    omniModels?: string[];
    defaultModel: string | null;
    supportedDurationsSec: number[];
    keyframeModels: string[];
  };
  image: {
    available: boolean;
    models: string[];
    defaultModel: string;
    maxReferenceImages: number;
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
  veoStandardPerSec: 0.35,
  veoFastPerSec: 0.15,
  omniFlashPerSec: 0.15,
  cinematicClipFlash: 0.08,
  cinematicClipPro: 0.16,
  imageFlash: 0.04,
  imagePro: 0.08,
  ttsClip: 0.015,
  musicClip: 0.04,
} as const;

export const MAX_GEMINI_REFERENCE_IMAGES = 14;
const INTERACTIONS_API_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const INTERACTIONS_API_REVISION = "2026-05-20";

/**
 * Private server-side vault for the platform master Gemini key inside `crbn-gateway`.
 * Immediately scrubs `CRBN_PLATFORM_GEMINI_API_KEY` out of `process.env` once read so
 * child processes, debug dumps, or accidental env serialization can never observe it.
 */
let capturedPlatformGeminiApiKey: string | null = null;

export function consumePlatformGeminiApiKeyFromEnv(): string | null {
  const raw = process.env.CRBN_PLATFORM_GEMINI_API_KEY?.trim();
  if (raw) {
    capturedPlatformGeminiApiKey = raw;
  }
  if ("CRBN_PLATFORM_GEMINI_API_KEY" in process.env) {
    delete process.env.CRBN_PLATFORM_GEMINI_API_KEY;
  }
  return capturedPlatformGeminiApiKey;
}

export function scrubGoogleApiSecrets(raw: string, explicitKey?: string | null): string {
  let out = String(raw || "");
  if (!out) return out;

  const keysToScrub = [explicitKey, capturedPlatformGeminiApiKey].filter(
    (k): k is string => typeof k === "string" && k.trim().length >= 6
  );
  for (const secret of keysToScrub) {
    const trimmed = secret.trim();
    if (out.includes(trimmed)) {
      out = out.split(trimmed).join("[REDACTED_PLATFORM_KEY]");
    }
    const encoded = encodeURIComponent(trimmed);
    if (encoded !== trimmed && out.includes(encoded)) {
      out = out.split(encoded).join("[REDACTED_PLATFORM_KEY]");
    }
  }

  out = out.replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED_PLATFORM_KEY]");
  out = out.replace(/([?&]key=)[^&\s"']+/gi, "$1[REDACTED_PLATFORM_KEY]");
  out = out.replace(/(x-goog-api-key\s*[:=]\s*)[^\s"',;]+/gi, "$1[REDACTED_PLATFORM_KEY]");
  return out;
}

export function validateMediaPromptText(prompt: string): {
  valid: boolean;
  reason?: string;
  sanitizedPrompt: string;
} {
  const clean = String(prompt || "").trim();
  if (!clean) {
    return {
      valid: false,
      reason: "Media generation prompt cannot be empty.",
      sanitizedPrompt: "",
    };
  }
  return {
    valid: true,
    sanitizedPrompt: clean,
  };
}

export function normalizeGeminiAspect(
  aspect?: string | null,
  size?: string | null,
  fallback: GeminiStudioAspect = "16:9"
): GeminiStudioAspect {
  const trimmed = (aspect || "").trim() as GeminiStudioAspect;
  if (VALID_GEMINI_ASPECTS.has(trimmed)) {
    return trimmed;
  }
  if (size === "1024x1536" || size === "1080x1920") return "9:16";
  if (size === "1536x1024" || size === "1920x1080") return "16:9";
  if (size === "1080x1350") return "4:5";
  if (size === "1024x1024" || size === "1080x1080") return "1:1";
  return fallback;
}

/**
 * - Gemini Omni 1.2 Flash (`gemini-omni-*`) accepts any integer duration in [3..15] seconds
 *   ([3..10] seconds when both first and last frames are supplied for interpolation).
 * - Veo 3.1 (`veo-3.1*`) strictly accepts 4, 6, or 8 seconds.
 * - Legacy explicit `veo-2.*` / `veo-3.0*` models allow integer seconds in [4..8].
 */
export function snapVeoDurationSeconds(
  rawDurationSec?: number | null,
  modelHint?: string | null,
  hasTwoFrameInterpolation = false
): number {
  const hint = (modelHint || "").trim().toLowerCase();
  const n = Number(rawDurationSec);

  if (hint.startsWith("gemini-omni-")) {
    const maxSec = hasTwoFrameInterpolation ? 10 : 15;
    if (!Number.isFinite(n) || n <= 0) return 5;
    return Math.max(3, Math.min(maxSec, Math.round(n)));
  }

  const isLegacyVeo = hint.startsWith("veo-2.") || hint.startsWith("veo-3.0");
  if (isLegacyVeo) {
    if (!Number.isFinite(n) || n <= 0) return 5;
    return Math.max(4, Math.min(8, Math.round(n)));
  }
  if (!Number.isFinite(n) || n <= 0) return 6;
  if (n < 5) return 4;
  if (n < 7) return 6;
  return 8;
}

export function rankVeoModelCandidates(
  catalogVideoModels: readonly string[],
  options?: { requestedModel?: string | null; quality?: GeminiMediaQualityTier | string | null }
): string[] {
  const requested = (options?.requestedModel || "").trim();
  const quality = (options?.quality || "auto").trim().toLowerCase();
  const preferPro = quality === "pro" || quality === "standard";

  const scoreModel = (id: string): number => {
    const lower = id.toLowerCase();
    if (lower === "gemini-omni-1.2-flash") return 115;
    if (lower.startsWith("gemini-omni-") && !lower.includes("1.1") && !lower.includes("preview")) {
      return 112;
    }
    if (lower === "gemini-omni-flash-preview") return 105;
    if (lower === "gemini-omni-1.1-flash") return 102;

    const is31 = lower.startsWith("veo-3.1");
    const is30 = lower.startsWith("veo-3.0");
    const isFast = lower.includes("fast");
    const isLite = lower.includes("lite");

    if (preferPro) {
      if (is31 && !isFast && !isLite) return 100;
      if (is31 && isFast) return 85;
      if (is31 && isLite) return 75;
      if (is30 && !isFast) return 65;
      if (is30 && isFast) return 55;
      return 40;
    }

    if (is31 && isFast) return 100;
    if (is31 && isLite) return 92;
    if (is31 && !isFast && !isLite) return 85;
    if (is30 && isFast) return 70;
    if (is30) return 60;
    return 40;
  };

  const sortedCatalog = [...catalogVideoModels].sort((a, b) => {
    const diff = scoreModel(b) - scoreModel(a);
    return diff !== 0 ? diff : a.localeCompare(b);
  });

  const isExplicitVideoId =
    requested &&
    (requested.startsWith("veo-") || requested.startsWith("gemini-omni-"));
  const ordered = isExplicitVideoId ? [requested, ...sortedCatalog] : sortedCatalog;

  return Array.from(new Set(ordered));
}

export function estimateGeminiStudioCostUsd(params: {
  action: GeminiMediaAction;
  model?: string;
  quality?: string;
  durationSec?: number;
}): number {
  const model = (params.model || "").toLowerCase();
  const quality = (params.quality || "").toLowerCase();
  switch (params.action) {
    case "models":
      return 0;
    case "tts":
      return GEMINI_STUDIO_RATES_USD.ttsClip;
    case "music":
      return GEMINI_STUDIO_RATES_USD.musicClip;
    case "image":
    case "bg-image":
      return model.includes("pro") || quality === "pro"
        ? GEMINI_STUDIO_RATES_USD.imagePro
        : GEMINI_STUDIO_RATES_USD.imageFlash;
    case "ai-clip": {
      if (model.startsWith("gemini-omni-")) {
        const dur = snapVeoDurationSeconds(params.durationSec, model);
        return Number((dur * GEMINI_STUDIO_RATES_USD.omniFlashPerSec).toFixed(3));
      }
      const hasExplicitLegacy = model.startsWith("veo-2.") || model.startsWith("veo-3.0");
      const dur = hasExplicitLegacy
        ? Math.max(3, Math.min(10, Number(params.durationSec) || 5))
        : snapVeoDurationSeconds(params.durationSec, model || undefined);
      const isFast =
        model.includes("fast") ||
        model.includes("lite") ||
        (!model && quality === "fast");
      const rate = isFast
        ? GEMINI_STUDIO_RATES_USD.veoFastPerSec
        : GEMINI_STUDIO_RATES_USD.veoStandardPerSec;
      return Number((dur * rate).toFixed(3));
    }
    default:
      return 0.04;
  }
}

export interface RawGeminiModelEntry {
  name: string;
  supportedGenerationMethods: string[];
}

export async function fetchGeminiModelList(
  apiKey: string,
  fetchFn: typeof fetch = globalThis.fetch
): Promise<RawGeminiModelEntry[]> {
  const collected: RawGeminiModelEntry[] = [];
  let pageToken = "";
  try {
    for (let page = 0; page < 4; page++) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200${
        pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""
      }`;
      const res = await fetchFn(url, {
        headers: { "x-goog-api-key": apiKey },
        signal: AbortSignal.timeout(12_000),
      });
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

export function buildEmptyGeminiStudioCapabilities(
  keySource: GeminiStudioCapabilities["keySource"] = "none"
): GeminiStudioCapabilities {
  return {
    configured: false,
    keySource,
    video: {
      available: false,
      mode: "unavailable",
      veoModels: [],
      omniModels: [],
      defaultModel: null,
      supportedDurationsSec: [3, 4, 5, 6, 8, 10, 15],
      keyframeModels: [],
    },
    image: {
      available: false,
      models: [],
      defaultModel: "gemini-nano-banana-3",
      maxReferenceImages: MAX_GEMINI_REFERENCE_IMAGES,
    },
    tts: {
      available: false,
      models: [],
      defaultModel: "gemini-3.8-flash-tts",
      voices: ["Kore", "Puck", "Charon", "Fenrir", "Aoede"],
    },
    music: {
      available: false,
      models: [],
      defaultModel: "lyria-3-clip-preview",
    },
  };
}

export async function inspectPlatformGeminiCapabilities(options: {
  apiKey: string | null;
  keySource?: GeminiStudioCapabilities["keySource"];
  fetchImpl?: typeof fetch;
}): Promise<GeminiStudioCapabilities> {
  const apiKey = options.apiKey?.trim() || null;
  if (!apiKey) {
    return buildEmptyGeminiStudioCapabilities("none");
  }

  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const catalog = await fetchGeminiModelList(apiKey, fetchFn);
  const byName = new Set(catalog.map((m) => m.name));

  const rawOmniModels = catalog
    .filter(
      (m) =>
        m.name.startsWith("gemini-omni-") &&
        m.supportedGenerationMethods.includes("generateContent")
    )
    .map((m) => m.name);

  const rawVeoModels = catalog
    .filter(
      (m) =>
        m.name.startsWith("veo-") &&
        m.supportedGenerationMethods.includes("predictLongRunning")
    )
    .map((m) => m.name);

  const allVideoModels = rankVeoModelCandidates([...rawOmniModels, ...rawVeoModels]);
  const omniModels = rankVeoModelCandidates(rawOmniModels);
  const veoModels = rankVeoModelCandidates(rawVeoModels);

  const preferredImageModels: GeminiImageModelId[] = [
    "gemini-nano-banana-3",
    "gemini-nano-banana-2.1",
    "gemini-3.1-flash-image",
    "gemini-3-pro-image",
    "gemini-3.1-flash-lite-image",
    "gemini-2.5-flash-image",
  ];
  const imageModels =
    byName.size > 0
      ? preferredImageModels.filter((id) => byName.has(id))
      : [...preferredImageModels];

  const preferredTtsModels: GeminiTtsModelId[] = [
    "gemini-3.8-flash-tts",
    "gemini-3.8-flash-lite-tts",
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
    omniModels.length > 0
      ? "omni_native"
      : veoModels.length > 0
      ? "veo_native"
      : "unavailable";

  return {
    configured: true,
    keySource: options.keySource ?? "platform_gateway",
    video: {
      available: allVideoModels.length > 0,
      mode: videoMode,
      veoModels: allVideoModels,
      omniModels,
      defaultModel: allVideoModels[0] || null,
      supportedDurationsSec: omniModels.length > 0 ? [3, 4, 5, 6, 8, 10, 12, 15] : [4, 6, 8],
      keyframeModels: imageModels,
    },
    image: {
      available: imageModels.length > 0,
      models: imageModels,
      defaultModel: imageModels[0] || "gemini-nano-banana-3",
      maxReferenceImages: MAX_GEMINI_REFERENCE_IMAGES,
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

interface InteractionsContentBlock {
  type?: string;
  mime_type?: string;
  mimeType?: string;
  data?: string;
  uri?: string;
  text?: string;
}

interface InteractionsStep {
  type?: string;
  content?: InteractionsContentBlock[];
}

interface InteractionsApiResponse {
  id?: string;
  status?: string;
  error?: { code?: number; message?: string };
  steps?: InteractionsStep[];
  output_image?: { data?: string; mime_type?: string };
  output_audio?: { data?: string; mime_type?: string };
  output_video?: { data?: string; mime_type?: string; uri?: string };
}

function extractInteractionMediaBlock(
  payload: InteractionsApiResponse,
  expectedType: "image" | "audio" | "video"
): { base64?: string; uri?: string; mimeType?: string } | null {
  const steps = Array.isArray(payload.steps) ? payload.steps : [];
  for (let s = steps.length - 1; s >= 0; s--) {
    const step = steps[s];
    if (!step || (step.type && step.type !== "model_output")) continue;
    const content = Array.isArray(step.content) ? step.content : [];
    for (let c = content.length - 1; c >= 0; c--) {
      const item = content[c];
      if (!item || item.type !== expectedType) continue;
      const mimeType = item.mime_type || item.mimeType;
      if (typeof item.data === "string" && item.data.length > 0) {
        return { base64: item.data, mimeType };
      }
      if (typeof item.uri === "string" && item.uri.length > 0) {
        return { uri: item.uri, mimeType };
      }
    }
  }
  const direct =
    expectedType === "image"
      ? payload.output_image
      : expectedType === "audio"
      ? payload.output_audio
      : payload.output_video;
  if (direct && typeof direct.data === "string" && direct.data.length > 0) {
    return { base64: direct.data, mimeType: direct.mime_type };
  }
  if (
    expectedType === "video" &&
    payload.output_video &&
    typeof payload.output_video.uri === "string" &&
    payload.output_video.uri.length > 0
  ) {
    return { uri: payload.output_video.uri, mimeType: payload.output_video.mime_type };
  }
  return null;
}

async function callGeminiInteractionsEndpoint(params: {
  apiKey: string;
  body: Record<string, unknown>;
  expectedType: "image" | "audio" | "video";
  timeoutMs: number;
  fetchFn: typeof fetch;
}): Promise<
  | { ok: true; bytes: Uint8Array; mimeType: string }
  | { ok: false; status: number; detail: string }
> {
  try {
    const res = await params.fetchFn(INTERACTIONS_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Api-Revision": INTERACTIONS_API_REVISION,
        "x-goog-api-key": params.apiKey,
      },
      body: JSON.stringify(params.body),
      signal: AbortSignal.timeout(params.timeoutMs),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => `HTTP ${res.status}`);
      return {
        ok: false,
        status: res.status,
        detail: scrubGoogleApiSecrets(errText, params.apiKey).slice(0, 600),
      };
    }

    let payload = (await res.json()) as InteractionsApiResponse;

    // Poll if interaction started asynchronously (`in_progress` / `queued` / `processing`)
    if (
      payload.id &&
      (payload.status === "in_progress" ||
        payload.status === "queued" ||
        payload.status === "processing")
    ) {
      const deadline = Date.now() + params.timeoutMs;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 3_000));
        const pollRes = await params.fetchFn(
          `${INTERACTIONS_API_URL}/${encodeURIComponent(payload.id)}`,
          {
            headers: {
              "Api-Revision": INTERACTIONS_API_REVISION,
              "x-goog-api-key": params.apiKey,
            },
            signal: AbortSignal.timeout(20_000),
          }
        );
        if (!pollRes.ok) {
          if (pollRes.status >= 500 || pollRes.status === 429) continue;
          const pollErr = await pollRes.text().catch(() => `HTTP ${pollRes.status}`);
          return {
            ok: false,
            status: pollRes.status,
            detail: scrubGoogleApiSecrets(pollErr, params.apiKey).slice(0, 600),
          };
        }
        payload = (await pollRes.json()) as InteractionsApiResponse;
        if (
          payload.status !== "in_progress" &&
          payload.status !== "queued" &&
          payload.status !== "processing"
        ) {
          break;
        }
      }
    }

    if (payload.error || payload.status === "failed") {
      return {
        ok: false,
        status:
          payload.error?.code && payload.error.code >= 400 ? payload.error.code : 502,
        detail: scrubGoogleApiSecrets(
          payload.error?.message || "Gemini Interactions generation failed.",
          params.apiKey
        ),
      };
    }

    const media = extractInteractionMediaBlock(payload, params.expectedType);
    if (media?.base64) {
      const defaultMime =
        params.expectedType === "video"
          ? "video/mp4"
          : params.expectedType === "image"
          ? "image/png"
          : "audio/wav";
      return {
        ok: true,
        bytes: new Uint8Array(Buffer.from(media.base64, "base64")),
        mimeType: media.mimeType || defaultMime,
      };
    }
    if (media?.uri) {
      const cleanUri = media.uri.replace(/([?&]key=)[^&]+/gi, "");
      const dl = await params.fetchFn(cleanUri || media.uri, {
        headers: { "x-goog-api-key": params.apiKey },
        signal: AbortSignal.timeout(60_000),
      });
      if (dl.ok) {
        return {
          ok: true,
          bytes: new Uint8Array(await dl.arrayBuffer()),
          mimeType:
            media.mimeType ||
            dl.headers.get("content-type") ||
            (params.expectedType === "video" ? "video/mp4" : "application/octet-stream"),
        };
      }
      return {
        ok: false,
        status: dl.status,
        detail: `Failed to download media URI (HTTP ${dl.status}).`,
      };
    }

    return {
      ok: false,
      status: 502,
      detail: `Gemini Interactions returned no ${params.expectedType} block.`,
    };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      detail: scrubGoogleApiSecrets(
        err instanceof Error ? err.message : String(err),
        params.apiKey
      ).slice(0, 600),
    };
  }
}

export async function generatePlatformGeminiImageRaw(params: {
  apiKey: string;
  prompt: string;
  mode?: "image" | "bg-image";
  aspect?: string;
  size?: string;
  quality?: GeminiMediaQualityTier | string;
  transparent?: boolean;
  model?: string;
  referenceImages?: GeminiReferenceImageInput[];
  skipSlopCheck?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; bytes: Uint8Array; mimeType: string; modelUsed: string }
  | { ok: false; status: number; error: string; detail: string }
> {
  const check = params.skipSlopCheck
    ? {
        valid: Boolean(params.prompt?.trim()),
        reason: "",
        sanitizedPrompt: (params.prompt || "").trim(),
      }
    : validateMediaPromptText(params.prompt || "");
  if (!check.valid) {
    return {
      ok: false,
      status: 400,
      error: "invalid_media_prompt",
      detail: check.reason || "Image generation prompt cannot be empty.",
    };
  }

  const refs = (params.referenceImages || []).filter((r) => r?.bytes?.byteLength > 0);
  if (refs.length > MAX_GEMINI_REFERENCE_IMAGES) {
    return {
      ok: false,
      status: 400,
      error: "too_many_reference_images",
      detail: `Gemini Image accepts at most ${MAX_GEMINI_REFERENCE_IMAGES} reference images per request (received ${refs.length}).`,
    };
  }

  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const aspect = normalizeGeminiAspect(
    params.aspect,
    params.size,
    params.mode === "image" ? "1:1" : "16:9"
  );

  const requested = params.model?.trim();
  const preferPro = (params.quality || "").trim().toLowerCase() === "pro";
  const defaultOrder: GeminiImageModelId[] = preferPro
    ? [
        "gemini-nano-banana-3",
        "gemini-3-pro-image",
        "gemini-nano-banana-2.1",
        "gemini-3.1-flash-image",
        "gemini-2.5-flash-image",
      ]
    : [
        "gemini-nano-banana-3",
        "gemini-3.1-flash-image",
        "gemini-nano-banana-2.1",
        "gemini-3-pro-image",
        "gemini-2.5-flash-image",
      ];

  const candidates = Array.from(
    new Set([
      ...(requested && !requested.startsWith("veo") && !requested.startsWith("gemini-omni-")
        ? [requested]
        : []),
      ...defaultOrder,
    ])
  );

  const effectivePrompt =
    params.mode === "image"
      ? check.sanitizedPrompt
      : `${check.sanitizedPrompt}. Pure photography or illustration, natural lighting, strictly NO text, NO words, NO letters, NO watermarks, NO software screens or UI.`;

  let lastDetail = "Gemini image generation failed";
  let lastStatus = 502;

  for (const modelId of candidates) {
    // 1. Try modern v1beta/interactions first on Nano Banana 3 / 2.1 models
    if (modelId.includes("nano-banana")) {
      const inputItems: Array<Record<string, unknown>> = [
        { type: "text", text: effectivePrompt },
        ...refs.map((ref) => ({
          type: "image",
          mime_type: ref.mimeType || "image/png",
          data: Buffer.from(ref.bytes).toString("base64"),
        })),
      ];
      const interRes = await callGeminiInteractionsEndpoint({
        apiKey: params.apiKey,
        expectedType: "image",
        timeoutMs: 60_000,
        fetchFn,
        body: {
          model: modelId,
          input: inputItems,
          response_format: {
            type: "image",
            mime_type: "image/png",
            aspect_ratio: aspect,
            ...(params.transparent ? { background: "transparent" } : {}),
          },
        },
      });
      if (interRes.ok) {
        return {
          ok: true,
          bytes: interRes.bytes,
          mimeType: interRes.mimeType,
          modelUsed: modelId,
        };
      }
      lastStatus = interRes.status;
      lastDetail = interRes.detail;
      if (interRes.status !== 404 && interRes.status !== 429 && interRes.status < 500) {
        break;
      }
      continue;
    }

    // 2. Standard :generateContent path for gemini-3.1-flash-image / gemini-3-pro-image / gemini-2.5-flash-image
    const parts: Array<Record<string, unknown>> = [];
    for (const ref of refs) {
      parts.push({
        inlineData: {
          mimeType: ref.mimeType || "image/png",
          data: Buffer.from(ref.bytes).toString("base64"),
        },
      });
    }
    parts.push({ text: effectivePrompt });

    try {
      const res = await fetchFn(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
          modelId
        )}:generateContent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": params.apiKey,
          },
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
        return {
          ok: true,
          bytes: new Uint8Array(Buffer.from(imgPart.inlineData.data, "base64")),
          mimeType: imgPart.inlineData.mimeType || "image/png",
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
    detail: scrubGoogleApiSecrets(lastDetail, params.apiKey).slice(0, 600),
  };
}

export async function generatePlatformGeminiTtsRaw(params: {
  apiKey: string;
  text: string;
  voice?: string;
  model?: string;
  fetchImpl?: typeof fetch;
}): Promise<
  | {
      ok: true;
      bytes: Uint8Array;
      mimeType: string;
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
      "gemini-3.8-flash-lite-tts",
      "gemini-3.1-flash-tts-preview",
      "gemini-2.5-flash-preview-tts",
    ])
  );

  let lastDetail = "Gemini TTS generation failed";
  let lastStatus = 502;

  for (const modelId of candidates) {
    // 1. Gemini 3.8+ TTS models use POST /v1beta/interactions (fall back to :generateContent if 404/unsupported)
    if (modelId.startsWith("gemini-3.8-")) {
      const interRes = await callGeminiInteractionsEndpoint({
        apiKey: params.apiKey,
        expectedType: "audio",
        timeoutMs: 45_000,
        fetchFn,
        body: {
          model: modelId,
          input: [
            {
              type: "user_input",
              content: [{ type: "text", text: cleanText.slice(0, 4000) }],
            },
          ],
          response_format: { type: "audio" },
          generation_config: {
            speech_config: [{ voice: voiceUsed }],
          },
        },
      });
      if (interRes.ok) {
        return {
          ok: true,
          bytes: interRes.bytes,
          mimeType: interRes.mimeType,
          modelUsed: modelId,
          voiceUsed,
        };
      }
      lastStatus = interRes.status;
      lastDetail = interRes.detail;
      // Also try :generateContent in case a custom proxy or mock implements :generateContent for 3.8
    }

    try {
      const res = await fetchFn(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
          modelId
        )}:generateContent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": params.apiKey,
          },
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
        return {
          ok: true,
          bytes: new Uint8Array(Buffer.from(audPart.inlineData.data, "base64")),
          mimeType: audPart.inlineData.mimeType || "audio/wav",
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
    detail: scrubGoogleApiSecrets(lastDetail, params.apiKey).slice(0, 600),
  };
}

export async function generatePlatformGeminiMusicRaw(params: {
  apiKey: string;
  prompt: string;
  model?: string;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; bytes: Uint8Array; mimeType: string; modelUsed: string }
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
    // 1. Lyria 3 / 3.5 runs natively on POST /v1beta/interactions (returns 44.1kHz stereo MP3)
    const interRes = await callGeminiInteractionsEndpoint({
      apiKey: params.apiKey,
      expectedType: "audio",
      timeoutMs: 90_000,
      fetchFn,
      body: {
        model: modelId,
        input: musicPrompt,
      },
    });
    if (interRes.ok) {
      return {
        ok: true,
        bytes: interRes.bytes,
        mimeType: interRes.mimeType || "audio/mpeg",
        modelUsed: modelId,
      };
    }
    lastStatus = interRes.status;
    lastDetail = interRes.detail;

    // 2. Fallback to :generateContent if a mock or legacy proxy implements :generateContent
    if (interRes.status === 404 || interRes.status === 400) {
      try {
        const res = await fetchFn(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
            modelId
          )}:generateContent`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": params.apiKey,
            },
            body: JSON.stringify({
              contents: [{ parts: [{ text: musicPrompt }] }],
              generationConfig: { responseModalities: ["AUDIO"] },
            }),
            signal: AbortSignal.timeout(60_000),
          }
        );
        if (res.ok) {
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
            return {
              ok: true,
              bytes: new Uint8Array(Buffer.from(audPart.inlineData.data, "base64")),
              mimeType: audPart.inlineData.mimeType || "audio/mpeg",
              modelUsed: modelId,
            };
          }
        } else {
          lastStatus = res.status;
          lastDetail = await res.text().catch(() => `HTTP ${res.status}`);
        }
      } catch (err) {
        lastDetail = err instanceof Error ? err.message : String(err);
      }
    }

    if (lastStatus === 404 || lastStatus === 429 || lastStatus >= 500) continue;
    break;
  }

  return {
    ok: false,
    status: lastStatus >= 400 ? lastStatus : 502,
    error: "upstream_music_error",
    detail: scrubGoogleApiSecrets(lastDetail, params.apiKey).slice(0, 600),
  };
}

async function tryGenerateGeminiOmniClip(params: {
  apiKey: string;
  omniModel: string;
  prompt: string;
  progression?: string;
  aspect: "16:9" | "9:16";
  durationSec?: number;
  referenceImage?: GeminiReferenceImageInput | null;
  lastFrameImage?: GeminiReferenceImageInput | null;
  fetchFn: typeof fetch;
}): Promise<
  | { ok: true; bytes: Uint8Array; durationSec: number }
  | { ok: false; status: number; detail: string }
> {
  const hasTwoFrames = Boolean(
    params.referenceImage?.bytes?.byteLength && params.lastFrameImage?.bytes?.byteLength
  );
  const effectiveDurationSec = snapVeoDurationSeconds(
    params.durationSec,
    params.omniModel,
    hasTwoFrames
  );
  const progressionClause = params.progression?.trim()
    ? ` Camera/scene progression: ${params.progression.trim()}.`
    : "";
  const fullPrompt = `${params.prompt}.${progressionClause} Continuous smooth shot, natural motion, strictly no UI screens or software interfaces.`;

  const inputBlocks: Array<Record<string, unknown>> = [];
  if (params.referenceImage?.bytes?.byteLength) {
    inputBlocks.push({
      type: "image",
      data: Buffer.from(params.referenceImage.bytes).toString("base64"),
      mime_type: params.referenceImage.mimeType || "image/png",
    });
  }
  if (params.lastFrameImage?.bytes?.byteLength) {
    inputBlocks.push({
      type: "image",
      data: Buffer.from(params.lastFrameImage.bytes).toString("base64"),
      mime_type: params.lastFrameImage.mimeType || "image/png",
    });
  }
  inputBlocks.push({ type: "text", text: fullPrompt });

  const interRes = await callGeminiInteractionsEndpoint({
    apiKey: params.apiKey,
    expectedType: "video",
    timeoutMs: 210_000,
    fetchFn: params.fetchFn,
    body: {
      model: params.omniModel,
      input: inputBlocks.length === 1 ? fullPrompt : inputBlocks,
      response_format: {
        type: "video",
        aspect_ratio: params.aspect,
        duration: `${effectiveDurationSec}s`,
      },
    },
  });

  if (!interRes.ok) {
    return interRes;
  }
  return {
    ok: true,
    bytes: interRes.bytes,
    durationSec: effectiveDurationSec,
  };
}

async function tryPollNativeVeoClip(params: {
  apiKey: string;
  veoModel: string;
  prompt: string;
  progression?: string;
  aspect: "16:9" | "9:16";
  durationSec: number;
  referenceImage?: GeminiReferenceImageInput | null;
  lastFrameImage?: GeminiReferenceImageInput | null;
  fetchFn: typeof fetch;
}): Promise<
  | { ok: true; bytes: Uint8Array; durationSec: number }
  | { ok: false; status: number; detail: string }
> {
  const effectiveDurationSec = snapVeoDurationSeconds(params.durationSec, params.veoModel);
  try {
    const progressionClause = params.progression?.trim()
      ? ` Camera/scene progression: ${params.progression.trim()}.`
      : "";
    const instance: Record<string, unknown> = {
      prompt: `${params.prompt}.${progressionClause} Natural motion, strictly no text, no UI screens, no logos.`,
    };
    if (params.referenceImage?.bytes?.byteLength) {
      instance.image = {
        bytesBase64Encoded: Buffer.from(params.referenceImage.bytes).toString("base64"),
        mimeType: params.referenceImage.mimeType || "image/png",
      };
    }
    const parameters: Record<string, unknown> = {
      aspectRatio: params.aspect,
      durationSeconds: effectiveDurationSec,
    };
    if (params.lastFrameImage?.bytes?.byteLength) {
      parameters.lastFrame = {
        bytesBase64Encoded: Buffer.from(params.lastFrameImage.bytes).toString("base64"),
        mimeType: params.lastFrameImage.mimeType || "image/png",
      };
    }

    const startRes = await params.fetchFn(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        params.veoModel
      )}:predictLongRunning`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": params.apiKey,
        },
        body: JSON.stringify({
          instances: [instance],
          parameters,
        }),
        signal: AbortSignal.timeout(30_000),
      }
    );
    if (!startRes.ok) {
      const errText = await startRes.text().catch(() => `HTTP ${startRes.status}`);
      return {
        ok: false,
        status: startRes.status,
        detail: scrubGoogleApiSecrets(errText, params.apiKey).slice(0, 600),
      };
    }
    const startJson = (await startRes.json()) as { name?: string };
    const opName = startJson.name;
    if (!opName) {
      return {
        ok: false,
        status: 502,
        detail: `Veo model '${params.veoModel}' returned no operation name.`,
      };
    }

    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 3_000));
      const pollRes = await params.fetchFn(
        `https://generativelanguage.googleapis.com/v1beta/${opName.replace(/^\/+/, "")}`,
        {
          headers: { "x-goog-api-key": params.apiKey },
          signal: AbortSignal.timeout(15_000),
        }
      );
      if (!pollRes.ok) {
        if (pollRes.status >= 500 || pollRes.status === 429) continue;
        const pollErr = await pollRes.text().catch(() => `HTTP ${pollRes.status}`);
        return {
          ok: false,
          status: pollRes.status,
          detail: scrubGoogleApiSecrets(pollErr, params.apiKey).slice(0, 600),
        };
      }
      const pollJson = (await pollRes.json()) as {
        done?: boolean;
        error?: { code?: number; message?: string };
        response?: {
          generateVideoResponse?: {
            generatedSamples?: Array<{
              video?: { uri?: string; bytesBase64Encoded?: string };
            }>;
          };
        };
      };
      if (!pollJson.done) continue;
      if (pollJson.error) {
        return {
          ok: false,
          status: pollJson.error.code && pollJson.error.code >= 400 ? pollJson.error.code : 502,
          detail: scrubGoogleApiSecrets(
            pollJson.error.message || "Veo video generation operation failed.",
            params.apiKey
          ),
        };
      }
      const vid = pollJson.response?.generateVideoResponse?.generatedSamples?.[0]?.video;
      if (vid?.bytesBase64Encoded) {
        return {
          ok: true,
          bytes: new Uint8Array(Buffer.from(vid.bytesBase64Encoded, "base64")),
          durationSec: effectiveDurationSec,
        };
      }
      if (vid?.uri) {
        const cleanUri = vid.uri.replace(/([?&]key=)[^&]+/gi, "");
        const dl = await params.fetchFn(cleanUri || vid.uri, {
          headers: { "x-goog-api-key": params.apiKey },
          signal: AbortSignal.timeout(45_000),
        });
        if (dl.ok) {
          return {
            ok: true,
            bytes: new Uint8Array(await dl.arrayBuffer()),
            durationSec: effectiveDurationSec,
          };
        }
        return {
          ok: false,
          status: dl.status,
          detail: `Failed to download generated Veo clip (HTTP ${dl.status}).`,
        };
      }
      return {
        ok: false,
        status: 502,
        detail: `Veo model '${params.veoModel}' completed without returning video bytes.`,
      };
    }
    return {
      ok: false,
      status: 504,
      detail: `Veo model '${params.veoModel}' timed out after 180s.`,
    };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      detail: scrubGoogleApiSecrets(
        err instanceof Error ? err.message : String(err),
        params.apiKey
      ),
    };
  }
}

export async function generatePlatformGeminiVeoRaw(params: {
  apiKey: string;
  prompt: string;
  progression?: string;
  aspect?: string;
  durationSec?: number;
  quality?: GeminiMediaQualityTier | string;
  model?: string;
  referenceImage?: GeminiReferenceImageInput | null;
  lastFrameImage?: GeminiReferenceImageInput | null;
  fetchImpl?: typeof fetch;
}): Promise<
  | {
      ok: true;
      videoBytes: Uint8Array;
      mode: "omni_native" | "veo_native";
      modelUsed: string;
      durationSec: number;
    }
  | { ok: false; status: number; error: string; detail: string }
> {
  const check = validateMediaPromptText(params.prompt || "");
  if (!check.valid) {
    return {
      ok: false,
      status: 400,
      error: "invalid_media_prompt",
      detail: check.reason || "Video generation prompt cannot be empty.",
    };
  }

  const aspect: "16:9" | "9:16" = params.aspect === "9:16" ? "9:16" : "16:9";
  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const requestedModel = (params.model || "auto").trim();
  const normalizedReq =
    requestedModel === "omni" ? "gemini-omni-1.2-flash" : requestedModel;

  if (
    normalizedReq &&
    normalizedReq !== "auto" &&
    normalizedReq !== "veo" &&
    !normalizedReq.startsWith("veo-") &&
    !normalizedReq.startsWith("gemini-omni-")
  ) {
    return {
      ok: false,
      status: 400,
      error: "invalid_video_model",
      detail: `Model '${requestedModel}' is not a video generation model. Use 'gemini-omni-1.2-flash' or 'veo-*' for AI video clips, or use 'image' / 'bg_image' if you want a static image.`,
    };
  }

  let catalogVideoModels: string[] = [];
  const isExplicitSingle =
    normalizedReq.startsWith("veo-") || normalizedReq.startsWith("gemini-omni-");
  if (!isExplicitSingle) {
    const catalog = await fetchGeminiModelList(params.apiKey, fetchFn);
    catalogVideoModels = catalog
      .filter(
        (m) =>
          (m.name.startsWith("gemini-omni-") &&
            m.supportedGenerationMethods.includes("generateContent") &&
            normalizedReq !== "veo") ||
          (m.name.startsWith("veo-") &&
            m.supportedGenerationMethods.includes("predictLongRunning"))
      )
      .map((m) => m.name);
  }

  const videoCandidates = rankVeoModelCandidates(catalogVideoModels, {
    requestedModel: isExplicitSingle ? normalizedReq : null,
    quality: params.quality,
  });

  if (videoCandidates.length === 0) {
    return {
      ok: false,
      status: 503,
      error: "veo_model_unavailable",
      detail:
        "No Gemini Omni Flash or Veo video generation model is enabled on the platform Gemini API key.",
    };
  }

  let lastStatus = 502;
  let lastDetail = "Gemini video generation failed.";

  for (const candidateModel of videoCandidates) {
    if (candidateModel.startsWith("gemini-omni-")) {
      const omniRes = await tryGenerateGeminiOmniClip({
        apiKey: params.apiKey,
        omniModel: candidateModel,
        prompt: check.sanitizedPrompt,
        progression: params.progression,
        aspect,
        durationSec: params.durationSec,
        referenceImage: params.referenceImage,
        lastFrameImage: params.lastFrameImage,
        fetchFn,
      });
      if (!omniRes.ok) {
        lastStatus = omniRes.status;
        lastDetail = omniRes.detail;
        if (omniRes.status === 404 || omniRes.status === 429 || omniRes.status >= 500) {
          continue;
        }
        break;
      }
      if (omniRes.bytes.byteLength > 0) {
        return {
          ok: true,
          videoBytes: omniRes.bytes,
          mode: "omni_native",
          modelUsed: candidateModel,
          durationSec: omniRes.durationSec,
        };
      }
      continue;
    }

    const targetDurationSec = snapVeoDurationSeconds(params.durationSec, candidateModel);
    const veoRes = await tryPollNativeVeoClip({
      apiKey: params.apiKey,
      veoModel: candidateModel,
      prompt: check.sanitizedPrompt,
      progression: params.progression,
      aspect,
      durationSec: targetDurationSec,
      referenceImage: params.referenceImage,
      lastFrameImage: params.lastFrameImage,
      fetchFn,
    });
    if (!veoRes.ok) {
      lastStatus = veoRes.status;
      lastDetail = veoRes.detail;
      if (veoRes.status === 404 || veoRes.status === 429 || veoRes.status >= 500) continue;
      break;
    }
    if (veoRes.bytes.byteLength > 0) {
      return {
        ok: true,
        videoBytes: veoRes.bytes,
        mode: "veo_native",
        modelUsed: candidateModel,
        durationSec: veoRes.durationSec,
      };
    }
  }

  return {
    ok: false,
    status: lastStatus >= 400 ? lastStatus : 502,
    error: "veo_generation_failed",
    detail: scrubGoogleApiSecrets(lastDetail, params.apiKey),
  };
}
