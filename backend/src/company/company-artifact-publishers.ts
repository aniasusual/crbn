import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { CompanyEventTopic } from "./company-events";
import {
  buildSeedDashboard,
  normalizeDashboard,
  type DepartmentDashboard,
} from "./dashboard-schema";
import {
  readCompanyReleaseState,
  recordCompanyReleaseWatermark,
  type CompanyReleaseState,
} from "./leads-service";
import {
  invalidateMaterializedWorkspaceCache,
  isProtectedWorkspaceRelPath,
  normalizeWorkspaceRelPath,
} from "./local-workspace-executor";
import { buildProjectContextBundle } from "./project-context";
import type { CompanyInfo, GithubReleaseBridge } from "./company-service";

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

async function resolveCurrentGitShortHead(projectPath: string): Promise<string | null> {
  if (!fsSync.existsSync(path.join(projectPath, ".git"))) return null;
  try {
    const proc = Bun.spawn(["git", "rev-parse", "--short=8", "HEAD"], {
      cwd: projectPath,
      stdout: "pipe",
      stderr: "pipe",
    });
    const out = (await new Response(proc.stdout).text()).trim();
    const code = await proc.exited;
    return code === 0 && out ? out : null;
  } catch {
    return null;
  }
}

async function upsertLatestReleaseOnDashboards(params: {
  projectPath: string;
  projectName: string;
  info: { version: string; summary: string; markdownPath: string };
  inMemoryDashboards: Map<string, DepartmentDashboard>;
  emitUiEvent: (payload: Record<string, unknown>) => void;
}): Promise<void> {
  const { projectPath, projectName, info, inMemoryDashboards, emitUiEvent } = params;
  const dashboardsDir = path.join(projectPath, "company", "dashboards");
  await fs.mkdir(dashboardsDir, { recursive: true });
  const now = new Date().toISOString();
  for (const dept of ["hq", "growth"] as const) {
    const filePath = path.join(dashboardsDir, `${dept}.json`);
    let rawDash: Record<string, unknown> | null = null;
    if (fsSync.existsSync(filePath)) {
      try {
        rawDash = JSON.parse(await fs.readFile(filePath, "utf-8")) as Record<string, unknown>;
      } catch {}
    }
    const base = normalizeDashboard(dept, rawDash || buildSeedDashboard(dept, projectName));
    let artSection = base.sections.find(
      (s): s is Extract<typeof s, { type: "artifact_list" }> => s.type === "artifact_list"
    );
    if (!artSection) {
      artSection = {
        id: "latest-deliverables",
        type: "artifact_list",
        title: "Latest Deliverables & Releases",
        items: [],
      };
      base.sections.push(artSection);
    }
    const entryTitle = info.summary
      ? `Release ${info.version} — ${info.summary.slice(0, 90)}`
      : `Release Notes (${info.version})`;
    const existingIdx = artSection.items.findIndex(
      (it) => it.id === "latest-changelog" || it.path === info.markdownPath
    );
    const updatedItem = {
      id: "latest-changelog",
      title: entryTitle,
      path: info.markdownPath,
      kind: "release_notes",
      owner: "RM",
      updatedAt: now,
    };
    if (existingIdx >= 0) {
      artSection.items[existingIdx] = updatedItem;
    } else {
      artSection.items.unshift(updatedItem);
    }
    base.updatedAt = now;
    await fs.writeFile(filePath, JSON.stringify(base, null, 2), "utf-8");
    inMemoryDashboards.set(`${path.resolve(projectPath)}::${dept}`, base);
    emitUiEvent({
      type: "company_dashboard_updated",
      project: projectName,
      department: dept,
      timestamp: Date.now(),
    });
  }
}

