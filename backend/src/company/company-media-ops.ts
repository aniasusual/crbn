import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  assertNoSymlinkChain,
  isProtectedWorkspaceRelPath,
  normalizeWorkspaceRelPath,
} from "./local-workspace-executor";
import {
  composeHybridStoryVideo,
  inspectLiveAppRoute,
  recordAppDemoVideo,
  renderBrandedCard,
  renderCarouselDeck,
  validateSafePreviewBaseUrl,
  type BrandedCardSpec,
  type CarouselDeckSpec,
  type DemoActionStep,
  type DemoCaptionEntry,
  type DomInspectAdapter,
  type FfmpegRunner,
  type HtmlRenderAdapter,
  type LiveAppInspectionResult,
  type PlaywrightWalkthroughAdapter,
  type RenderedMediaAsset,
  type StoryVideoSpec,
} from "./media-engine";
import {
  capturePreviewScreenshots,
  resolvePreviewCaptureTarget,
  type PreviewCaptureAdapter,
} from "./preview-capture";
import { buildProjectContextBundle } from "./project-context";

export async function uploadWorkspaceMediaAsset(params: {
  projectPath: string;
  projectName: string;
  relPath: string;
  bytes: Uint8Array;
  emitUiEvent: (payload: Record<string, unknown>) => void;
}): Promise<{ uploaded: boolean; path: string }> {
  const { projectPath, projectName, relPath, bytes, emitUiEvent } = params;
  let normalizedRel = "";
  try {
    const rawTarget =
      relPath.startsWith("company/") || relPath.startsWith("agent-files/")
        ? relPath
        : `company/${relPath.replace(/^\/+/, "")}`;
    normalizedRel = normalizeWorkspaceRelPath(projectPath, rawTarget).relPath;
  } catch {
    return { uploaded: false, path: relPath };
  }
  if (!normalizedRel || isProtectedWorkspaceRelPath(normalizedRel)) {
    return { uploaded: false, path: normalizedRel };
  }
  try {
    const absTarget = path.join(projectPath, normalizedRel);
    await assertNoSymlinkChain(projectPath, absTarget);
    await fs.mkdir(path.dirname(absTarget), { recursive: true });
    await fs.writeFile(absTarget, bytes);
    emitUiEvent({
      type: "file_changed",
      project: projectName,
      file: normalizedRel,
      timestamp: Date.now(),
    });
    return { uploaded: true, path: normalizedRel };
  } catch {
    return { uploaded: false, path: normalizedRel };
  }
}

export async function inspectCompanyDemoRoute(params: {
  projectPath: string;
  projectName: string;
  route?: string;
  baseUrl?: string;
  inspectAdapter?: DomInspectAdapter;
  previewUrlResolver?: (projectPath: string) => string | null;
  emitUiEvent: (payload: Record<string, unknown>) => void;
}): Promise<{ inspection: LiveAppInspectionResult | null; targetUrl: string | null }> {
  const { projectPath, projectName, emitUiEvent } = params;
  const bundle = await buildProjectContextBundle(projectPath, projectName);
  const explicitBaseUrl = params.baseUrl ? validateSafePreviewBaseUrl(params.baseUrl) : null;
  const localDevUrl = explicitBaseUrl || params.previewUrlResolver?.(projectPath) || null;
  const target = explicitBaseUrl
    ? { baseUrl: explicitBaseUrl, mode: "local" as const }
    : resolvePreviewCaptureTarget({
        localDevUrl,
        deployment: bundle.productTruth.deployment,
        isWorkingTreeDirty: bundle.isWorkingTreeDirty,
      });
  if (!target) {
    return { inspection: null, targetUrl: null };
  }
  const inspection = await inspectLiveAppRoute({
    projectPath,
    baseUrl: target.baseUrl,
    route: params.route,
    inspectAdapter: params.inspectAdapter,
  });
  if (inspection.screenshot) {
    await uploadWorkspaceMediaAsset({
      projectPath,
      projectName,
      relPath: inspection.screenshot.relPath,
      bytes: inspection.screenshot.bytes,
      emitUiEvent,
    }).catch(() => {});
  }
  return { inspection, targetUrl: target.baseUrl };
}

