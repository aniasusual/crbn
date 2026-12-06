import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import type { ProductTruth } from "./product-truth";
import { resolvePreviewCaptureTarget, type PreviewCaptureAdapter } from "./preview-capture";
import type { ModelsService } from "../models-service";
import {
  generateGeminiStudioAiClip,
  generateGeminiStudioImage,
  generateGeminiStudioMusic,
  generateGeminiStudioTts,
  inspectGeminiStudioCapabilities,
  resolveGeminiMediaApiKey,
  type GeminiStudioAspect,
} from "./gemini-media-studio";
import {
  ASPECT_DIMENSIONS,
  buildVideoBumperHtml,
  defaultHtmlRenderAdapter,
  escapeHtml,
  resolveBrandPalette,
  resolveInlineLogoSvg,
  resolveSafeCompanyMediaOutPath,
  validateBackgroundImagePrompt,
  type FfmpegRunner,
  type HtmlRenderAdapter,
  type PlaywrightWalkthroughAdapter,
  type RenderedMediaAsset,
  type StorySceneItem,
  type StoryVideoSpec,
} from "./media-cards-renderer";
import {
  defaultFfmpegRunner,
  EBU_LOUDNORM_FILTER,
  extractVideoKeyframes,
  inspectRenderedVideoQuality,
  probeVideoDurationSec,
  recordAppDemoVideo,
} from "./media-engine";

function resolveWorkspaceMediaAbsPath(projectPath: string, relOrDirty: string): string | null {
  const clean = String(relOrDirty || "")
    .trim()
    .replace(/^agent-files\/+/, "")
    .replace(/^\/+/, "");
  if (!clean || clean.includes("..")) return null;
  const safeRoot = path.resolve(projectPath);
  const candidates = [
    path.join(projectPath, clean),
    path.join(projectPath, "company", clean),
  ];
  for (const cand of candidates) {
    const resolved = path.resolve(cand);
    if (resolved.startsWith(safeRoot + path.sep) && fsSync.existsSync(resolved)) {
      return resolved;
    }
  }
  return null;
}

