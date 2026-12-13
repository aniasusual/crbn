import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import {
  agentaProvisioner,
  DEFAULT_AGENTA_API_URL,
  resolveEffectiveAgentaAdminKey,
} from "./agenta-provisioner";
import type {
  CompanyInfo,
  CompanyService,
  EngineeringDispatchHandler,
  PreviewUrlResolver,
} from "./company-service";
import { renderPromptTemplate } from "../prompts/loader";
import { invalidateMaterializedWorkspaceCache } from "./local-workspace-executor";
import { logCompany } from "./logger";
import { validateSafePreviewBaseUrl } from "./media-engine";
import {
  capturePreviewScreenshots,
  resolvePreviewCaptureTarget,
  type PreviewCaptureAdapter,
} from "./preview-capture";
import { buildProjectContextBundle } from "./project-context";
import {
  BASELINE_COMPANY_AGENTS,
  LOCAL_ENGINEERING_UUID,
} from "./templates";

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

export interface BlackboardWatchHost {
  engineeringDispatcher: EngineeringDispatchHandler | undefined;
  previewUrlResolver: PreviewUrlResolver | undefined;
  deletingProjects: Map<string, number>;
  blackboardWatchers: Map<string, AbortController>;
  sseDispatchedTasks: Set<string>;
  isProjectDeleting: CompanyService["isProjectDeleting"];
  emitUiEvent: CompanyService["emitUiEvent"];
  emitAgentStatus: CompanyService["emitAgentStatus"];
  syncCompanyContext: CompanyService["syncCompanyContext"];
  syncGatewayForProject: (projectPath: string, projectName: string, forceWorkflowSync?: boolean) => Promise<void>;
  refreshAndBroadcastDashboard: CompanyService["refreshAndBroadcastDashboard"];
  scheduleContextSync: CompanyService["scheduleContextSync"];
  captureAndSyncPreviewScreenshots: CompanyService["captureAndSyncPreviewScreenshots"];
  produceDemoVideoAsset: CompanyService["produceDemoVideoAsset"];
  dispatchTaskToEngineering: CompanyService["dispatchTaskToEngineering"];
  shouldAutoTrigger: (company?: Partial<CompanyInfo> | null) => boolean;
  fetchBlockedTaskIds: (
    agentaProjectId: string,
    authCtx: { userId?: string; apiKey?: string; accessToken?: string }
  ) => Promise<Set<string>>;
  dispatchNewlyUnblockedTasks: (
    agentaProjectId: string,
    previouslyBlockedIds: Set<string>,
    activeAgents: CompanyInfo["agents"] | undefined,
    authCtx: { userId?: string; apiKey?: string; accessToken?: string },
    upstreamContext?: {
      completedTask?: Record<string, unknown> | null;
      milestoneStep?: { step_number: number; commit_hash: string; prompt: string } | null;
    },
    projectPath?: string
  ) => Promise<unknown[]>;
  canDispatchTaskTurn: (
    agentaProjectId: string,
    taskId: string,
    cooldownMs?: number,
    projectPath?: string
  ) => boolean;
  releaseTaskDispatchCooldown: (
    agentaProjectId: string,
    taskId: string,
    projectPath?: string
  ) => void;
}

async function completeTaskAndDispatchUnblocked(
  host: BlackboardWatchHost,
  params: {
    projectPath: string;
    agentaProjectId: string;
    taskId: string;
    company?: Partial<CompanyInfo> | null;
    authCtx: { userId?: string; apiKey?: string; accessToken?: string };
    extraPatch?: Record<string, unknown>;
  }
): Promise<void> {
  const autoTrigger = host.shouldAutoTrigger(params.company);
  const blockedBefore = autoTrigger
    ? await host.fetchBlockedTaskIds(params.agentaProjectId, params.authCtx)
    : new Set<string>();
  const patchRes = await agentaProvisioner
    .callBlackboardApi(
      params.agentaProjectId,
      `/tasks/${encodeURIComponent(params.taskId)}`,
      "PATCH",
      { status: "done", ...(params.extraPatch || {}) },
      params.authCtx
    )
    .catch(() => null);
  if (
    autoTrigger &&
    blockedBefore.size > 0 &&
    patchRes &&
    patchRes.status >= 200 &&
    patchRes.status < 300
  ) {
    const completedTask =
      isPlainRecord(patchRes.data) && isPlainRecord(patchRes.data.task)
        ? patchRes.data.task
        : null;
    await host
      .dispatchNewlyUnblockedTasks(
        params.agentaProjectId,
        blockedBefore,
        params.company?.agents,
        params.authCtx,
        { completedTask },
        params.projectPath
      )
      .catch(() => []);
  }
}