export async function produceCompanyRouteScreenshotAsset(params: {
  projectPath: string;
  projectName: string;
  route?: string;
  aspect?: "16:9" | "9:16";
  outRelPath?: string;
  baseUrl?: string;
  captureAdapter?: PreviewCaptureAdapter;
  previewUrlResolver?: (projectPath: string) => string | null;
  emitUiEvent: (payload: Record<string, unknown>) => void;
}): Promise<{
  asset: RenderedMediaAsset | null;
  targetUrl: string | null;
  uploaded: boolean;
}> {
  const { projectPath, projectName, emitUiEvent } = params;
  const bundle = await buildProjectContextBundle(projectPath, projectName);
  const explicitBaseUrl = params.baseUrl ? validateSafePreviewBaseUrl(params.baseUrl) : null;
  const localDevUrl = explicitBaseUrl || params.previewUrlResolver?.(projectPath) || null;
  const target = explicitBaseUrl
    ? { baseUrl: explicitBaseUrl, mode: "local" as const }
    : resolvePreviewCaptureTarget({
        localDevUrl,
        deployment: bundle.productTruth.deployment,
        isWorkingTreeDirty: bundle.isWorkingTreeDirty,
      });
  if (!target) {
    return { asset: null, targetUrl: null, uploaded: false };
  }
  const route = params.route || "/";
  const targetUrl =
    route === "/"
      ? `${target.baseUrl.replace(/\/$/, "")}/`
      : `${target.baseUrl.replace(/\/$/, "")}${route.startsWith("/") ? route : `/${route}`}`;
  const shots = await capturePreviewScreenshots({
    projectPath,
    baseUrl: target.baseUrl,
    routes: [route],
    captureAdapter: params.captureAdapter,
  });
  const preferred =
    shots.find((s) =>
      params.aspect === "9:16" ? s.viewport === "mobile" : s.viewport === "desktop"
    ) || shots[0];
  if (!preferred) {
    return { asset: null, targetUrl, uploaded: false };
  }
  const slug =
    route
      .replace(/^\/+|\/+$/g, "")
      .replace(/[^a-z0-9]+/gi, "-")
      .toLowerCase() || "home";
  const rawOut = (
    params.outRelPath ||
    `company/artifacts/growth/screenshot-${slug}-${(params.aspect || "16:9").replace(":", "x")}.png`
  )
    .replace(/^agent-files\/+/, "")
    .replace(/^\/+/, "");
  const targetRel = rawOut.startsWith("company/") ? rawOut : `company/${rawOut}`;
  const up = await uploadWorkspaceMediaAsset({
    projectPath,
    projectName,
    relPath: targetRel,
    bytes: preferred.bytes,
    emitUiEvent,
  });
  return {
    asset: {
      relPath: up.path || targetRel,
      fileName: path.basename(up.path || targetRel),
      mimeType: "image/png",
      bytes: preferred.bytes,
    },
    targetUrl,
    uploaded: up.uploaded,
  };
}

