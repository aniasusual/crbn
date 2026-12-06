import * as crypto from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  agentaProvisioner,
  DEFAULT_AGENTA_API_URL,
  DEFAULT_AGENTA_AUTH_KEY,
} from "./agenta-provisioner";
import { closeCompanyStateDb } from "./company-state-db";
import { purgeCrbnGatewayTenant } from "./crbn-gateway-sync";
import {
  getCoreDb,
  getTracingDb,
  isPostgresConfigured,
  isTracingPostgresConfigured,
} from "./db";
import { logCompany } from "./logger";
import { isValidUuid } from "./templates";
import {
  isCompanyTestIsolationEnabled,
  isSyntheticTestId,
} from "./company-runtime-config";

export interface PendingCompanyDeleteEntry {
  agentaProjectId: string;
  agentaApiKey?: string;
  agentaUserId?: string;
  projectName: string;
  apiUrl?: string;
  addedAt: string;
}

export interface DeleteCompanyOptions {
  preserveSourceRepo?: boolean;
}

function getPendingDeletesFilePath(): string | null {
  const custom = process.env.CRBN_PENDING_DELETES_PATH?.trim();
  if (custom) return path.resolve(custom);
  if (isCompanyTestIsolationEnabled()) {
    return null;
  }
  return path.join(os.homedir(), ".80degrees", "pending_company_deletes.json");
}

async function readPendingCompanyDeletes(): Promise<PendingCompanyDeleteEntry[]> {
  const filePath = getPendingDeletesFilePath();
  if (!filePath || !fsSync.existsSync(filePath)) return [];
  try {
    const raw = await fs.readFile(filePath, "utf-8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is PendingCompanyDeleteEntry =>
        Boolean(
          item &&
            typeof item === "object" &&
            typeof item.agentaProjectId === "string" &&
            item.agentaProjectId.trim()
        )
    );
  } catch {
    return [];
  }
}

async function writePendingCompanyDeletes(entries: PendingCompanyDeleteEntry[]): Promise<void> {
  const filePath = getPendingDeletesFilePath();
  if (!filePath) return;
  if (entries.length === 0) {
    if (fsSync.existsSync(filePath)) {
      await fs.rm(filePath, { force: true }).catch(() => {});
    }
    return;
  }
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(entries, null, 2), "utf-8");
  await fs.rename(tmpPath, filePath);
}

export async function enqueuePendingCompanyDelete(
  entry: PendingCompanyDeleteEntry
): Promise<void> {
  if (isSyntheticTestId(entry.agentaProjectId)) {
    return;
  }
  if (!getPendingDeletesFilePath()) return;
  const existing = await readPendingCompanyDeletes();
  const filtered = existing.filter((item) => item.agentaProjectId !== entry.agentaProjectId);
  filtered.push(entry);
  await writePendingCompanyDeletes(filtered);
}

function hasGitTrackedCompanyFiles(projectPath: string): boolean {
  try {
    if (!fsSync.existsSync(path.join(projectPath, ".git"))) return false;
    const proc = Bun.spawnSync(["git", "-C", projectPath, "ls-files", "--", "company"], {
      stdout: "pipe",
      stderr: "ignore",
    });
    if (proc.exitCode !== 0) return true;
    const out = Buffer.from(proc.stdout).toString("utf-8").trim();
    return out.length > 0;
  } catch {
    return true;
  }
}