export async function dispatchTaskToEngineeringImpl(host: BlackboardWatchHost, params: {
  projectPath: string;
  projectName: string;
  promptText: string;
  taskId?: string;
  agentaProjectId?: string;
}): Promise<{ dispatched: boolean; queued?: boolean; reason?: string }> {
  const cleanPrompt = params.promptText.trim();
  if (!cleanPrompt) {
    return { dispatched: false, reason: "Missing coding task prompt" };
  }
  if (!host.engineeringDispatcher) {
    return {
      dispatched: false,
      reason: "Local Engineering dispatcher is not bound",
    };
  }

  const header = params.taskId
    ? `[Delegated by Chief of Staff · Blackboard Task #${params.taskId}]`
    : `[Delegated by Chief of Staff]`;
  const promptText = renderPromptTemplate("runtime/engineering-handoff.md", {
    header,
    cleanPrompt,
    taskIdClause: params.taskId ? `, \`task_id: "${params.taskId}"\`` : "",
  });

  const res = await host.engineeringDispatcher({
    projectPath: params.projectPath,
    projectName: params.projectName,
    promptText,
    taskId: params.taskId,
  });

  if (res.dispatched || res.queued) {
    if (params.taskId) {
      let projId = params.agentaProjectId || "";
      if (!projId) {
        try {
          const companyPath = path.join(params.projectPath, ".80degrees_company.json");
          if (fsSync.existsSync(companyPath)) {
            const parsed = JSON.parse(fsSync.readFileSync(companyPath, "utf-8")) as Partial<CompanyInfo>;
            if (typeof parsed.agentaProjectId === "string") {
              projId = parsed.agentaProjectId;
            }
          }
        } catch {}
      }
      if (projId) {
        host.sseDispatchedTasks.add(`${projId}:${params.taskId}`);
      }
    }
    if (res.dispatched) {
      host.emitUiEvent({
        type: "engineering_task_dispatched",
        project: params.projectName,
        prompt: cleanPrompt,
        taskId: params.taskId,
        queued: Boolean(res.queued),
        timestamp: Date.now(),
      });
    }
  }
  return res;
}