export async function produceCompanyDemoVideoAsset(params: {
  projectPath: string;
  projectName: string;
  route?: string;
  aspect?: "16:9" | "9:16";
  hookText?: string;
  ctaText?: string;
  steps?: DemoActionStep[];
  captions?: DemoCaptionEntry[];
  voiceoverPath?: string;
  voiceoverRelPath?: string;
  outRelPath?: string;
  baseUrl?: string;
  captureAdapter?: PreviewCaptureAdapter;
  playwrightAdapter?: PlaywrightWalkthroughAdapter;
  ffmpegRunner?: FfmpegRunner;
  previewUrlResolver?: (projectPath: string) => string | null;
  emitUiEvent: (payload: Record<string, unknown>) => void;
}): Promise<{
  asset: RenderedMediaAsset | null;
  keyframePaths: string[];
  targetUrl: string | null;
  uploaded: boolean;
  usedPlaywright: boolean;
  error?: string;
  availableElements?: string[];
}> {
  const { projectPath, projectName, emitUiEvent } = params;
  const bundle = await buildProjectContextBundle(projectPath, projectName);
  const explicitBaseUrl = params.baseUrl ? validateSafePreviewBaseUrl(params.baseUrl) : null;
  const localDevUrl = explicitBaseUrl || params.previewUrlResolver?.(projectPath) || null;
  const target = explicitBaseUrl
    ? { baseUrl: explicitBaseUrl, mode: "local" as const }
    : resolvePreviewCaptureTarget({
        localDevUrl,
        deployment: bundle.productTruth.deployment,
        isWorkingTreeDirty: bundle.isWorkingTreeDirty,
      });
  if (!target) {
    return {
      asset: null,
      keyframePaths: [],
      targetUrl: null,
      uploaded: false,
      usedPlaywright: false,
      error:
        "No live preview server or verified live_url is running for this project. Ask the Founder to start Preview or set the live deployment URL before recording a demo video.",
    };
  }
  let effectiveVoiceoverPath = params.voiceoverPath;
  if (!effectiveVoiceoverPath && params.voiceoverRelPath) {
    try {
      const normVo = normalizeWorkspaceRelPath(projectPath, params.voiceoverRelPath);
      if (normVo.relPath && !isProtectedWorkspaceRelPath(normVo.relPath)) {
        await assertNoSymlinkChain(projectPath, normVo.absPath);
        if (fsSync.existsSync(normVo.absPath)) {
          effectiveVoiceoverPath = normVo.absPath;
        }
      }
    } catch {}
  }
  const res = await recordAppDemoVideo({
    projectPath,
    baseUrl: target.baseUrl,
    route: params.route,
    aspect: params.aspect,
    hookText: params.hookText,
    ctaText: params.ctaText,
    steps: params.steps,
    captions: params.captions,
    voiceoverPath: effectiveVoiceoverPath,
    outRelPath: params.outRelPath,
    productTruth: bundle.productTruth,
    captureAdapter: params.captureAdapter,
    playwrightAdapter: params.playwrightAdapter,
    ffmpegRunner: params.ffmpegRunner,
  });
  if (!res.asset) {
    return {
      asset: null,
      keyframePaths: [],
      targetUrl: res.targetUrl,
      uploaded: false,
      usedPlaywright: res.usedPlaywright,
      ...(res.error ? { error: res.error } : {}),
      ...(res.availableElements ? { availableElements: res.availableElements } : {}),
    };
  }
  const up = await uploadWorkspaceMediaAsset({
    projectPath,
    projectName,
    relPath: res.asset.relPath,
    bytes: res.asset.bytes,
    emitUiEvent,
  });
  const keyframePaths: string[] = [];
  for (const kf of res.keyframes) {
    const upKf = await uploadWorkspaceMediaAsset({
      projectPath,
      projectName,
      relPath: kf.relPath,
      bytes: kf.bytes,
      emitUiEvent,
    }).catch(() => ({ uploaded: false, path: kf.relPath }));
    keyframePaths.push(upKf.path || kf.relPath);
  }
  return {
    asset: res.asset,
    keyframePaths,
    targetUrl: res.targetUrl,
    uploaded: up.uploaded,
    usedPlaywright: res.usedPlaywright,
  };
}