export async function removeLocalCompanyFiles(
  projectPath: string,
  preserveSourceRepo = false
): Promise<void> {
  const companyFilePath = path.join(projectPath, ".80degrees_company.json");
  const companyStatePath = path.join(projectPath, ".80degrees_company_state.json");
  const dot80Dir = path.join(projectPath, ".80degrees");
  const companyDir = path.join(projectPath, "company");

  closeCompanyStateDb(projectPath);
  for (const rootMeta of [companyFilePath, companyStatePath]) {
    if (fsSync.existsSync(rootMeta)) {
      await fs.rm(rootMeta, { force: true }).catch(() => {});
    }
  }

  if (fsSync.existsSync(dot80Dir)) {
    for (const sub of [
      "vault",
      "tools",
      "mounts",
      "screenshots",
      "company-sessions",
      "cache",
      "blackboard-cache.json",
      "company.sqlite",
      "company.sqlite-wal",
      "company.sqlite-shm",
    ]) {
      const subAbs = path.join(dot80Dir, sub);
      if (fsSync.existsSync(subAbs)) {
        await fs.rm(subAbs, { recursive: true, force: true }).catch(() => {});
      }
    }
    try {
      const remDot = await fs.readdir(dot80Dir);
      if (remDot.length === 0) {
        await fs.rmdir(dot80Dir);
      }
    } catch {}
  }

  if (!fsSync.existsSync(companyDir)) return;

  if (!preserveSourceRepo) {
    await fs.rm(companyDir, { recursive: true, force: true });
    return;
  }

  if (hasGitTrackedCompanyFiles(projectPath)) {
    logCompany("Service", `Preserving "${companyDir}" because Git tracks files inside company/`);
    return;
  }

  for (const generatedEntry of [
    "COMPANY.md",
    "CODEBASE_MAP.md",
    "GIT_HISTORY.md",
    "PRODUCT_TRUTH.json",
    ".tools",
    "agents",
    "custom",
    "dashboards",
    "artifacts",
    "screenshots",
  ]) {
    const target = path.join(companyDir, generatedEntry);
    if (fsSync.existsSync(target)) {
      await fs.rm(target, { recursive: true, force: true });
    }
  }
  try {
    const remaining = await fs.readdir(companyDir);
    if (remaining.length === 0) {
      await fs.rmdir(companyDir);
    }
  } catch {}
}

function isLocalhostApiUrl(apiUrl: string): boolean {
  try {
    const parsed = new URL(apiUrl);
    return (
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "::1"
    );
  } catch {
    return false;
  }
}

async function purgeLocalTracingDbRows(agentaProjectId: string): Promise<void> {
  if (!isValidUuid(agentaProjectId) || !isTracingPostgresConfigured()) return;
  try {
    const dbTracing = getTracingDb();
    await dbTracing`DELETE FROM spans WHERE project_id = ${agentaProjectId}`.catch(() => {});
    await dbTracing`DELETE FROM events WHERE project_id = ${agentaProjectId}`.catch(() => {});
    await dbTracing`DELETE FROM records WHERE project_id = ${agentaProjectId}`.catch(() => {});
    await dbTracing`DELETE FROM session_sequence_cursors WHERE project_id = ${agentaProjectId}`.catch(
      () => {}
    );
  } catch {}
}