export async function notifyChiefOfStaffFromEngineeringImpl(host: BlackboardWatchHost, params: {
  projectPath: string;
  projectName: string;
  event: "feature_shipped" | "task_completed" | "needs_decision";
  summary: string;
  changedFiles?: string[];
  affectedDepartments?: string[];
  taskId?: string;
}): Promise<{
  dispatched: boolean;
  agentName?: string;
  sessionId?: string;
  turnId?: string;
  reason?: string;
}> {
  const companyFilePath = path.join(params.projectPath, ".80degrees_company.json");
  if (!fsSync.existsSync(companyFilePath)) {
    return {
      dispatched: false,
      reason: "Company workspace not initialized for this project",
    };
  }

  let company: Partial<CompanyInfo> = {};
  try {
    company = JSON.parse(await fs.readFile(companyFilePath, "utf-8"));
  } catch {
    return { dispatched: false, reason: "Invalid .80degrees_company.json" };
  }

  if (!company.agentaProjectId) {
    return { dispatched: false, reason: "Missing agentaProjectId" };
  }

  host.emitAgentStatus(params.projectName, "ops", "running");

  try {
    if (process.env.NODE_ENV !== "test" && process.env.BUN_ENV !== "test") {
      await host
        .syncCompanyContext(params.projectPath, params.projectName, undefined, { localOnly: true })
        .catch(() => null);
      await host.syncGatewayForProject(params.projectPath, params.projectName).catch(
        () => {}
      );
    }

    const authCtx = {
      userId: company.agentaUserId,
      apiKey: company.agentaApiKey,
    };

    if (params.taskId && params.event === "task_completed") {
      await completeTaskAndDispatchUnblocked(host, {
        projectPath: params.projectPath,
        agentaProjectId: company.agentaProjectId,
        taskId: params.taskId,
        company,
        authCtx,
      });
    }

    const filesLine =
      Array.isArray(params.changedFiles) && params.changedFiles.length > 0
        ? `\nChanged Files: ${params.changedFiles.map((f) => `\`${f}\``).join(", ")}`
        : "";
    const deptsLine =
      Array.isArray(params.affectedDepartments) &&
      params.affectedDepartments.length > 0
        ? `\nAffected Departments: ${params.affectedDepartments
            .map((d) => `@${d.charAt(0).toUpperCase() + d.slice(1)}`)
            .join(", ")}`
        : "";
    const taskLine = params.taskId
      ? `\nCompleted Blackboard Task ID: \`${params.taskId}\``
      : "";

    const wakePrompt = renderPromptTemplate("runtime/notify-chief-of-staff.md", {
      eventUpper: params.event.toUpperCase(),
      summary: params.summary,
      extraContextLines: `${filesLine}${deptsLine}${taskLine}`,
      targetDepartments:
        params.affectedDepartments?.join(", ") || "product, growth, sales, support",
    });

    const dispatchRes = await agentaProvisioner.dispatchAgentTurn(
      company.agentaProjectId,
      "ops",
      wakePrompt,
      {
        companyAgents: company.agents,
        authContext: authCtx,
      }
    );

    if (!dispatchRes.dispatched) {
      host.emitAgentStatus(params.projectName, "ops", "idle");
      return {
        dispatched: false,
        reason: dispatchRes.error || "Failed to dispatch Chief of Staff turn",
      };
    }

    host.emitUiEvent({
      type: "cos_notified_from_engineering",
      project: params.projectName,
      event: params.event,
      summary: params.summary,
      affectedDepartments: params.affectedDepartments || [],
      sessionId: dispatchRes.sessionId,
      turnId: dispatchRes.turnId,
      timestamp: Date.now(),
    });

    void host.refreshAndBroadcastDashboard(
      params.projectPath,
      params.projectName,
      "hq"
    ).finally(() => {
      host.emitAgentStatus(params.projectName, "ops", "idle");
    });

    return {
      dispatched: true,
      agentName: dispatchRes.agentName || "Chief of Staff",
      sessionId: dispatchRes.sessionId,
      turnId: dispatchRes.turnId,
    };
  } catch (err) {
    host.emitAgentStatus(params.projectName, "ops", "idle");
    return {
      dispatched: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function captureAndSyncPreviewScreenshotsImpl(
  host: BlackboardWatchHost,
  projectPath: string,
  projectName: string,
  options?: {
    baseUrl?: string | null;
    routes?: string[];
    captureAdapter?: PreviewCaptureAdapter;
    skipContextSync?: boolean;
  }
): Promise<{ captured: number; mode: "local" | "live" | "none"; targetUrl: string | null }> {
  if (host.isProjectDeleting(projectPath)) {
    return { captured: 0, mode: "none", targetUrl: null };
  }
  const bundle = await buildProjectContextBundle(projectPath, projectName);
  const explicitBaseUrl = options?.baseUrl ? validateSafePreviewBaseUrl(options.baseUrl) : null;
  const localDevUrl = explicitBaseUrl || host.previewUrlResolver?.(projectPath) || null;
  const target = explicitBaseUrl
    ? { baseUrl: explicitBaseUrl, mode: "local" as const }
    : resolvePreviewCaptureTarget({
        localDevUrl,
        deployment: bundle.productTruth.deployment,
        isWorkingTreeDirty: bundle.isWorkingTreeDirty,
      });
  if (!target) {
    return { captured: 0, mode: "none", targetUrl: null };
  }

  const shots = await capturePreviewScreenshots({
    projectPath,
    baseUrl: target.baseUrl,
    routes: options?.routes || bundle.productTruth.verified_routes,
    captureAdapter: options?.captureAdapter,
  });

  if (shots.length > 0 && !options?.skipContextSync) {
    await host.syncCompanyContext(projectPath, projectName, undefined, { localOnly: true }).catch(() => null);
  }
  return { captured: shots.length, mode: target.mode, targetUrl: target.baseUrl };
}

export function startBlackboardWatchImpl(
  host: BlackboardWatchHost,
  projectPath: string,
  projectName: string,
  options?: {
    apiUrl?: string;
    authHeader?: string;
    projectId?: string;
    fetchImpl?: typeof fetch;
    captureAdapter?: PreviewCaptureAdapter;
    maxReconnects?: number;
  }
): void {
  const lockKey = path.resolve(projectPath);
  if (host.blackboardWatchers.has(lockKey) || host.deletingProjects.has(lockKey)) {
    return;
  }
  const controller = new AbortController();
  host.blackboardWatchers.set(lockKey, controller);

  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const maxReconnects = options?.maxReconnects ?? Number.POSITIVE_INFINITY;

  const handleSsePayload = async (
    rawData: string,
    projId: string,
    authCtx: { userId?: string; apiKey?: string }
  ) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      return;
    }
    if (!isPlainRecord(parsed)) return;
    if (parsed.type !== "blackboard_event") return;
    if (parsed.entity === "artifact" || parsed.entity === "approval") {
      invalidateMaterializedWorkspaceCache(projectPath);
      host.scheduleContextSync(projectPath, projectName, undefined, 400);
      return;
    }
    if (parsed.entity !== "task") return;
    const task = isPlainRecord(parsed.data) ? parsed.data : null;
    if (!task) return;

    const assignee =
      typeof task.assignee_agent_id === "string" ? task.assignee_agent_id.toLowerCase() : "";
    const status = typeof task.status === "string" ? task.status.toLowerCase() : "";
    if (assignee !== LOCAL_ENGINEERING_UUID.toLowerCase()) {
      if (status === "done" || status === "review") {
        invalidateMaterializedWorkspaceCache(projectPath);
        host.scheduleContextSync(projectPath, projectName, undefined, 400);
      }
      return;
    }
    if (status !== "backlog" && status !== "in_progress") return;

    const taskId = typeof task.id === "string" ? task.id : "";
    const dedupeKey = `${projId}:${taskId || "noid"}`;
    if (taskId) {
      if (host.sseDispatchedTasks.has(dedupeKey)) return;
      if (!host.canDispatchTaskTurn(projId, taskId, 15000, projectPath)) return;
    }

    const title = typeof task.title === "string" ? task.title : "";
    const description = typeof task.description === "string" ? task.description : "";
    const combined = `${title}\n${description}`;

    let companySnapshot: Partial<CompanyInfo> | null = null;
    const loadCompanySnapshot = async (): Promise<Partial<CompanyInfo> | null> => {
      if (companySnapshot) return companySnapshot;
      try {
        const companyPath = path.join(projectPath, ".80degrees_company.json");
        if (fsSync.existsSync(companyPath)) {
          companySnapshot = JSON.parse(await fs.readFile(companyPath, "utf-8")) as Partial<CompanyInfo>;
        }
      } catch {}
      return companySnapshot;
    };

    // Preview capture job requested by a cloud agent
    if (/\[capture_preview\]/i.test(combined)) {
      if (taskId) host.sseDispatchedTasks.add(dedupeKey);
      const routeMatches = Array.from(combined.matchAll(/--route\s+([^\s]+)/g)).map((m) => m[1]);
      let capturedCount = 0;
      let captureErrMsg = "";
      try {
        const capRes = await host.captureAndSyncPreviewScreenshots(projectPath, projectName, {
          routes: routeMatches.length > 0 ? routeMatches : undefined,
          captureAdapter: options?.captureAdapter,
        });
        capturedCount = capRes.captured;
      } catch (err) {
        captureErrMsg = err instanceof Error ? err.message : String(err);
      }
      if (taskId) {
        if (capturedCount > 0) {
          await completeTaskAndDispatchUnblocked(host, {
            projectPath,
            agentaProjectId: projId,
            taskId,
            company: await loadCompanySnapshot(),
            authCtx,
          });
        } else {
          await agentaProvisioner
            .callBlackboardApi(
              projId,
              `/tasks/${encodeURIComponent(taskId)}`,
              "PATCH",
              {
                status: "blocked",
                description: `${description}\n\n[Blocker] Preview screenshot capture produced 0 images${
                  captureErrMsg ? `: ${captureErrMsg}` : " (preview server or Chromium unavailable)"
                }.`.trim(),
              },
              authCtx
            )
            .catch(() => {});
        }
      }
      return;
    }

    // Demo video recording job requested by a cloud agent behind NAT
    if (/\[record_demo\]/i.test(combined)) {
      if (taskId) host.sseDispatchedTasks.add(dedupeKey);
      const routeMatch = combined.match(/--route\s+([^\s]+)/);
      const aspectMatch = combined.match(/--aspect\s+(16:9|9:16)/);
      const outMatch = combined.match(/--out\s+([^\s]+)/);
      let demoSucceeded = false;
      let demoErrMsg = "";
      try {
        const demoRes = await host.produceDemoVideoAsset(projectPath, projectName, {
          route: routeMatch?.[1] || "/",
          aspect: (aspectMatch?.[1] as "16:9" | "9:16" | undefined) || "16:9",
          outRelPath: outMatch?.[1],
          captureAdapter: options?.captureAdapter,
        });
        demoSucceeded = Boolean(demoRes.asset && demoRes.uploaded);
        if (!demoSucceeded) {
          demoErrMsg = demoRes.error || "Demo recording failed (no live preview or browser available)";
        }
      } catch (err) {
        demoErrMsg = err instanceof Error ? err.message : String(err);
      }
      if (taskId) {
        if (demoSucceeded) {
          await completeTaskAndDispatchUnblocked(host, {
            projectPath,
            agentaProjectId: projId,
            taskId,
            company: await loadCompanySnapshot(),
            authCtx,
          });
        } else {
          await agentaProvisioner
            .callBlackboardApi(
              projId,
              `/tasks/${encodeURIComponent(taskId)}`,
              "PATCH",
              {
                status: "blocked",
                description: `${description}\n\n[Blocker] ${demoErrMsg}`.trim(),
              },
              authCtx
            )
            .catch(() => {});
        }
      }
      return;
    }

    // Local Engineering coding task
    const promptText = [title, description].filter(Boolean).join("\n\n").trim();
    if (!promptText) {
      if (taskId) host.releaseTaskDispatchCooldown(projId, taskId, projectPath);
      return;
    }
    const res = await host.dispatchTaskToEngineering({
      projectPath,
      projectName,
      promptText,
      taskId: taskId || undefined,
      agentaProjectId: projId,
    });
    if (res.dispatched || res.queued) {
      if (taskId) host.sseDispatchedTasks.add(dedupeKey);
      if (taskId && status === "backlog") {
        await agentaProvisioner
          .callBlackboardApi(
            projId,
            `/tasks/${encodeURIComponent(taskId)}`,
            "PATCH",
            { status: "in_progress" },
            authCtx
          )
          .catch(() => {});
      }
    } else if (taskId) {
      host.releaseTaskDispatchCooldown(projId, taskId, projectPath);
    }
  };

  void (async () => {
    let attempt = 0;
    while (!controller.signal.aborted && !host.deletingProjects.has(lockKey)) {
      try {
        const companyFilePath = path.join(projectPath, ".80degrees_company.json");
        let projId = options?.projectId || "";
        let apiKey = "";
        let userId: string | undefined;
        if (!projId && fsSync.existsSync(companyFilePath)) {
          const comp = JSON.parse(await fs.readFile(companyFilePath, "utf-8")) as Partial<CompanyInfo>;
          projId = comp.agentaProjectId || "";
          apiKey = comp.agentaApiKey || "";
          userId = comp.agentaUserId;
        }
        if (!projId) break;

        const apiBase = (
          options?.apiUrl ||
          process.env.AGENTA_API_URL ||
          DEFAULT_AGENTA_API_URL
        ).replace(/\/$/, "");
        const adminKey = resolveEffectiveAgentaAdminKey(apiBase);
        const authHeader =
          options?.authHeader ||
          (apiKey ? `ApiKey ${apiKey}` : adminKey ? `Access ${adminKey}` : "");
        if (!authHeader) break;

        const res = await fetchFn(
          `${apiBase}/blackboard/watch?project_id=${encodeURIComponent(projId)}`,
          {
            method: "GET",
            headers: {
              Authorization: authHeader,
              Accept: "text/event-stream",
            },
            signal: controller.signal,
          }
        );
        if (!res.ok || !res.body) {
          throw new Error(`SSE connect failed with HTTP ${res.status}`);
        }
        attempt = 0;

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!controller.signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let boundaryIdx = buffer.indexOf("\n\n");
          while (boundaryIdx !== -1) {
            const frame = buffer.slice(0, boundaryIdx);
            buffer = buffer.slice(boundaryIdx + 2);
            const dataLines = frame
              .split("\n")
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).trim());
            if (dataLines.length > 0) {
              await handleSsePayload(dataLines.join("\n"), projId, { userId, apiKey });
            }
            boundaryIdx = buffer.indexOf("\n\n");
          }
        }
      } catch {
        if (controller.signal.aborted) break;
      }
      attempt++;
      if (attempt > maxReconnects) break;
      const backoffMs = Math.min(30_000, 1000 * Math.pow(2, Math.min(attempt, 5)));
      const { promise: waitPromise, resolve: resolveWait } = Promise.withResolvers<void>();
      const t = setTimeout(resolveWait, backoffMs);
      controller.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(t);
          resolveWait();
        },
        { once: true }
      );
      await waitPromise;
    }
    if (host.blackboardWatchers.get(lockKey) === controller) {
      host.blackboardWatchers.delete(lockKey);
    }
  })();
}