export async function produceCompanyComposedStoryVideoAsset(params: {
  projectPath: string;
  projectName: string;
  spec: StoryVideoSpec;
  outRelPath?: string;
  baseUrl?: string;
  renderAdapter?: HtmlRenderAdapter;
  captureAdapter?: PreviewCaptureAdapter;
  playwrightAdapter?: PlaywrightWalkthroughAdapter;
  ffmpegRunner?: FfmpegRunner;
  previewUrlResolver?: (projectPath: string) => string | null;
  emitUiEvent: (payload: Record<string, unknown>) => void;
}): Promise<{
  asset: RenderedMediaAsset | null;
  keyframePaths: string[];
  sceneCount: number;
  uploaded: boolean;
}> {
  const { projectPath, projectName, emitUiEvent } = params;
  const bundle = await buildProjectContextBundle(projectPath, projectName);
  const explicitBaseUrl = params.baseUrl ? validateSafePreviewBaseUrl(params.baseUrl) : null;
  const localDevUrl = explicitBaseUrl || params.previewUrlResolver?.(projectPath) || null;
  const target = explicitBaseUrl
    ? { baseUrl: explicitBaseUrl, mode: "local" as const }
    : resolvePreviewCaptureTarget({
        localDevUrl,
        deployment: bundle.productTruth.deployment,
        isWorkingTreeDirty: bundle.isWorkingTreeDirty,
      });

  const res = await composeHybridStoryVideo({
    projectPath,
    spec: params.spec,
    outRelPath: params.outRelPath,
    baseUrl: target?.baseUrl || null,
    productTruth: bundle.productTruth,
    renderAdapter: params.renderAdapter,
    captureAdapter: params.captureAdapter,
    playwrightAdapter: params.playwrightAdapter,
    ffmpegRunner: params.ffmpegRunner,
  });
  if (!res.asset) {
    return { asset: null, keyframePaths: [], sceneCount: 0, uploaded: false };
  }
  const up = await uploadWorkspaceMediaAsset({
    projectPath,
    projectName,
    relPath: res.asset.relPath,
    bytes: res.asset.bytes,
    emitUiEvent,
  });
  const keyframePaths: string[] = [];
  for (const kf of res.keyframes) {
    const upKf = await uploadWorkspaceMediaAsset({
      projectPath,
      projectName,
      relPath: kf.relPath,
      bytes: kf.bytes,
      emitUiEvent,
    }).catch(() => ({ uploaded: false, path: kf.relPath }));
    keyframePaths.push(upKf.path || kf.relPath);
  }
  return {
    asset: res.asset,
    keyframePaths,
    sceneCount: res.sceneCount,
    uploaded: up.uploaded,
  };
}

export async function produceCompanyBrandedMediaAssets(params: {
  projectPath: string;
  projectName: string;
  mode: "card" | "carousel";
  cardSpec?: BrandedCardSpec;
  carouselSpec?: CarouselDeckSpec;
  outRelPath?: string;
  renderAdapter?: HtmlRenderAdapter;
  emitUiEvent: (payload: Record<string, unknown>) => void;
}): Promise<{ assets: RenderedMediaAsset[]; uploadedPaths: string[] }> {
  const { projectPath, projectName, emitUiEvent } = params;
  const bundle = await buildProjectContextBundle(projectPath, projectName);
  const assets: RenderedMediaAsset[] = [];

  if (params.mode === "carousel" && params.carouselSpec) {
    const deck = await renderCarouselDeck({
      projectPath,
      spec: params.carouselSpec,
      truth: bundle.productTruth,
      outDirRelPath: params.outRelPath,
      renderAdapter: params.renderAdapter,
    });
    assets.push(...deck.slides);
    if (deck.pdf) assets.push(deck.pdf);
  } else if (params.cardSpec) {
    const card = await renderBrandedCard({
      projectPath,
      spec: params.cardSpec,
      truth: bundle.productTruth,
      outRelPath: params.outRelPath,
      renderAdapter: params.renderAdapter,
    });
    if (card) assets.push(card);
  }

  const uploadedPaths: string[] = [];
  for (const asset of assets) {
    const up = await uploadWorkspaceMediaAsset({
      projectPath,
      projectName,
      relPath: asset.relPath,
      bytes: asset.bytes,
      emitUiEvent,
    });
    if (up.uploaded) uploadedPaths.push(up.path);
  }
  return { assets, uploadedPaths };
}