export async function purgeAgentaProjectData(params: {
  agentaProjectId: string;
  agentaApiKey?: string;
  agentaUserId?: string;
  projectName: string;
  apiUrlOverride?: string;
}): Promise<{ purged: boolean; networkReachable: boolean }> {
  const { agentaProjectId, projectName } = params;
  const apiUrl = (
    params.apiUrlOverride ||
    process.env.AGENTA_API_URL ||
    DEFAULT_AGENTA_API_URL
  ).replace(/\/$/, "");
  const authKey = process.env.AGENTA_AUTH_KEY || DEFAULT_AGENTA_AUTH_KEY;

  let userAuthHeader = params.agentaApiKey ? `ApiKey ${params.agentaApiKey}` : undefined;
  if (!userAuthHeader && isValidUuid(agentaProjectId)) {
    userAuthHeader = await agentaProvisioner
      .resolveProjectAuthHeader(agentaProjectId, {
        userId: params.agentaUserId,
        apiKey: params.agentaApiKey,
      })
      .catch(() => undefined);
  }

  let networkReachable = false;
  const markResponse = (res: Response): Response => {
    if (res.status < 500) {
      networkReachable = true;
    }
    return res;
  };

  const encodedProjId = encodeURIComponent(agentaProjectId);

  if (userAuthHeader) {
    const seenSessionIds = new Set<string>();
    for (let page = 0; page < 10; page++) {
      try {
        const sessRes = markResponse(
          await fetch(`${apiUrl}/sessions/query?project_id=${encodedProjId}`, {
            method: "POST",
            headers: {
              Authorization: userAuthHeader,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              include_archived: true,
              windowing: { limit: 100 },
            }),
            signal: AbortSignal.timeout(3500),
          })
        );
        if (!sessRes.ok) break;
        const sessData = (await sessRes.json().catch(() => null)) as {
          sessions?: Array<{ session_id?: string; id?: string }>;
        } | null;
        const sessions = Array.isArray(sessData?.sessions) ? sessData.sessions : [];
        const batchIds: string[] = [];
        for (const s of sessions) {
          const sid = String(s?.session_id || s?.id || "").trim();
          if (sid && !seenSessionIds.has(sid)) {
            seenSessionIds.add(sid);
            batchIds.push(sid);
          }
        }
        if (batchIds.length === 0) break;
        await Promise.allSettled(
          batchIds.map(async (sid) => {
            const delRes = await fetch(
              `${apiUrl}/sessions/?project_id=${encodedProjId}&session_id=${encodeURIComponent(
                sid
              )}`,
              {
                method: "DELETE",
                headers: { Authorization: userAuthHeader! },
                signal: AbortSignal.timeout(3500),
              }
            );
            markResponse(delRes);
          })
        );
        if (sessions.length < 100) break;
      } catch {
        break;
      }
    }

    if (isLocalhostApiUrl(apiUrl) && isPostgresConfigured() && isValidUuid(agentaProjectId)) {
      try {
        const dbCore = getCoreDb();
        const mountSessRows = (await dbCore`
          SELECT DISTINCT session_id
          FROM mounts
          WHERE project_id = ${agentaProjectId}
            AND session_id IS NOT NULL
        `) as unknown as Array<{ session_id?: string }>;
        const extraSessionIds = (mountSessRows || [])
          .map((r) => String(r?.session_id || "").trim())
          .filter((sid) => sid && !seenSessionIds.has(sid));
        if (extraSessionIds.length > 0) {
          await Promise.allSettled(
            extraSessionIds.map(async (sid) => {
              seenSessionIds.add(sid);
              const delRes = await fetch(
                `${apiUrl}/sessions/?project_id=${encodedProjId}&session_id=${encodeURIComponent(
                  sid
                )}`,
                {
                  method: "DELETE",
                  headers: { Authorization: userAuthHeader! },
                  signal: AbortSignal.timeout(3500),
                }
              );
              markResponse(delRes);
            })
          );
        }
      } catch {}
    }

    try {
      const mountsRes = markResponse(
        await fetch(`${apiUrl}/mounts/query?project_id=${encodedProjId}&include_archived=true`, {
          method: "POST",
          headers: {
            Authorization: userAuthHeader,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ mount: { include_archived: true } }),
          signal: AbortSignal.timeout(3500),
        })
      );
      if (mountsRes.ok) {
        const mountsData = (await mountsRes.json().catch(() => null)) as {
          mounts?: Array<{ id?: string }>;
        } | null;
        const mounts = Array.isArray(mountsData?.mounts) ? mountsData.mounts : [];
        await Promise.allSettled(
          mounts.map(async (m) => {
            const mountId = String(m?.id || "").trim();
            if (!mountId) return;
            const encodedMountId = encodeURIComponent(mountId);
            const filesRes = markResponse(
              await fetch(
                `${apiUrl}/mounts/${encodedMountId}/files?project_id=${encodedProjId}&git_aware=false`,
                {
                  headers: { Authorization: userAuthHeader! },
                  signal: AbortSignal.timeout(3500),
                }
              )
            );
            if (!filesRes.ok) return;
            const filesData = (await filesRes.json().catch(() => null)) as {
              files?: Array<{ path?: string }>;
            } | null;
            const topSegments = new Set<string>();
            for (const entry of filesData?.files || []) {
              const cleanRel = String(entry?.path || "").replace(/^\/+/, "");
              const top = cleanRel.split("/")[0]?.trim();
              if (top) topSegments.add(top);
            }
            await Promise.allSettled(
              Array.from(topSegments).map(async (topPath) => {
                const delFileRes = await fetch(
                  `${apiUrl}/mounts/${encodedMountId}/files?project_id=${encodedProjId}&path=${encodeURIComponent(
                    topPath
                  )}`,
                  {
                    method: "DELETE",
                    headers: { Authorization: userAuthHeader! },
                    signal: AbortSignal.timeout(3500),
                  }
                );
                markResponse(delFileRes);
              })
            );
          })
        );
      }
    } catch {}

    try {
      const spansRes = markResponse(
        await fetch(`${apiUrl}/tracing/spans/query?project_id=${encodedProjId}`, {
          method: "POST",
          headers: {
            Authorization: userAuthHeader,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({}),
          signal: AbortSignal.timeout(3500),
        })
      );
      if (spansRes.ok) {
        const spansData = (await spansRes.json().catch(() => null)) as {
          spans?: Array<{ trace_id?: string }>;
          traces?: Record<string, unknown>;
        } | null;
        const traceIds = new Set<string>();
        for (const sp of spansData?.spans || []) {
          const tid = String(sp?.trace_id || "").trim();
          if (tid) traceIds.add(tid);
        }
        if (spansData?.traces && typeof spansData.traces === "object") {
          for (const tid of Object.keys(spansData.traces)) {
            if (tid.trim()) traceIds.add(tid.trim());
          }
        }
        await Promise.allSettled(
          Array.from(traceIds).map(async (tid) => {
            const encodedTid = encodeURIComponent(tid);
            const delTraceRes = markResponse(
              await fetch(`${apiUrl}/tracing/traces/${encodedTid}?project_id=${encodedProjId}`, {
                method: "DELETE",
                headers: { Authorization: userAuthHeader! },
                signal: AbortSignal.timeout(3500),
              })
            );
            if (delTraceRes.status === 404 || delTraceRes.status === 405) {
              const fallbackRes = await fetch(
                `${apiUrl}/traces/${encodedTid}?project_id=${encodedProjId}`,
                {
                  method: "DELETE",
                  headers: { Authorization: userAuthHeader! },
                  signal: AbortSignal.timeout(3500),
                }
              );
              markResponse(fallbackRes);
            }
          })
        );
      }
    } catch {}
  }

  let projectDeleted = false;

  if (userAuthHeader) {
    try {
      const userDelRes = markResponse(
        await fetch(`${apiUrl}/projects/${encodedProjId}`, {
          method: "DELETE",
          headers: { Authorization: userAuthHeader },
          signal: AbortSignal.timeout(3500),
        })
      );
      if (userDelRes.ok) {
        projectDeleted = true;
      }
    } catch {}
  }

  if (!projectDeleted && authKey) {
    try {
      const adminDelRes = markResponse(
        await fetch(`${apiUrl}/admin/simple/accounts/projects/${encodedProjId}`, {
          method: "DELETE",
          headers: { Authorization: `Access ${authKey}` },
          signal: AbortSignal.timeout(3500),
        })
      );
      if (adminDelRes.ok || adminDelRes.status === 404) {
        projectDeleted = true;
      }
    } catch (apiErr) {
      logCompany(
        "Service",
        `Could not delete Agenta project "${projectName}" (${agentaProjectId}) via Admin API:`,
        apiErr
      );
    }
  }

  const isLocalTarget = isLocalhostApiUrl(apiUrl);
  if (!projectDeleted && networkReachable && isLocalTarget && isPostgresConfigured()) {
    try {
      const dbCore = getCoreDb();
      await dbCore`DELETE FROM session_turns WHERE project_id = ${agentaProjectId}`.catch(() => {});
      await dbCore`DELETE FROM projects WHERE id = ${agentaProjectId} AND is_default = false`;
      projectDeleted = true;
    } catch (err) {
      console.warn("[CompanyService] Could not delete company project from Agenta DB:", err);
    }
  }

  if (projectDeleted && isLocalTarget) {
    await purgeLocalTracingDbRows(agentaProjectId);
    if (networkReachable) {
      await Bun.sleep(250);
      await purgeLocalTracingDbRows(agentaProjectId);
    }
  }

  await purgeCrbnGatewayTenant(agentaProjectId).catch(() => false);
  return { purged: projectDeleted, networkReachable };
}

export async function flushPendingCompanyDeleteQueue(): Promise<number> {
  const pending = await readPendingCompanyDeletes();
  if (pending.length === 0) return 0;

  const remaining: PendingCompanyDeleteEntry[] = [];
  let purgedCount = 0;
  for (const entry of pending) {
    const res = await purgeAgentaProjectData({
      agentaProjectId: entry.agentaProjectId,
      agentaApiKey: entry.agentaApiKey,
      agentaUserId: entry.agentaUserId,
      projectName: entry.projectName,
      apiUrlOverride: entry.apiUrl,
    });
    if (res.purged) {
      purgedCount++;
    } else {
      remaining.push(entry);
    }
  }
  await writePendingCompanyDeletes(remaining);
  return purgedCount;
}