export async function publishReleaseNotesArtifactEffects(params: {
  projectPath: string;
  projectName: string;
  enrichedArtifact: Record<string, unknown>;
  actorRole?: string | null;
  inMemoryDashboards: Map<string, DepartmentDashboard>;
  emitUiEvent: (payload: Record<string, unknown>) => void;
  emitProjectEvent: (evt: {
    topic: CompanyEventTopic;
    producer: string;
    actorRole?: string | null;
    hop_count?: number;
    correlation_id?: string;
    payload?: Record<string, unknown>;
  }) => Promise<unknown>;
}): Promise<CompanyReleaseState> {
  const { projectPath, projectName, enrichedArtifact } = params;
  const data = isPlainRecord(enrichedArtifact.data) ? enrichedArtifact.data : {};
  const rawEndCommit =
    (typeof data.end_commit === "string" && data.end_commit.trim()) ||
    (typeof data.commit_range === "string" && data.commit_range.includes("..")
      ? data.commit_range.split("..").pop()?.trim() || ""
      : typeof data.commit_range === "string"
      ? data.commit_range.trim()
      : "");
  const resolvedCommit =
    rawEndCommit && rawEndCommit !== "HEAD" && /^[0-9a-f]{6,40}$/i.test(rawEndCommit)
      ? rawEndCommit
      : (await resolveCurrentGitShortHead(projectPath)) || rawEndCommit || null;
  const version =
    (typeof data.version === "string" && data.version.trim()) ||
    String(enrichedArtifact.title || "Release");
  const summary = typeof data.summary === "string" ? data.summary.trim() : "";
  const markdownPath =
    (typeof data.markdown_path === "string" && data.markdown_path.trim()) ||
    "company/CHANGELOG.md";

  const releaseState = await recordCompanyReleaseWatermark(projectPath, {
    version,
    commit: resolvedCommit,
    commit_range: typeof data.commit_range === "string" ? data.commit_range : null,
    summary,
  });
  invalidateMaterializedWorkspaceCache(projectPath);

  await upsertLatestReleaseOnDashboards({
    projectPath,
    projectName,
    info: { version, summary, markdownPath },
    inMemoryDashboards: params.inMemoryDashboards,
    emitUiEvent: params.emitUiEvent,
  }).catch(() => {});

  const explicitHop =
    typeof data.hop_count === "number" && Number.isFinite(data.hop_count)
      ? data.hop_count
      : typeof data.hopCount === "number" && Number.isFinite(data.hopCount)
      ? data.hopCount
      : undefined;
  const explicitCorr =
    typeof data.correlation_id === "string" && data.correlation_id.trim()
      ? data.correlation_id.trim()
      : typeof data.correlationId === "string" && data.correlationId.trim()
      ? data.correlationId.trim()
      : undefined;
  await params
    .emitProjectEvent({
      topic: "release_notes.published",
      producer: String(data.agent_role || enrichedArtifact.agent_role || "changelog"),
      actorRole: params.actorRole,
      hop_count: explicitHop,
      correlation_id: explicitCorr,
      payload: {
        artifact_id: enrichedArtifact.id || null,
        version,
        commit: resolvedCommit,
        commit_range: data.commit_range || null,
        summary,
        features: Array.isArray(data.features) ? data.features : [],
        improvements: Array.isArray(data.improvements) ? data.improvements : [],
        fixes: Array.isArray(data.fixes) ? data.fixes : [],
        markdown_path: markdownPath,
      },
    })
    .catch(() => {});

  return releaseState;
}

function normalizeCreativeMediaRelPath(projectPath: string, rawPath: unknown): string | null {
  if (typeof rawPath !== "string" || !rawPath.trim()) return null;
  try {
    const trimmed = rawPath.trim().replace(/^agent-files\/+/, "").replace(/^\/+/, "");
    const withCompany = trimmed.startsWith("company/") ? trimmed : `company/${trimmed}`;
    const norm = normalizeWorkspaceRelPath(projectPath, withCompany);
    if (!norm.relPath || isProtectedWorkspaceRelPath(norm.relPath)) return null;
    return norm.relPath;
  } catch {
    return null;
  }
}

