import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { agentaProvisioner, type AgentaSessionHint } from "./agenta-provisioner";
import type { AgentaServiceAuth } from "./company-agenta-proxies";
import type { CompanyAgentSummary } from "./company-service";
import {
  buildSeedDashboard,
  DASHBOARD_DEPARTMENTS,
  normalizeDashboard,
  resolveDashboardDepartment,
  resolveDepartmentOwnerAgent,
  type DepartmentDashboard,
  type DepartmentDashboardSummary,
} from "./dashboard-schema";
import {
  assertNoSymlinkChain,
  isProtectedWorkspaceRelPath,
  normalizeWorkspaceRelPath,
} from "./local-workspace-executor";
import { getMediaMimeType } from "./media-engine";
import type { ResolvedAgentMeta } from "./templates";

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

async function readLocalCompanySummary(
  projectPath: string,
  projectName: string
): Promise<{
  companyName: string;
  tagline?: string;
  agents?: CompanyAgentSummary[];
}> {
  const fallbackName =
    projectName
      .split(/[-_]+/)
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ")
      .trim() || projectName;
  const companyFilePath = path.join(projectPath, ".80degrees_company.json");
  if (!fsSync.existsSync(companyFilePath)) {
    return { companyName: fallbackName };
  }
  try {
    const raw = JSON.parse(await fs.readFile(companyFilePath, "utf-8"));
    if (!isPlainRecord(raw)) return { companyName: fallbackName };
    return {
      companyName:
        typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : fallbackName,
      tagline: typeof raw.tagline === "string" ? raw.tagline : undefined,
      agents: Array.isArray(raw.agents) ? (raw.agents as CompanyAgentSummary[]) : undefined,
    };
  } catch {
    return { companyName: fallbackName };
  }
}