function buildTransparentOverlayPillHtml(params: {
  text: string;
  position: "top" | "bottom";
  width: number;
  height: number;
  truth?: ProductTruth | null;
}): string {
  const brand = resolveBrandPalette(params.truth);
  const isVertical = params.height > params.width;
  const posCss =
    params.position === "top"
      ? `top:${isVertical ? "118px" : "44px"};`
      : `bottom:${isVertical ? "148px" : "52px"};`;
  const fontSize =
    params.position === "top"
      ? isVertical
        ? 38
        : 34
      : isVertical
      ? 34
      : 30;
  const safeFontFamily = `${brand.fontSans}, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
  return `<!doctype html><html><head><meta charset="utf-8"/></head><body style="margin:0;width:${params.width}px;height:${params.height}px;background:transparent;position:relative;overflow:hidden;font-family:${safeFontFamily};"><div style="position:absolute;left:50%;${posCss}transform:translateX(-50%);max-width:86%;padding:${isVertical ? "16px 30px" : "14px 28px"};border-radius:999px;background:rgba(11,17,32,0.88);border:1.5px solid rgba(255,255,255,0.22);box-shadow:0 16px 40px rgba(0,0,0,0.55);color:#FFFFFF;font-size:${fontSize}px;font-weight:700;line-height:1.25;letter-spacing:-0.015em;text-align:center;">${escapeHtml(
    params.text
  )}</div></body></html>`;
}

/**
 * Multi-scene hybrid story video compositor (`crbn-media compose`):
 * Combines AI B-roll clips, live Playwright Retina app walkthroughs, motion stills,
 * and branded HTML bumpers with timed frosted-pill captions, human TTS voiceover,
 * and ducked instrumental music into a single broadcast-grade H.264 `.mp4`.
 */
export async function composeHybridStoryVideo(options: {
  projectPath: string;
  spec: StoryVideoSpec;
  outRelPath?: string;
  baseUrl?: string | null;
  productTruth?: ProductTruth;
  renderAdapter?: HtmlRenderAdapter;
  captureAdapter?: PreviewCaptureAdapter;
  playwrightAdapter?: PlaywrightWalkthroughAdapter;
  ffmpegRunner?: FfmpegRunner;
}): Promise<{
  asset: RenderedMediaAsset | null;
  keyframes: RenderedMediaAsset[];
  sceneCount: number;
}> {
  const scenes = Array.isArray(options.spec?.scenes) ? options.spec.scenes : [];
  if (scenes.length === 0) {
    return { asset: null, keyframes: [], sceneCount: 0 };
  }

  const aspect: "16:9" | "9:16" = options.spec.aspect === "9:16" ? "9:16" : "16:9";
  const width = aspect === "9:16" ? 1080 : 1920;
  const height = aspect === "9:16" ? 1920 : 1080;
  const { relPath, absPath: outAbs } = resolveSafeCompanyMediaOutPath(
    options.projectPath,
    options.outRelPath,
    `company/artifacts/growth/story-${aspect.replace(":", "x")}.mp4`
  );
  await fs.mkdir(path.dirname(outAbs), { recursive: true });

  const runner = options.ffmpegRunner ?? defaultFfmpegRunner;
  const renderAdapter = options.renderAdapter ?? defaultHtmlRenderAdapter;
  const logoDataUri = await resolveInlineLogoSvg(options.projectPath, options.productTruth);
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-story-compose-"));

  try {
    const segmentFiles: Array<{ path: string; durationSec: number }> = [];

    for (let i = 0; i < scenes.length; i++) {
      const rawSc = scenes[i] as unknown as Record<string, unknown>;
      const rawKind = typeof rawSc?.kind === "string" ? rawSc.kind : "";
      const sc: StorySceneItem =
        rawKind === "title_card" || rawKind === "card"
          ? {
              kind: "branded_card",
              headline: String(rawSc.headline || "Highlight"),
              ...(typeof rawSc.subheadline === "string" ? { subheadline: rawSc.subheadline } : {}),
              ...(typeof rawSc.eyebrow === "string"
                ? { eyebrow: rawSc.eyebrow }
                : typeof rawSc.badge === "string"
                ? { eyebrow: rawSc.badge }
                : {}),
              ...(typeof rawSc.ctaText === "string" ? { ctaText: rawSc.ctaText } : {}),
              ...(typeof rawSc.durationSec === "number" ? { durationSec: rawSc.durationSec } : {}),
            }
          : rawKind === "image_pan" || rawKind === "screenshot" || rawKind === "image"
          ? {
              kind: "still_motion",
              imageRelPath: String(rawSc.imageRelPath || rawSc.path || ""),
              ...(typeof rawSc.overlayHeadline === "string"
                ? { overlayHeadline: rawSc.overlayHeadline }
                : typeof rawSc.caption === "string"
                ? { overlayHeadline: rawSc.caption }
                : {}),
              ...(typeof rawSc.durationSec === "number" ? { durationSec: rawSc.durationSec } : {}),
            }
          : scenes[i]!;
      const segOut = path.join(tmpDir, `scene-${String(i).padStart(2, "0")}.mp4`);
      if (sc.kind === "ai_clip") {
        const srcAbs = resolveWorkspaceMediaAbsPath(options.projectPath, sc.clipRelPath);
        if (!srcAbs) continue;
        const trimArgs: string[] = [];
        if (typeof sc.trimStartSec === "number" && sc.trimStartSec > 0) {
          trimArgs.push("-ss", String(sc.trimStartSec));
        }
        let targetDur =
          typeof sc.durationSec === "number" && sc.durationSec > 0 ? sc.durationSec : 0;
        if (!targetDur && !options.ffmpegRunner) {
          targetDur = (await probeVideoDurationSec(srcAbs)) || 4.5;
        }
        if (!targetDur) targetDur = 4.5;

        let headlinePng: string | null = null;
        if (sc.overlayHeadline?.trim()) {
          const hPng = path.join(tmpDir, `headline-${i}.png`);
          const okH = await renderAdapter({
            html: buildTransparentOverlayPillHtml({
              text: sc.overlayHeadline.trim(),
              position: "top",
              width,
              height,
              truth: options.productTruth,
            }),
            outPath: hPng,
            width,
            height,
            deviceScaleFactor: 1,
            format: "png",
            transparentBackground: true,
          });
          if (okH && fsSync.existsSync(hPng)) headlinePng = hPng;
        }

        const args = headlinePng
          ? [
              ...trimArgs,
              "-i",
              srcAbs,
              "-i",
              headlinePng,
              "-filter_complex",
              `[0:v]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=30,format=yuv420p[base];[base][1:v]overlay=0:0,format=yuv420p[vout]`,
              "-map",
              "[vout]",
              "-t",
              String(targetDur),
              "-an",
              "-c:v",
              "libx264",
              "-preset",
              "fast",
              "-crf",
              "18",
              "-pix_fmt",
              "yuv420p",
              segOut,
            ]
          : [
              ...trimArgs,
              "-i",
              srcAbs,
              "-vf",
              `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=30,format=yuv420p`,
              "-t",
              String(targetDur),
              "-an",
              "-c:v",
              "libx264",
              "-preset",
              "fast",
              "-crf",
              "18",
              "-pix_fmt",
              "yuv420p",
              segOut,
            ];
        if (await runner(args, segOut)) {
          segmentFiles.push({ path: segOut, durationSec: targetDur });
        }
      } else if (sc.kind === "live_walkthrough") {
        let walkSrcAbs = sc.clipRelPath
          ? resolveWorkspaceMediaAbsPath(options.projectPath, sc.clipRelPath)
          : null;
        if (!walkSrcAbs && options.baseUrl) {
          const inlineOutRel = `company/artifacts/growth/.tmp-inline-walk-${i}-${Date.now()}.mp4`;
          const inlineRec = await recordAppDemoVideo({
            projectPath: options.projectPath,
            baseUrl: options.baseUrl,
            route: sc.route || "/",
            aspect,
            steps: sc.steps,
            outRelPath: inlineOutRel,
            productTruth: options.productTruth,
            renderAdapter,
            captureAdapter: options.captureAdapter,
            playwrightAdapter: options.playwrightAdapter,
            ffmpegRunner: runner,
          });
          if (inlineRec.asset) {
            walkSrcAbs = path.join(options.projectPath, inlineRec.asset.relPath);
          }
        }
        if (!walkSrcAbs) continue;
        const probed = !options.ffmpegRunner ? await probeVideoDurationSec(walkSrcAbs) : null;
        const dur =
          typeof sc.durationSec === "number" && sc.durationSec > 0
            ? sc.durationSec
            : probed || 6;
        const ok = await runner(
          [
            "-i",
            walkSrcAbs,
            "-vf",
            `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=#0B1120,fps=30,format=yuv420p`,
            "-t",
            String(dur),
            "-an",
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            segOut,
          ],
          segOut
        );
        if (sc.clipRelPath === undefined && walkSrcAbs.includes(".tmp-inline-walk-")) {
          await fs.unlink(walkSrcAbs).catch(() => {});
        }
        if (ok) {
          segmentFiles.push({ path: segOut, durationSec: dur });
        }
      } else if (sc.kind === "still_motion") {
        const imgAbs = resolveWorkspaceMediaAbsPath(options.projectPath, sc.imageRelPath);
        if (!imgAbs) continue;
        const dur = Math.max(2, Math.min(10, Number(sc.durationSec) || 4));
        const frames = Math.round(dur * 30);
        const superW = width * 2;
        const superH = height * 2;
        const ok = await runner(
          [
            "-loop",
            "1",
            "-t",
            String(dur),
            "-i",
            imgAbs,
            "-vf",
            `scale=${superW}:${superH}:force_original_aspect_ratio=increase,crop=${superW}:${superH},zoompan=z='min(zoom+0.0008,1.09)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=30,format=yuv420p`,
            "-t",
            String(dur),
            "-an",
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            segOut,
          ],
          segOut
        );
        if (ok) {
          segmentFiles.push({ path: segOut, durationSec: dur });
        }
      } else if (sc.kind === "branded_card") {
        const dur = Math.max(1.8, Math.min(8, Number(sc.durationSec) || 2.8));
        const frames = Math.round(dur * 30);
        const cardPng = path.join(tmpDir, `card-${i}.png`);
        const html = buildVideoBumperHtml({
          variant: sc.variant || "cta",
          eyebrow: sc.eyebrow || (sc.variant === "hook" ? options.productTruth?.product_name || "Spotlight" : "Ready to Launch"),
          headline: sc.headline,
          subheadline: sc.subheadline || options.productTruth?.tagline || undefined,
          ctaText: sc.ctaText,
          truth: options.productTruth,
          logoDataUri,
          width,
          height,
        });
        const rendered = await renderAdapter({
          html,
          outPath: cardPng,
          width,
          height,
          deviceScaleFactor: 1,
          format: "png",
        });
        if (rendered && fsSync.existsSync(cardPng)) {
          const ok = await runner(
            [
              "-loop",
              "1",
              "-t",
              String(dur),
              "-i",
              cardPng,
              "-vf",
              `scale=${width * 2}:${height * 2},zoompan=z='min(zoom+0.0004,1.04)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=30,format=yuv420p`,
              "-t",
              String(dur),
              "-an",
              "-c:v",
              "libx264",
              "-preset",
              "fast",
              "-crf",
              "18",
              "-pix_fmt",
              "yuv420p",
              segOut,
            ],
            segOut
          );
          if (ok) {
            segmentFiles.push({ path: segOut, durationSec: dur });
          }
        }
      }
    }

    if (segmentFiles.length === 0) {
      return { asset: null, keyframes: [], sceneCount: 0 };
    }

    // Step 2: Stitch video segments (with optional fade transitions) into `stitchedVideoMp4`
    const stitchedVideoMp4 = path.join(tmpDir, "stitched-video.mp4");
    let totalDurationSec = segmentFiles.reduce((acc, s) => acc + s.durationSec, 0);

    if (segmentFiles.length === 1) {
      await fs.copyFile(segmentFiles[0]!.path, stitchedVideoMp4);
    } else if (
      options.spec.transition === "fade" &&
      segmentFiles.every((s) => s.durationSec >= 1.2)
    ) {
      const fadeDur = 0.4;
      const inputs: string[] = [];
      for (const seg of segmentFiles) {
        inputs.push("-i", seg.path);
      }
      const filterChain: string[] = [];
      let offset = segmentFiles[0]!.durationSec - fadeDur;
      let prevLabel = "[0:v]";
      for (let idx = 1; idx < segmentFiles.length; idx++) {
        const outLabel = idx === segmentFiles.length - 1 ? "[vcat]" : `[vx${idx}]`;
        filterChain.push(
          `${prevLabel}[${idx}:v]xfade=transition=fade:duration=${fadeDur}:offset=${Number(
            Math.max(0.1, offset).toFixed(2)
          )}${outLabel}`
        );
        prevLabel = outLabel;
        offset += segmentFiles[idx]!.durationSec - fadeDur;
      }
      totalDurationSec = Math.max(1, offset + fadeDur);
      const fadeOk = await runner(
        [
          ...inputs,
          "-filter_complex",
          filterChain.join(";"),
          "-map",
          "[vcat]",
          "-c:v",
          "libx264",
          "-preset",
          "fast",
          "-crf",
          "18",
          "-pix_fmt",
          "yuv420p",
          stitchedVideoMp4,
        ],
        stitchedVideoMp4
      );
      if (!fadeOk) {
        const listPath = path.join(tmpDir, "concat.txt");
        await fs.writeFile(
          listPath,
          segmentFiles.map((s) => `file '${s.path.replace(/'/g, "'\\''")}'`).join("\n") + "\n",
          "utf-8"
        );
        await runner(
          ["-f", "concat", "-safe", "0", "-i", listPath, "-c:v", "copy", stitchedVideoMp4],
          stitchedVideoMp4
        );
      }
    } else {
      const listPath = path.join(tmpDir, "concat.txt");
      await fs.writeFile(
        listPath,
        segmentFiles.map((s) => `file '${s.path.replace(/'/g, "'\\''")}'`).join("\n") + "\n",
        "utf-8"
      );
      const concatOk = await runner(
        [
          "-f",
          "concat",
          "-safe",
          "0",
          "-i",
          listPath,
          "-c:v",
          "libx264",
          "-preset",
          "fast",
          "-crf",
          "18",
          "-pix_fmt",
          "yuv420p",
          stitchedVideoMp4,
        ],
        stitchedVideoMp4
      );
      if (!concatOk) {
        return { asset: null, keyframes: [], sceneCount: 0 };
      }
    }

    // Step 3: Render timed frosted-pill captions (RGBA PNGs) + mix voiceover and ducked music
    const captions = (options.spec.captions || []).filter(
      (c) => c && typeof c.text === "string" && c.text.trim() && c.endSec > c.startSec
    );
    const captionPngs: Array<{ path: string; startSec: number; endSec: number }> = [];
    for (let cIdx = 0; cIdx < captions.length; cIdx++) {
      const cap = captions[cIdx]!;
      const capPngPath = path.join(tmpDir, `cap-${cIdx}.png`);
      const okCap = await renderAdapter({
        html: buildTransparentOverlayPillHtml({
          text: cap.text.trim(),
          position: "bottom",
          width,
          height,
          truth: options.productTruth,
        }),
        outPath: capPngPath,
        width,
        height,
        deviceScaleFactor: 1,
        format: "png",
        transparentBackground: true,
      });
      if (okCap && fsSync.existsSync(capPngPath)) {
        captionPngs.push({
          path: capPngPath,
          startSec: Math.max(0, Number(cap.startSec) || 0),
          endSec: Number(cap.endSec),
        });
      }
    }

    const voAbs = options.spec.voiceoverRelPath
      ? resolveWorkspaceMediaAbsPath(options.projectPath, options.spec.voiceoverRelPath)
      : null;
    const musAbs = options.spec.musicRelPath
      ? resolveWorkspaceMediaAbsPath(options.projectPath, options.spec.musicRelPath)
      : null;

    const finalArgs: string[] = ["-i", stitchedVideoMp4];
    for (const cp of captionPngs) {
      finalArgs.push("-i", cp.path);
    }
    const voInputIdx = voAbs ? 1 + captionPngs.length : -1;
    if (voAbs) finalArgs.push("-i", voAbs);
    const musInputIdx = musAbs ? 1 + captionPngs.length + (voAbs ? 1 : 0) : -1;
    if (musAbs) finalArgs.push("-stream_loop", "-1", "-i", musAbs);

    const complexParts: string[] = [];
    let currentVideoLabel = "[0:v]";
    for (let k = 0; k < captionPngs.length; k++) {
      const cp = captionPngs[k]!;
      const nextLabel = `[vc${k}]`;
      complexParts.push(
        `${currentVideoLabel}[${k + 1}:v]overlay=0:0:enable='between(t,${cp.startSec.toFixed(
          2
        )},${cp.endSec.toFixed(2)})'${nextLabel}`
      );
      currentVideoLabel = nextLabel;
    }

    const musVol = Math.max(0.03, Math.min(0.6, Number(options.spec.musicVolume) || 0.14));
    const fadeOutStart = Math.max(0, totalDurationSec - 1.2).toFixed(2);
    let audioMapLabel: string | null = null;
    if (voInputIdx >= 0 && musInputIdx >= 0) {
      complexParts.push(
        `[${voInputIdx}:a]aresample=44100,volume=1.0[avo]`,
        `[${musInputIdx}:a]aresample=44100,atrim=0:${totalDurationSec.toFixed(
          2
        )},afade=t=out:st=${fadeOutStart}:d=1.2,volume=${musVol}[amus]`,
        `[avo][amus]amix=inputs=2:duration=longest:dropout_transition=2,${EBU_LOUDNORM_FILTER}[aout]`
      );
      audioMapLabel = "[aout]";
    } else if (voInputIdx >= 0) {
      complexParts.push(`[${voInputIdx}:a]aresample=44100,${EBU_LOUDNORM_FILTER}[aout]`);
      audioMapLabel = "[aout]";
    } else if (musInputIdx >= 0) {
      complexParts.push(
        `[${musInputIdx}:a]aresample=44100,atrim=0:${totalDurationSec.toFixed(
          2
        )},afade=t=out:st=${fadeOutStart}:d=1.2,volume=${Math.min(0.28, musVol * 1.4)},loudnorm=I=-24:TP=-2.0:LRA=11[aout]`
      );
      audioMapLabel = "[aout]";
    }

    if (complexParts.length > 0) {
      finalArgs.push("-filter_complex", complexParts.join(";"));
      finalArgs.push("-map", currentVideoLabel);
      if (audioMapLabel) {
        finalArgs.push("-map", audioMapLabel, "-c:a", "aac", "-b:a", "192k");
      }
    } else {
      finalArgs.push("-map", "0:v");
    }

    finalArgs.push(
      "-t",
      String(Number(totalDurationSec.toFixed(2))),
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
      outAbs
    );

    const masterOk = await runner(finalArgs, outAbs);
    if (!masterOk || !fsSync.existsSync(outAbs)) {
      return { asset: null, keyframes: [], sceneCount: 0 };
    }
    if (runner === defaultFfmpegRunner) {
      const qc = await inspectRenderedVideoQuality(outAbs);
      if (!qc.passed) {
        return { asset: null, keyframes: [], sceneCount: 0 };
      }
    }

    const bytes = new Uint8Array(await fs.readFile(outAbs));
    const baseRelDir = path.dirname(relPath).replace(/^\.$/, "company/artifacts/growth");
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
      sceneCount: segmentFiles.length,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function handleMediaProxyRequest(params: {
  action: "tts" | "bg-image" | "music" | "ai-clip" | "models";
  text?: string;
  voice?: string;
  prompt?: string;
  progression?: string;
  aspect?: string;
  durationSec?: number;
  model?: string;
  size?: string;
  referenceImageBytes?: Uint8Array;
  referenceImageMimeType?: string;
  projectPath?: string;
  modelsService?: ModelsService | null;
  geminiApiKey?: string;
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
  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const resolvedGemini = await resolveGeminiMediaApiKey({
    explicitApiKey: params.geminiApiKey,
    projectPath: params.projectPath,
    modelsService: params.modelsService,
  });
  const geminiKey = resolvedGemini.apiKey;

  if (params.action === "models") {
    const caps = await inspectGeminiStudioCapabilities({
      explicitApiKey: geminiKey || undefined,
      projectPath: params.projectPath,
      modelsService: params.modelsService,
      fetchImpl: fetchFn,
    });
    return {
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(caps, null, 2),
    };
  }

  if (params.action === "ai-clip") {
    const check = validateBackgroundImagePrompt(params.prompt || "");
    if (!check.valid) {
      return {
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({
          error: "zero_slop_policy_violation",
          detail: check.reason,
        }),
      };
    }
    if (!geminiKey) {
      return {
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: "media_provider_not_configured",
          detail:
            "No Gemini API key configured for AI video clip generation. Connect Google/Gemini in Model Settings or fall back to crbn-demo live UI capture + branded HTML cards.",
        }),
      };
    }
    const clipRes = await generateGeminiStudioAiClip({
      apiKey: geminiKey,
      prompt: params.prompt || "",
      progression: params.progression,
      aspect: params.aspect === "9:16" ? "9:16" : "16:9",
      durationSec: params.durationSec,
      model: params.model,
      referenceImage: params.referenceImageBytes
        ? {
            bytes: params.referenceImageBytes,
            mimeType: params.referenceImageMimeType || "image/png",
          }
        : null,
      fetchImpl: params.fetchImpl,
      ffmpegRunner: params.ffmpegRunner,
    });
    if (!clipRes.ok) {
      return {
        status: clipRes.status,
        contentType: "application/json",
        body: JSON.stringify({ error: clipRes.error, detail: clipRes.detail }),
      };
    }
    return {
      status: 200,
      contentType: "video/mp4",
      body: clipRes.videoBytes,
      keyframePngBytes: clipRes.keyframePngBytes,
      modelUsed: clipRes.modelUsed,
      modeUsed: clipRes.mode,
    };
  }

  if (params.action === "music") {
    if (!geminiKey) {
      return {
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: "media_provider_not_configured",
          detail: "No Gemini API key configured for Lyria music generation.",
        }),
      };
    }
    const musRes = await generateGeminiStudioMusic({
      apiKey: geminiKey,
      prompt: params.prompt || params.text || "",
      model: params.model,
      fetchImpl: params.fetchImpl,
    });
    if (!musRes.ok) {
      return {
        status: musRes.status,
        contentType: "application/json",
        body: JSON.stringify({ error: musRes.error, detail: musRes.detail }),
      };
    }
    return {
      status: 200,
      contentType: "audio/mpeg",
      body: musRes.bytes,
      modelUsed: musRes.modelUsed,
    };
  }

  if (params.action === "bg-image") {
    const check = validateBackgroundImagePrompt(params.prompt || "");
    if (!check.valid) {
      return {
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({
          error: "zero_slop_policy_violation",
          detail: check.reason,
        }),
      };
    }

    if (geminiKey) {
      const inferredAspect: GeminiStudioAspect =
        params.aspect === "9:16" ||
        params.aspect === "16:9" ||
        params.aspect === "4:5" ||
        params.aspect === "1:1"
          ? params.aspect
          : params.size === "1024x1536"
          ? "9:16"
          : params.size === "1536x1024"
          ? "16:9"
          : "16:9";
      const gemImg = await generateGeminiStudioImage({
        apiKey: geminiKey,
        prompt: check.sanitizedPrompt,
        aspect: inferredAspect,
        model: params.model,
        referenceImage: params.referenceImageBytes
          ? {
              bytes: params.referenceImageBytes,
              mimeType: params.referenceImageMimeType || "image/png",
            }
          : null,
        skipSlopCheck: true,
        fetchImpl: params.fetchImpl,
      });
      if (gemImg.ok) {
        return {
          status: 200,
          contentType: gemImg.mimeType,
          body: gemImg.bytes,
          modelUsed: gemImg.modelUsed,
        };
      }
      return {
        status: gemImg.status,
        contentType: "application/json",
        body: JSON.stringify({ error: gemImg.error, detail: gemImg.detail }),
      };
    }

    const openaiKey = process.env.OPENAI_API_KEY?.trim();
    if (!openaiKey) {
      return {
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: "media_provider_not_configured",
          detail:
            "No Gemini API key configured for scene image generation. Connect Google/Gemini in Model Settings or proceed using HTML/CSS templates and live PreviewPanel captures.",
        }),
      };
    }

    const res = await fetchFn("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${openaiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-image-1",
        prompt: check.sanitizedPrompt,
        size: params.size || "1024x1024",
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      return {
        status: res.status,
        contentType: "application/json",
        body: JSON.stringify({
          error: "upstream_image_error",
          detail: await res.text().catch(() => `HTTP ${res.status}`),
        }),
      };
    }
    const json = (await res.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
    const b64 = json.data?.[0]?.b64_json;
    if (b64) {
      return {
        status: 200,
        contentType: "image/png",
        body: new Uint8Array(Buffer.from(b64, "base64")),
      };
    }
    return {
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({ error: "empty_image_response" }),
    };
  }

  if (params.action === "tts") {
    const cleanText = String(params.text || "").trim();
    if (!cleanText) {
      return {
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({ error: "missing_text", detail: "TTS text is required." }),
      };
    }

    if (geminiKey) {
      const gemTts = await generateGeminiStudioTts({
        apiKey: geminiKey,
        text: cleanText,
        voice: params.voice,
        model: params.model,
        fetchImpl: params.fetchImpl,
      });
      if (gemTts.ok) {
        return {
          status: 200,
          contentType: gemTts.mimeType === "audio/wav" ? "audio/wav" : "audio/mpeg",
          body: gemTts.bytes,
          modelUsed: gemTts.modelUsed,
        };
      }
      return {
        status: gemTts.status,
        contentType: "application/json",
        body: JSON.stringify({ error: gemTts.error, detail: gemTts.detail }),
      };
    }

    const openaiKey = process.env.OPENAI_API_KEY?.trim();
    const elevenLabsKey = process.env.ELEVENLABS_API_KEY?.trim();
    if (!openaiKey && !elevenLabsKey) {
      return {
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: "media_provider_not_configured",
          detail:
            "No Gemini API key configured for TTS voiceover. Connect Google/Gemini in Model Settings or proceed with burned captions.",
        }),
      };
    }

    if (!openaiKey && elevenLabsKey) {
      const voiceId =
        params.voice && /^[a-zA-Z0-9]{15,32}$/.test(params.voice.trim())
          ? params.voice.trim()
          : "21m00Tcm4TlvDq8ikWAM";
      const elRes = await fetchFn(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`,
        {
          method: "POST",
          headers: {
            "xi-api-key": elevenLabsKey,
            "Content-Type": "application/json",
            Accept: "audio/mpeg",
          },
          body: JSON.stringify({
            text: cleanText.slice(0, 4000),
            model_id: "eleven_multilingual_v2",
          }),
          signal: AbortSignal.timeout(30_000),
        }
      );
      if (!elRes.ok) {
        return {
          status: elRes.status,
          contentType: "application/json",
          body: JSON.stringify({
            error: "upstream_tts_error",
            detail: await elRes.text().catch(() => `HTTP ${elRes.status}`),
          }),
        };
      }
      return {
        status: 200,
        contentType: "audio/mpeg",
        body: new Uint8Array(await elRes.arrayBuffer()),
      };
    }
    const res = await fetchFn("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${openaiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-4o-mini-tts",
        voice: params.voice || "alloy",
        input: cleanText.slice(0, 4000),
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      return {
        status: res.status,
        contentType: "application/json",
        body: JSON.stringify({
          error: "upstream_tts_error",
          detail: await res.text().catch(() => `HTTP ${res.status}`),
        }),
      };
    }
    return {
      status: 200,
      contentType: "audio/mpeg",
      body: new Uint8Array(await res.arrayBuffer()),
    };
  }

  return {
    status: 400,
    contentType: "application/json",
    body: JSON.stringify({ error: "unsupported_action" }),
  };
}

export { resolvePreviewCaptureTarget };