export async function publishCreativeAssetArtifactEffects(params: {
  projectPath: string;
  projectName: string;
  enrichedArtifact: Record<string, unknown>;
  actorRole?: string | null;
  inMemoryDashboards: Map<string, DepartmentDashboard>;
  emitUiEvent: (payload: Record<string, unknown>) => void;
  emitProjectEvent: (evt: {
    topic: CompanyEventTopic;
    producer: string;
    actorRole?: string | null;
    hop_count?: number;
    correlation_id?: string;
    payload?: Record<string, unknown>;
  }) => Promise<unknown>;
}): Promise<{
  artifact_kind: string;
  media_files: string[];
  dashboard_path: string | null;
  event_emitted: boolean;
}> {
  const { projectPath, projectName, enrichedArtifact } = params;
  const data = isPlainRecord(enrichedArtifact.data) ? enrichedArtifact.data : {};
  const artifactKind = String(data.artifact_kind || "ad_creative").trim();
  const rawCandidates: unknown[] = [];
  for (const key of ["media_files", "media_paths", "slides", "assets"]) {
    const arr = data[key];
    if (Array.isArray(arr)) {
      for (const item of arr) {
        if (typeof item === "string") rawCandidates.push(item);
        else if (isPlainRecord(item) && typeof item.path === "string") {
          rawCandidates.push(item.path);
        }
      }
    }
  }
  for (const key of ["video_path", "image_path", "pdf_path", "artifact_path", "path"]) {
    if (typeof data[key] === "string") rawCandidates.push(data[key]);
  }

  const seen = new Set<string>();
  const mediaFiles: string[] = [];
  for (const candidate of rawCandidates) {
    const norm = normalizeCreativeMediaRelPath(projectPath, candidate);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      mediaFiles.push(norm);
    }
  }
  if (mediaFiles.length > 0 && isPlainRecord(enrichedArtifact.data)) {
    enrichedArtifact.data.media_files = mediaFiles;
  }

  const primaryPath = mediaFiles[0] || null;
  const title = String(enrichedArtifact.title || artifactKind).trim();
  const summary = typeof data.summary === "string" ? data.summary.trim() : "";
  const route = typeof data.route === "string" ? data.route.trim() : null;
  const aspectRatios = Array.isArray(data.aspect_ratios)
    ? data.aspect_ratios.filter((x): x is string => typeof x === "string")
    : [];

  if (primaryPath) {
    const dashboardsDir = path.join(projectPath, "company", "dashboards");
    await fs.mkdir(dashboardsDir, { recursive: true });
    const filePath = path.join(dashboardsDir, "growth.json");
    let rawDash: Record<string, unknown> | null = null;
    if (fsSync.existsSync(filePath)) {
      try {
        rawDash = JSON.parse(await fs.readFile(filePath, "utf-8")) as Record<string, unknown>;
      } catch {}
    }
    const now = new Date().toISOString();
    const base = normalizeDashboard("growth", rawDash || buildSeedDashboard("growth", projectName));
    let artSection = base.sections.find(
      (s): s is Extract<typeof s, { type: "artifact_list" }> => s.type === "artifact_list"
    );
    if (!artSection) {
      artSection = {
        id: "latest-deliverables",
        type: "artifact_list",
        title: "Latest Deliverables & Campaigns",
        items: [],
      };
      base.sections.push(artSection);
    }
    const itemId = `creative-${primaryPath
      .replace(/[^a-z0-9]+/gi, "-")
      .toLowerCase()
      .slice(-48)}`;
    const existingIdx = artSection.items.findIndex(
      (it) => it.id === itemId || it.path === primaryPath
    );
    const updatedItem = {
      id: itemId,
      title: summary ? `${title} — ${summary.slice(0, 80)}` : title,
      path: primaryPath,
      kind: artifactKind,
      owner: "CR",
      updatedAt: now,
    };
    if (existingIdx >= 0) {
      artSection.items[existingIdx] = updatedItem;
    } else {
      artSection.items.unshift(updatedItem);
    }
    base.updatedAt = now;
    await fs.writeFile(filePath, JSON.stringify(base, null, 2), "utf-8");
    params.inMemoryDashboards.set(`${path.resolve(projectPath)}::growth`, base);
    params.emitUiEvent({
      type: "company_dashboard_updated",
      project: projectName,
      department: "growth",
      timestamp: Date.now(),
    });
  }

  let eventEmitted = false;
  if (data.emit_event !== false) {
    const explicitHop =
      typeof data.hop_count === "number" && Number.isFinite(data.hop_count)
        ? data.hop_count
        : typeof data.hopCount === "number" && Number.isFinite(data.hopCount)
        ? data.hopCount
        : undefined;
    const explicitCorr =
      typeof data.correlation_id === "string" && data.correlation_id.trim()
        ? data.correlation_id.trim()
        : typeof data.correlationId === "string" && data.correlationId.trim()
        ? data.correlationId.trim()
        : undefined;
    await params
      .emitProjectEvent({
        topic: "campaign.assets_ready",
        producer: String(data.agent_role || enrichedArtifact.agent_role || "creative"),
        actorRole: params.actorRole,
        hop_count: explicitHop,
        correlation_id: explicitCorr,
        payload: {
          artifact_id: enrichedArtifact.id || null,
          artifact_kind: artifactKind,
          title,
          summary,
          route,
          aspect_ratios: aspectRatios,
          media_files: mediaFiles,
        },
      })
      .catch(() => {});
    eventEmitted = true;
  }

  return {
    artifact_kind: artifactKind,
    media_files: mediaFiles,
    dashboard_path: primaryPath ? "company/dashboards/growth.json" : null,
    event_emitted: eventEmitted,
  };
}

export async function getCompanyReleaseOverview(params: {
  projectPath: string;
  projectName: string;
  githubReleaseBridge?: GithubReleaseBridge;
}) {
  const { projectPath, projectName, githubReleaseBridge } = params;
  const bundle = await buildProjectContextBundle(projectPath, projectName);
  const releaseHistory = await readCompanyReleaseState(projectPath);
  const github = githubReleaseBridge
    ? await githubReleaseBridge.getReleaseContext(projectName).catch(() => ({
        connected: false,
        github_repo: null,
        github_url: null,
        latest_releases: [],
        recent_merged_prs: [],
      }))
    : {
        connected: false,
        github_repo: null,
        github_url: null,
        latest_releases: [],
        recent_merged_prs: [],
      };
  let autoTriggerOnCommit = false;
  const companyFilePath = path.join(projectPath, ".80degrees_company.json");
  if (fsSync.existsSync(companyFilePath)) {
    try {
      const raw = JSON.parse(await fs.readFile(companyFilePath, "utf-8")) as Partial<CompanyInfo>;
      autoTriggerOnCommit = Boolean(raw.autoTriggerOnCommit);
    } catch {}
  }
  return {
    release_state: bundle.productTruth.release_state,
    history: releaseHistory.history,
    auto_trigger_on_commit: autoTriggerOnCommit,
    github,
  };
}