export async function getCompanyDepartmentDashboard(params: {
  projectPath: string;
  projectName: string;
  rawDept: string;
  sessionHint?: AgentaSessionHint;
  auth: AgentaServiceAuth | null;
  inMemoryDashboards: Map<string, DepartmentDashboard>;
  isDeleting: boolean;
}): Promise<{
  dashboard: DepartmentDashboard;
  source: "agenta_mount" | "seed";
  ownerWorkflowId?: string;
}> {
  const { projectPath, projectName, rawDept, sessionHint, auth, inMemoryDashboards, isDeleting } =
    params;
  const dept = resolveDashboardDepartment(rawDept);
  if (!dept) {
    throw new Error(`Unknown dashboard department: "${rawDept}"`);
  }

  const meta = await readLocalCompanySummary(projectPath, projectName);
  let activeAgents: Array<Partial<ResolvedAgentMeta>> | undefined = meta.agents;

  if (auth) {
    const liveAgents = await agentaProvisioner.fetchLiveProjectAgents(auth.projId, {
      apiKey: auth.apiKey,
      accessToken: sessionHint?.accessToken,
    });
    if (Array.isArray(liveAgents) && liveAgents.length > 0) {
      activeAgents = liveAgents;
    }
  }

  const owner = resolveDepartmentOwnerAgent(dept, activeAgents);
  const memKey = `${path.resolve(projectPath)}::${dept}`;
  const dashboardFileAbs = path.join(projectPath, "company", "dashboards", `${dept}.json`);

  if (fsSync.existsSync(dashboardFileAbs)) {
    try {
      const rawContent = await fs.readFile(dashboardFileAbs, "utf-8");
      const dashboard = normalizeDashboard(dept, rawContent, {
        companyName: meta.companyName,
        projectDescription: meta.tagline,
        ownerAgentId: owner?.id,
      });
      inMemoryDashboards.set(memKey, dashboard);
      return {
        dashboard,
        source: "agenta_mount",
        ownerWorkflowId: owner?.workflowId,
      };
    } catch {}
  }

  if (isDeleting || !fsSync.existsSync(projectPath)) {
    const fallbackSeed = buildSeedDashboard(dept, meta.companyName, meta.tagline, owner?.id);
    return {
      dashboard: fallbackSeed,
      source: "seed",
      ownerWorkflowId: owner?.workflowId,
    };
  }

  const seed =
    inMemoryDashboards.get(memKey) ||
    buildSeedDashboard(dept, meta.companyName, meta.tagline, owner?.id);
  try {
    await fs.mkdir(path.dirname(dashboardFileAbs), { recursive: true });
    await fs.writeFile(dashboardFileAbs, JSON.stringify(seed, null, 2), {
      encoding: "utf-8",
      flag: "wx",
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "EEXIST") {
      try {
        const existingRaw = await fs.readFile(dashboardFileAbs, "utf-8");
        const dashboard = normalizeDashboard(dept, existingRaw, {
          companyName: meta.companyName,
          projectDescription: meta.tagline,
          ownerAgentId: owner?.id,
        });
        inMemoryDashboards.set(memKey, dashboard);
        return {
          dashboard,
          source: "agenta_mount",
          ownerWorkflowId: owner?.workflowId,
        };
      } catch {}
    }
  }
  inMemoryDashboards.set(memKey, seed);
  return {
    dashboard: seed,
    source: "seed",
    ownerWorkflowId: owner?.workflowId,
  };
}

export async function listCompanyDepartmentDashboards(params: {
  projectPath: string;
  projectName: string;
  sessionHint?: AgentaSessionHint;
  auth: AgentaServiceAuth | null;
  inMemoryDashboards: Map<string, DepartmentDashboard>;
  isDeleting: boolean;
}): Promise<DepartmentDashboardSummary[]> {
  return await Promise.all(
    DASHBOARD_DEPARTMENTS.map(async (dept) => {
      const { dashboard, source, ownerWorkflowId } = await getCompanyDepartmentDashboard({
        ...params,
        rawDept: dept,
      });
      return {
        department: dashboard.department,
        title: dashboard.title,
        subtitle: dashboard.subtitle,
        updatedAt: dashboard.updatedAt,
        summary: dashboard.summary,
        mountFilePath: dashboard.mountFilePath,
        ownerAgentId: dashboard.ownerAgentId,
        ownerWorkflowId,
        kpiCount: dashboard.kpis.length,
        sectionCount: dashboard.sections.length,
        source,
      };
    })
  );
}

export async function saveCompanyDepartmentDashboard(params: {
  projectPath: string;
  projectName: string;
  rawDept: string;
  rawPayload: unknown;
  sessionHint?: AgentaSessionHint;
  auth: AgentaServiceAuth | null;
  inMemoryDashboards: Map<string, DepartmentDashboard>;
}): Promise<{
  dashboard: DepartmentDashboard;
  persistedToAgenta: boolean;
  ownerWorkflowId?: string;
}> {
  const { projectPath, projectName, rawDept, rawPayload, sessionHint, auth, inMemoryDashboards } =
    params;
  const dept = resolveDashboardDepartment(rawDept);
  if (!dept) {
    throw new Error(`Unknown dashboard department: "${rawDept}"`);
  }

  const meta = await readLocalCompanySummary(projectPath, projectName);
  let activeAgents: Array<Partial<ResolvedAgentMeta>> | undefined = meta.agents;
  if (auth) {
    const liveAgents = await agentaProvisioner.fetchLiveProjectAgents(auth.projId, {
      apiKey: auth.apiKey,
      accessToken: sessionHint?.accessToken,
    });
    if (Array.isArray(liveAgents) && liveAgents.length > 0) {
      activeAgents = liveAgents;
    }
  }

  const owner = resolveDepartmentOwnerAgent(dept, activeAgents);
  const normalized = normalizeDashboard(dept, rawPayload, {
    companyName: meta.companyName,
    projectDescription: meta.tagline,
    ownerAgentId: owner?.id,
  });
  const dashboard: DepartmentDashboard = {
    ...normalized,
    updatedAt: new Date().toISOString(),
  };

  const memKey = `${path.resolve(projectPath)}::${dept}`;
  inMemoryDashboards.set(memKey, dashboard);

  let persistedToWorkspace = false;
  try {
    const dashboardFileAbs = path.join(projectPath, "company", "dashboards", `${dept}.json`);
    await assertNoSymlinkChain(projectPath, dashboardFileAbs);
    await fs.mkdir(path.dirname(dashboardFileAbs), { recursive: true });
    const tmpFile = `${dashboardFileAbs}.crbn-tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmpFile, JSON.stringify(dashboard, null, 2), "utf-8");
    await fs.rename(tmpFile, dashboardFileAbs);
    persistedToWorkspace = true;
  } catch {}

  return {
    dashboard,
    persistedToAgenta: persistedToWorkspace,
    ownerWorkflowId: owner?.workflowId,
  };
}

export async function getCompanyDepartmentArtifact(params: {
  projectPath: string;
  rawDept: string;
  artifactPath: string;
  explicitAgentId?: string;
}): Promise<{
  found: boolean;
  path: string;
  content?: string;
}> {
  const { projectPath, rawDept, artifactPath, explicitAgentId } = params;
  const dept = resolveDashboardDepartment(rawDept) || "hq";
  let normalizedRel = "";
  try {
    const resolved = normalizeWorkspaceRelPath(projectPath, artifactPath);
    normalizedRel = resolved.relPath;
  } catch {
    return { found: false, path: "" };
  }
  if (!normalizedRel || isProtectedWorkspaceRelPath(normalizedRel)) {
    return { found: false, path: "" };
  }

  const agentKeys = Array.from(new Set([explicitAgentId, dept, "ops"].filter(Boolean) as string[]));
  const barePath = artifactPath
    .replace(/^\/+/, "")
    .replace(/^\.\/+/, "")
    .replace(/^agent-files\/+/, "");
  const localCandidates: string[] = [
    path.join(projectPath, normalizedRel),
    path.join(projectPath, "company", barePath),
    path.join(projectPath, ".80degrees", "vault", barePath),
    path.join(projectPath, ".80degrees", "company", "vault", barePath),
    path.join(projectPath, ".80degrees", barePath),
    path.join(projectPath, barePath.replace(/^project\/+/, "")),
  ];
  for (const ak of agentKeys) {
    const safeKey = ak.replace(/[^a-zA-Z0-9._-]/g, "-");
    localCandidates.push(
      path.join(projectPath, ".80degrees", "mounts", safeKey, "agent-files", barePath),
      path.join(projectPath, ".80degrees", "mounts", safeKey, barePath)
    );
  }

  const safeProjectRoot = path.resolve(projectPath);
  for (const candidate of localCandidates) {
    const resolved = path.resolve(candidate);
    if (resolved !== safeProjectRoot && !resolved.startsWith(safeProjectRoot + path.sep)) {
      continue;
    }
    if (fsSync.existsSync(resolved)) {
      try {
        await assertNoSymlinkChain(safeProjectRoot, resolved);
        const stat = await fs.stat(resolved);
        if (stat.isFile()) {
          const content = await fs.readFile(resolved, "utf-8");
          return {
            found: true,
            path: normalizedRel,
            content,
          };
        }
      } catch {}
    }
  }

  return { found: false, path: normalizedRel };
}

export async function getCompanyDepartmentArtifactBytes(params: {
  projectPath: string;
  artifactPath: string;
}): Promise<{
  found: boolean;
  path: string;
  bytes?: Uint8Array;
  contentType?: string;
}> {
  const { projectPath, artifactPath } = params;
  let normalizedRel = "";
  try {
    normalizedRel = normalizeWorkspaceRelPath(projectPath, artifactPath).relPath;
  } catch {
    return { found: false, path: "" };
  }
  if (!normalizedRel || isProtectedWorkspaceRelPath(normalizedRel)) {
    return { found: false, path: "" };
  }

  const barePath = artifactPath.replace(/^\/+/, "").replace(/^agent-files\/+/, "");
  const guessedMime = getMediaMimeType(normalizedRel) || "application/octet-stream";
  const localCandidates = [
    path.join(projectPath, normalizedRel),
    path.join(projectPath, "company", barePath),
    path.join(projectPath, ".80degrees", barePath),
    ...(barePath.startsWith("project/screenshots/") || barePath.startsWith("company/screenshots/")
      ? [
          path.join(projectPath, "company", "screenshots", path.basename(barePath)),
          path.join(projectPath, ".80degrees", "screenshots", path.basename(barePath)),
        ]
      : []),
  ];
  const safeProjectRoot = path.resolve(projectPath);
  for (const candidate of localCandidates) {
    const resolved = path.resolve(candidate);
    if (!resolved.startsWith(safeProjectRoot + path.sep)) continue;
    if (fsSync.existsSync(resolved)) {
      try {
        await assertNoSymlinkChain(safeProjectRoot, resolved);
        const st = await fs.stat(resolved);
        if (!st.isFile()) continue;
        const bytes = new Uint8Array(await fs.readFile(resolved));
        return {
          found: true,
          path: normalizedRel,
          bytes,
          contentType: guessedMime,
        };
      } catch {}
    }
  }

  return { found: false, path: normalizedRel };
}
