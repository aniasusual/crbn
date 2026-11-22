import { getCoreDb, isPostgresConfigured } from "./db";
import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import type { Dirent, Stats } from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import {
  BASELINE_COMPANY_AGENTS,
  buildAgentPackageFiles,
  getCompanyRoster,
  isValidUuid,
  LOCAL_ENGINEERING_UUID,
  resolveAgentMetadata,
  resolveAssigneeUuid,
  type AgentTemplatePackage,
  type ResolvedAgentMeta,
} from "./templates";
import {
  agentaProvisioner,
  type AgentaSessionHint,
  type AgentTurnDispatchResult,
} from "./agenta-provisioner";
export type { AgentaSessionHint, AgentTurnDispatchResult };
import { logCompany } from "./logger";
import { buildProjectContextBundle, type ProjectContextBundle } from "./project-context";
export type { ProjectContextBundle };
import type { ModelsService } from "../models-service";
import { ensureProjectCrbnGatewaySynced } from "./crbn-gateway-sync";
import {
  buildSeedDashboard,
  DASHBOARD_DEPARTMENTS,
  dashboardMountPathFor,
  normalizeDashboard,
  primaryDashboardForAgentId,
  resolveDashboardDepartment,
  resolveDepartmentOwnerAgent,
  type DashboardDepartment,
  type DepartmentDashboard,
  type DepartmentDashboardSummary,
} from "./dashboard-schema";
export type { DashboardDepartment, DepartmentDashboard, DepartmentDashboardSummary };

export type EngineeringDispatchHandler = (params: {
  projectPath: string;
  projectName: string;
  promptText: string;
  taskId?: string;
}) => Promise<{ dispatched: boolean; queued?: boolean; reason?: string }>;

export type CompanyUiBroadcaster = (payload: Record<string, unknown>) => void;

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

export interface CompanyAgentSummary {
  id: string;
  name: string;
  role: string;
  category: string;
  initials: string;
  color: string;
  model?: string;
  starterPrompts: string[];
  workflowId?: string;
  slug?: string;
  templateKey?: string;
  isCustom?: boolean;
  isEngineering?: boolean;
}

export interface CompanyBlackboardMetrics {
  totalTasks: number;
  backlogTasks: number;
  inProgressTasks: number;
  reviewTasks: number;
  doneTasks: number;
  blockedTasks: number;
  pendingApprovals: number;
  totalArtifacts: number;
}

export interface CompanyInfo {
  id: string;
  name: string;
  tagline: string;
  projectName: string;
  projectPath: string;
  createdAt: string;
  agents: CompanyAgentSummary[];
  templateAgents: string[];
  agentaProjectId?: string;
  agentaWorkspaceId?: string;
  agentaUserId?: string;
  agentaApiKey?: string;
  agentaUrl: string;
  status: "active" | "provisioning";
  seeded?: boolean;
  autoTriggerAgents?: boolean;
  autoTriggerOnCommit?: boolean;
  blackboardMetrics?: CompanyBlackboardMetrics;
}

export class CompanyService {
  private inFlightProvisioning = new Map<string, Promise<CompanyInfo>>();
  private syncTimers = new Map<string, Timer>();
  private milestoneTriggerTimers = new Map<string, Timer>();
  private recentTaskDispatches = new Map<string, number>();
  private metricsCache = new Map<
    string,
    { expiresAt: number; metrics: CompanyBlackboardMetrics }
  >();
  private companyFileLocks = new Map<string, Promise<void>>();
  private inMemoryDashboards = new Map<string, DepartmentDashboard>();
  private modelsService?: ModelsService;
  private engineeringDispatcher?: EngineeringDispatchHandler;
  private uiBroadcaster?: CompanyUiBroadcaster;

  bindModelsService(modelsService: ModelsService): void {
    this.modelsService = modelsService;
  }

  bindEngineeringDispatcher(handler: EngineeringDispatchHandler): void {
    this.engineeringDispatcher = handler;
  }

  bindUiBroadcaster(broadcaster: CompanyUiBroadcaster): void {
    this.uiBroadcaster = broadcaster;
  }

  emitUiEvent(payload: Record<string, unknown>): void {
    this.uiBroadcaster?.(payload);
  }

  emitAgentStatus(
    projectName: string,
    agentIdOrRole: string,
    status: "running" | "idle" | "awaiting_approval"
  ): void {
    const department =
      agentIdOrRole === "engineering"
        ? "engineering"
        : primaryDashboardForAgentId(agentIdOrRole) || "hq";
    this.emitUiEvent({
      type: "company_agent_status",
      project: projectName,
      department,
      agentId: agentIdOrRole,
      status,
      timestamp: Date.now(),
    });
  }
  private async syncGatewayForProject(
    projectPath?: string,
    projectName?: string,
    force = false
  ): Promise<void> {
    if (!this.modelsService || !projectPath) return;
    await ensureProjectCrbnGatewaySynced({
      projectPath,
      projectName,
      modelsService: this.modelsService,
      force,
    }).catch(() => {});
  }

  private async writeCompanyFileSafe(
    companyFilePath: string,
    incoming: object,
    ownedKeys?: string[]
  ): Promise<void> {
    const key = path.resolve(companyFilePath);
    const prev = this.companyFileLocks.get(key) ?? Promise.resolve();
    const { promise: next, resolve: release } = Promise.withResolvers<void>();
    const chained = prev.then(() => next, () => next);
    this.companyFileLocks.set(key, chained);
    await prev;
    try {
      let onDisk: Record<string, unknown> = {};
      if (fsSync.existsSync(companyFilePath)) {
        try {
          const raw = await fs.readFile(companyFilePath, "utf-8");
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            onDisk = parsed as Record<string, unknown>;
          }
        } catch {}
      }

      const incomingRec = incoming as Record<string, unknown>;
      let merged: Record<string, unknown>;
      if (Array.isArray(ownedKeys) && ownedKeys.length > 0) {
        merged = { ...onDisk };
        for (const k of ownedKeys) {
          if (k in incomingRec) {
            merged[k] = incomingRec[k];
          } else {
            delete merged[k];
          }
        }
      } else {
        merged = {
          ...onDisk,
          ...incomingRec,
          ...(onDisk.agentSpecs && incomingRec.agentSpecs &&
          typeof onDisk.agentSpecs === "object" && typeof incomingRec.agentSpecs === "object"
            ? {
                agentSpecs: {
                  ...(onDisk.agentSpecs as Record<string, unknown>),
                  ...(incomingRec.agentSpecs as Record<string, unknown>),
                },
              }
            : {}),
        };
      }

      await fs.mkdir(path.dirname(companyFilePath), { recursive: true });
      const tmpPath = `${companyFilePath}.${crypto.randomUUID()}.tmp`;
      await fs.writeFile(tmpPath, JSON.stringify(merged, null, 2), "utf-8");
      await fs.rename(tmpPath, companyFilePath);
    } finally {
      if (this.companyFileLocks.get(key) === chained) {
        this.companyFileLocks.delete(key);
      }
      release();
    }
  }

  clearDispatchCooldowns(): void {
    this.recentTaskDispatches.clear();
    this.metricsCache.clear();
    for (const timer of this.milestoneTriggerTimers.values()) {
      clearTimeout(timer);
    }
    this.milestoneTriggerTimers.clear();
  }

  private shouldAutoTrigger(company?: Partial<CompanyInfo> | null): boolean {
    if (process.env.CRBN_AUTO_TRIGGER_AGENTS === "false" || process.env.CRBN_AUTO_TRIGGER_AGENTS === "0") {
      return false;
    }
    if (company && company.autoTriggerAgents === false) {
      return false;
    }
    return true;
  }

  private canDispatchTaskTurn(agentaProjectId: string, taskId: string, cooldownMs = 15000): boolean {
    const key = `${agentaProjectId}:${taskId}`;
    const now = Date.now();
    const last = this.recentTaskDispatches.get(key) || 0;
    if (now - last < cooldownMs) {
      return false;
    }
    this.recentTaskDispatches.set(key, now);
    return true;
  }
  /**
   * Schedules a debounced background sync of the project's codebase & git context
   * to Agenta whenever the project has an initialized company workspace.
   */
  scheduleContextSync(
    projectPath: string,
    projectName: string,
    sessionHint?: AgentaSessionHint,
    delayMs = 2000
  ): void {
    const companyFilePath = path.join(projectPath, ".80degrees_company.json");
    if (!fsSync.existsSync(companyFilePath)) return;

    const key = path.resolve(projectPath);
    clearTimeout(this.syncTimers.get(key));
    const timer = setTimeout(() => {
      this.syncTimers.delete(key);
      this.syncCompanyContext(projectPath, projectName, sessionHint).catch((err) => {
        console.warn(`[CompanyService] Background context sync error for "${projectName}":`, err);
      });
    }, delayMs);

    this.syncTimers.set(key, timer);
  }

  /**
   * Rebuilds the project context bundle (COMPANY.md, CODEBASE_MAP.md, GIT_HISTORY.md,
   * and key source files), updates local company/COMPANY.md, and pushes changes to Agenta mounts.
   */
  async syncCompanyContext(
    projectPath: string,
    projectName: string,
    sessionHint?: AgentaSessionHint
  ): Promise<ProjectContextBundle | null> {
    const companyFilePath = path.join(projectPath, ".80degrees_company.json");
    if (!fsSync.existsSync(companyFilePath)) return null;

    let company: Partial<CompanyInfo> = {};
    try {
      company = JSON.parse(await fs.readFile(companyFilePath, "utf-8"));
    } catch {
      return null;
    }

    const formattedName =
      company.name ||
      projectName
        .split(/[-_]+/)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ")
        .trim();

    const bundle = await buildProjectContextBundle(
      projectPath,
      projectName,
      formattedName,
      company.tagline,
      company.agents
    );

    try {
      const companyDir = path.join(projectPath, "company");
      await fs.mkdir(companyDir, { recursive: true });
      await fs.writeFile(path.join(companyDir, "COMPANY.md"), bundle.companyMd, "utf-8");
    } catch {}

    const effectiveHint: AgentaSessionHint = {
      ...sessionHint,
      userId: company.agentaUserId,
      orgId: company.agentaWorkspaceId,
      projectId: company.agentaProjectId,
      apiKey: company.agentaApiKey,
    };

    const provisionResult = await agentaProvisioner.provisionCompanyAgents(
      formattedName,
      projectName,
      BASELINE_COMPANY_AGENTS,
      bundle.description,
      effectiveHint,
      bundle,
      { alreadySeeded: Boolean(company.seeded) }
    );
    if (provisionResult.success) {
      try {
        const latest = JSON.parse(await fs.readFile(companyFilePath, "utf-8")) as CompanyInfo;
        latest.agentaUserId = provisionResult.agentaUserId || latest.agentaUserId;
        latest.agentaApiKey = provisionResult.agentaApiKey || latest.agentaApiKey;
        latest.seeded = true;
        if (Array.isArray(provisionResult.agents)) {
          latest.agents = provisionResult.agents.map((ag) => ({
            id: ag.id,
            name: ag.name,
            role: ag.role,
            category: ag.category,
            initials: ag.initials,
            color: ag.color,
            model: ag.model || undefined,
            starterPrompts: ag.starterPrompts || [],
            workflowId: ag.workflowId,
            slug: ag.slug,
            templateKey: ag.templateKey,
            isCustom: Boolean(ag.isCustom),
          }));
          latest.templateAgents = latest.agents.map((a) => a.id);
        }
        await this.writeCompanyFileSafe(companyFilePath, latest, ["agents", "templateAgents"]);
      } catch {}
    }

    return bundle;
  }

  /**
   * Publishes a git_milestone artifact to the company's Agenta Blackboard when a new
   * engineering checkpoint is committed in crbn.
   */
  async recordGitMilestoneOnBlackboard(
    projectPath: string,
    projectName: string,
    step: {
      step_id: string;
      step_number: number;
      commit_hash: string;
      prompt: string;
      timestamp: string;
    },
    blackboardTaskId?: string,
    fullPromptText?: string,
    options?: { immediateMilestoneTriggers?: boolean }
  ): Promise<{
    resolvedTaskId?: string;
    unblockedDispatches: AgentTurnDispatchResult[];
    milestoneDispatches: AgentTurnDispatchResult[];
  }> {
    const result = {
      resolvedTaskId: undefined as string | undefined,
      unblockedDispatches: [] as AgentTurnDispatchResult[],
      milestoneDispatches: [] as AgentTurnDispatchResult[],
    };
    const companyFilePath = path.join(projectPath, ".80degrees_company.json");
    if (!fsSync.existsSync(companyFilePath)) return result;
    try {
      const company = JSON.parse(await fs.readFile(companyFilePath, "utf-8")) as Partial<CompanyInfo>;
      if (!company.agentaProjectId) return result;
      const projId = company.agentaProjectId;

      const authCtx = {
        userId: company.agentaUserId,
        apiKey: company.agentaApiKey,
      };
      let resolvedTaskId = blackboardTaskId;
      let matchedTaskObj: Record<string, unknown> | null = null;

      // If no explicit task ID was tagged, check if an in_progress Blackboard task matches this prompt
      if (!resolvedTaskId) {
        try {
          const listRes = await agentaProvisioner.callBlackboardApi(
            projId,
            "/tasks?status=in_progress",
            "GET",
            undefined,
            authCtx
          );
          const rawData = listRes.data;
          const rawTasks =
            rawData && typeof rawData === "object" && "tasks" in rawData && Array.isArray(rawData.tasks)
              ? rawData.tasks
              : [];
          const haystack = `${step.prompt} ${fullPromptText || ""}`.toLowerCase();
          for (const item of rawTasks) {
            if (item && typeof item === "object" && "id" in item && "title" in item) {
              const itemObj = item as Record<string, unknown>;
              const itemId = typeof itemObj.id === "string" ? itemObj.id : undefined;
              const itemTitle = typeof itemObj.title === "string" ? itemObj.title : undefined;
              const itemAssignee =
                typeof itemObj.assignee_agent_id === "string"
                  ? itemObj.assignee_agent_id.trim().toLowerCase()
                  : "";
              // Never auto-complete a task assigned to a non-engineering Agenta specialist on a local IDE commit
              if (itemAssignee && itemAssignee !== LOCAL_ENGINEERING_UUID) {
                continue;
              }
              if (itemId && itemTitle && haystack.includes(itemTitle.toLowerCase().trim())) {
                resolvedTaskId = itemId;
                matchedTaskObj = itemObj;
                break;
              }
            }
          }
        } catch {}
      }
      result.resolvedTaskId = resolvedTaskId;

      // Snapshot currently blocked tasks before completing resolvedTaskId so we detect newly unblocked tasks
      const blockedBefore = resolvedTaskId
        ? await this.fetchBlockedTaskIds(projId, authCtx)
        : new Set<string>();

      await agentaProvisioner.callBlackboardApi(
        projId,
        "/artifacts",
        "POST",
        {
          type: "git_milestone",
          title: `Step ${step.step_number} (${step.commit_hash.slice(0, 8)}): ${step.prompt}`,
          ...(resolvedTaskId ? { task_id: resolvedTaskId } : {}),
          data: {
            project_name: projectName,
            step_id: step.step_id,
            step_number: step.step_number,
            commit_hash: step.commit_hash,
            prompt: step.prompt,
            timestamp: step.timestamp,
            ...(resolvedTaskId ? { task_id: resolvedTaskId } : {}),
          },
        },
        authCtx
      );
      logCompany(
        "Service",
        `Published git_milestone artifact for Step ${step.step_number} to Blackboard (${projId})`
      );

      // Auto-complete the linked Blackboard task (which also unblocks dependent tasks in Agenta)
      if (resolvedTaskId) {
        const patchRes = await agentaProvisioner.callBlackboardApi(
          projId,
          `/tasks/${encodeURIComponent(resolvedTaskId)}`,
          "PATCH",
          {
            status: "done",
            step_id: step.step_id,
            commit_hash: step.commit_hash,
          },
          authCtx
        );
        if (
          !matchedTaskObj &&
          patchRes.data &&
          typeof patchRes.data === "object" &&
          "task" in patchRes.data &&
          patchRes.data.task &&
          typeof patchRes.data.task === "object"
        ) {
          matchedTaskObj = patchRes.data.task as Record<string, unknown>;
        }
        logCompany(
          "Service",
          `Auto-completed Blackboard task ${resolvedTaskId} on commit ${step.commit_hash.slice(0, 8)}`
        );

        if (this.shouldAutoTrigger(company) && blockedBefore.size > 0) {
          result.unblockedDispatches = await this.dispatchNewlyUnblockedTasks(
            projId,
            blockedBefore,
            company.agents,
            authCtx,
            {
              completedTask: matchedTaskObj,
              milestoneStep: step,
            }
          );
        }
      }

      // Only trigger post-commit specialists (QA, Release Manager, Copywriter) when explicitly requested
      // (options.immediateMilestoneTriggers or company.autoTriggerOnCommit), avoiding unrequested runs on every save.
      const shouldTriggerCommitSpecialists =
        this.shouldAutoTrigger(company) &&
        (options?.immediateMilestoneTriggers === true || company.autoTriggerOnCommit === true);
      if (shouldTriggerCommitSpecialists) {
        const isImmediate =
          options?.immediateMilestoneTriggers === true ||
          process.env.NODE_ENV === "test" ||
          process.env.BUN_ENV === "test";
        if (isImmediate) {
          result.milestoneDispatches = await this.triggerGitMilestoneSpecialists(
            company,
            step,
            matchedTaskObj,
            result.unblockedDispatches
          );
        } else {
          const key = path.resolve(projectPath);
          clearTimeout(this.milestoneTriggerTimers.get(key));
          const timer = setTimeout(() => {
            this.milestoneTriggerTimers.delete(key);
            this.triggerGitMilestoneSpecialists(
              company,
              step,
              matchedTaskObj,
              result.unblockedDispatches
            ).catch((err) => {
              console.warn("[CompanyService] Milestone specialist trigger error:", err);
            });
          }, 2500);
          this.milestoneTriggerTimers.set(key, timer);
        }
      }
    } catch (err) {
      console.warn("[CompanyService] Could not record git milestone on Blackboard:", err);
    }
    return result;
  }

  buildTaskExecutionPrompt(
    task: Record<string, unknown>,
    options?: {
      completedTask?: Record<string, unknown> | null;
      milestoneStep?: {
        step_number: number;
        commit_hash: string;
        prompt: string;
      } | null;
    }
  ): string {
    const taskId = String(task.id || "");
    const title = String(task.title || "Execute assigned task");
    const description =
      typeof task.description === "string" && task.description.trim()
        ? task.description.trim()
        : "(Execute based on task title and company context)";
    const priority = String(task.priority || "medium");

    const lines: string[] = [
      `[Blackboard Task Unblocked & Ready: IN PROGRESS]`,
      `You are assigned to execute Blackboard Task #${taskId}: "${title}"`,
      `Priority: ${priority}`,
      `Scope / Description:\n${description}`,
    ];

    if (options?.completedTask?.title) {
      lines.push(
        `Upstream Dependency Completed: "${String(options.completedTask.title)}"${
          typeof options.completedTask.commit_hash === "string"
            ? ` (commit ${options.completedTask.commit_hash.slice(0, 8)})`
            : ""
        }`
      );
    }
    if (options?.milestoneStep) {
      lines.push(
        `Latest Engineering Milestone: Step ${options.milestoneStep.step_number} (${options.milestoneStep.commit_hash.slice(
          0,
          8
        )}) — ${options.milestoneStep.prompt}`
      );
    }

    lines.push(
      `Instructions:\n1. Inspect \`agent-files/COMPANY.md\` and \`agent-files/project/GIT_HISTORY.md\` (or run \`.tools/bin/blackboard briefing\`) for context.\n2. Execute this task now.\n3. Publish your deliverable artifact to the shared Blackboard via \`.tools/bin/blackboard artifact-create <type> "<title>" '<json>' ${taskId}\`.\n4. If your output requires founder sign-off (e.g., \`publish_post\`, \`send_campaign\`, \`deploy_prod\`, \`refund\`), queue it via \`.tools/bin/blackboard approval-request <action_type> '<json>' ${taskId}\` and set the task status to \`review\`. Otherwise mark the task \`done\` via \`.tools/bin/blackboard task-update ${taskId} done\`.`
    );
    return lines.join("\n\n");
  }

  buildGitMilestonePrompt(
    role: "qa" | "changelog" | "copywriter",
    step: {
      step_id: string;
      step_number: number;
      commit_hash: string;
      prompt: string;
      timestamp: string;
    },
    completedTask?: Record<string, unknown> | null
  ): string {
    const shortSha = step.commit_hash.slice(0, 8);
    const taskNote = completedTask?.title
      ? `\nCompleted Kanban Task: "${String(completedTask.title)}" (#${String(completedTask.id || "")})`
      : "";

    if (role === "qa") {
      return [
        `[Automated Git Milestone Trigger: Code Review & QA]`,
        `A new engineering commit was just shipped in 80degrees: Step ${step.step_number} (\`${shortSha}\`) — "${step.prompt}".${taskNote}`,
        `Instructions:\n1. Read the latest commit diff in \`agent-files/project/GIT_HISTORY.md\` (or run \`.tools/bin/crbn-project diff\`).\n2. Review the changes for regressions, edge cases, or missing error handling.\n3. Publish a concise QA review artifact via \`.tools/bin/blackboard artifact-create research "QA Review: Step ${step.step_number} (${shortSha})" '<json>'\` (or \`bug_reproduction\` if you find a concrete bug that needs fixing).`,
      ].join("\n\n");
    }

    if (role === "changelog") {
      return [
        `[Automated Git Milestone Trigger: Release Notes]`,
        `A new engineering commit was just shipped in 80degrees: Step ${step.step_number} (\`${shortSha}\`) — "${step.prompt}".${taskNote}`,
        `Instructions:\n1. Inspect the commit details in \`agent-files/project/GIT_HISTORY.md\` (or run \`.tools/bin/crbn-project log\`).\n2. Draft concise, user-facing release notes categorized into Features, Improvements, or Fixes.\n3. Publish the release notes artifact to the Blackboard via \`.tools/bin/blackboard artifact-create launch_kit "Changelog: Step ${step.step_number} (${shortSha})" '<json>'\`.`,
      ].join("\n\n");
    }

    return [
      `[Automated Git Milestone Trigger: Launch Announcement]`,
      `Engineering just completed Step ${step.step_number} (\`${shortSha}\`) — "${step.prompt}".${taskNote}`,
      `Instructions:\n1. Read \`agent-files/COMPANY.md\` and \`agent-files/project/GIT_HISTORY.md\` to see what shipped.\n2. Draft a compelling social launch post / announcement highlighting the user value.\n3. Publish the draft as a \`launch_kit\` artifact and queue a founder approval via \`.tools/bin/blackboard approval-request publish_post '<json>'\`.`,
    ].join("\n\n");
  }

  private async fetchBlockedTaskIds(
    agentaProjectId: string,
    authCtx: { userId?: string; apiKey?: string; accessToken?: string }
  ): Promise<Set<string>> {
    const ids = new Set<string>();
    try {
      const res = await agentaProvisioner.callBlackboardApi(
        agentaProjectId,
        "/tasks?status=blocked",
        "GET",
        undefined,
        authCtx
      );
      const rawData = res.data;
      const rawTasks =
        rawData && typeof rawData === "object" && "tasks" in rawData && Array.isArray(rawData.tasks)
          ? rawData.tasks
          : [];
      for (const item of rawTasks) {
        if (item && typeof item === "object" && "id" in item && typeof item.id === "string") {
          ids.add(item.id);
        }
      }
    } catch {}
    return ids;
  }

  private async dispatchNewlyUnblockedTasks(
    agentaProjectId: string,
    previouslyBlockedIds: Set<string>,
    activeAgents: Array<Partial<ResolvedAgentMeta>> | undefined,
    authCtx: { userId?: string; apiKey?: string; accessToken?: string },
    upstreamContext?: {
      completedTask?: Record<string, unknown> | null;
      milestoneStep?: { step_number: number; commit_hash: string; prompt: string } | null;
    }
  ): Promise<AgentTurnDispatchResult[]> {
    const dispatches: AgentTurnDispatchResult[] = [];
    if (previouslyBlockedIds.size === 0) return dispatches;

    try {
      const inProgRes = await agentaProvisioner.callBlackboardApi(
        agentaProjectId,
        "/tasks?status=in_progress",
        "GET",
        undefined,
        authCtx
      );
      const rawData = inProgRes.data;
      const inProgTasks =
        rawData && typeof rawData === "object" && "tasks" in rawData && Array.isArray(rawData.tasks)
          ? rawData.tasks
          : [];

      const dispatchPromises: Array<Promise<AgentTurnDispatchResult>> = [];
      for (const item of inProgTasks) {
        if (!item || typeof item !== "object" || !("id" in item)) continue;
        const taskObj = item as Record<string, unknown>;
        const taskId = typeof taskObj.id === "string" ? taskObj.id : undefined;
        if (!taskId || !previouslyBlockedIds.has(taskId)) continue;

        const enriched = this.enrichBlackboardTask(taskObj, activeAgents);
        const targetAgent =
          (typeof enriched.assignee_workflow_id === "string" && enriched.assignee_workflow_id) ||
          (typeof enriched.assignee_role === "string" && enriched.assignee_role);

        if (
          !targetAgent ||
          enriched.assignee_is_engineering ||
          enriched.assignee_role === "engineering" ||
          enriched.assignee_removed
        ) {
          continue;
        }

        if (!this.canDispatchTaskTurn(agentaProjectId, taskId)) continue;

        const prompt = this.buildTaskExecutionPrompt(enriched, upstreamContext);
        dispatchPromises.push(
          agentaProvisioner.dispatchAgentTurn(agentaProjectId, targetAgent, prompt, {
            companyAgents: activeAgents,
            authContext: authCtx,
          })
        );
      }
      if (dispatchPromises.length > 0) {
        const settled = await Promise.all(dispatchPromises);
        dispatches.push(...settled);
      }
    } catch (err) {
      console.warn("[CompanyService] Failed to dispatch newly unblocked tasks:", err);
    }

    return dispatches;
  }

  private async triggerGitMilestoneSpecialists(
    company: Partial<CompanyInfo>,
    step: {
      step_id: string;
      step_number: number;
      commit_hash: string;
      prompt: string;
      timestamp: string;
    },
    completedTask?: Record<string, unknown> | null,
    unblockedDispatches: AgentTurnDispatchResult[] = []
  ): Promise<AgentTurnDispatchResult[]> {
    const dispatches: AgentTurnDispatchResult[] = [];
    if (!company.agentaProjectId) return dispatches;
    await this.syncGatewayForProject(company.projectPath, company.projectName);
    const projId = company.agentaProjectId;
    const authCtx = {
      userId: company.agentaUserId,
      apiKey: company.agentaApiKey,
    };

    const liveAgents = await agentaProvisioner.fetchLiveProjectAgents(projId, authCtx);
    const activeAgents = Array.isArray(liveAgents) ? liveAgents : company.agents;
    const roster = getCompanyRoster(activeAgents);

    const rolesToTrigger: Array<"qa" | "changelog" | "copywriter"> = ["qa", "changelog"];
    const alreadyWokeCopywriter = unblockedDispatches.some((d) => d.agentId === "copywriter");
    if (completedTask && !alreadyWokeCopywriter) {
      rolesToTrigger.push("copywriter");
    }

    const dispatchPromises: Array<Promise<AgentTurnDispatchResult>> = [];
    for (const role of rolesToTrigger) {
      // Only trigger if this specialist currently exists in the live roster (not deleted by user)
      const presentInRoster = roster.find(
        (r) => r.id === role && !r.isEngineering && r.workflowId
      );
      if (!presentInRoster) continue;

      const prompt = this.buildGitMilestonePrompt(role, step, completedTask);
      dispatchPromises.push(
        agentaProvisioner.dispatchAgentTurn(projId, presentInRoster.workflowId || role, prompt, {
          companyAgents: activeAgents,
          authContext: authCtx,
        })
      );
    }
    if (dispatchPromises.length > 0) {
      const settled = await Promise.all(dispatchPromises);
      dispatches.push(...settled);
    }
    return dispatches;
  }

  private enrichBlackboardTask(
    rawTask: unknown,
    activeAgents?: Array<Partial<ResolvedAgentMeta>>
  ): Record<string, unknown> {
    if (!rawTask || typeof rawTask !== "object") return {};
    const task = rawTask as Record<string, unknown>;
    const rawAssigneeId =
      typeof task.assignee_agent_id === "string" ? task.assignee_agent_id : null;
    const rawAssigneeRole =
      typeof task.assignee_role === "string" ? task.assignee_role : null;
    const meta = resolveAgentMetadata(rawAssigneeId || rawAssigneeRole, activeAgents);
    return {
      ...task,
      assignee_role: meta?.id || rawAssigneeRole || null,
      assignee_name: meta?.name || null,
      assignee_initials: meta?.initials || null,
      assignee_color: meta?.color || null,
      assignee_workflow_id: meta?.workflowId || rawAssigneeId || null,
      assignee_is_custom: Boolean(meta?.isCustom),
      assignee_is_engineering: Boolean(meta?.isEngineering),
      assignee_removed: Boolean(rawAssigneeId && !meta),
    };
  }

  private enrichBlackboardApproval(
    rawApproval: unknown,
    activeAgents?: Array<Partial<ResolvedAgentMeta>>
  ): Record<string, unknown> {
    if (!rawApproval || typeof rawApproval !== "object") return {};
    const approval = rawApproval as Record<string, unknown>;
    const payload =
      approval.payload && typeof approval.payload === "object"
        ? (approval.payload as Record<string, unknown>)
        : {};
    const rawAgentId = typeof approval.agent_id === "string" ? approval.agent_id : null;
    const rawRole = typeof payload.agent_role === "string" ? payload.agent_role : null;
    const rawName = typeof payload.agent_name === "string" ? payload.agent_name : null;
    const meta = resolveAgentMetadata(rawAgentId || rawRole || rawName, activeAgents);
    return {
      ...approval,
      agent_role: meta?.id || rawRole || null,
      agent_name: meta?.name || rawName || null,
      agent_initials: meta?.initials || null,
      agent_color: meta?.color || null,
      agent_workflow_id: meta?.workflowId || rawAgentId || null,
    };
  }

  private enrichBlackboardArtifact(
    rawArtifact: unknown,
    activeAgents?: Array<Partial<ResolvedAgentMeta>>
  ): Record<string, unknown> {
    if (!rawArtifact || typeof rawArtifact !== "object") return {};
    const artifact = rawArtifact as Record<string, unknown>;
    const data =
      artifact.data && typeof artifact.data === "object"
        ? (artifact.data as Record<string, unknown>)
        : {};
    const rawAgentId = typeof artifact.agent_id === "string" ? artifact.agent_id : null;
    const rawRole = typeof data.agent_role === "string" ? data.agent_role : null;
    const rawName = typeof data.agent_name === "string" ? data.agent_name : null;
    const meta = resolveAgentMetadata(rawAgentId || rawRole || rawName, activeAgents);
    return {
      ...artifact,
      agent_role: meta?.id || rawRole || null,
      agent_name: meta?.name || rawName || null,
      agent_initials: meta?.initials || null,
      agent_color: meta?.color || null,
      agent_workflow_id: meta?.workflowId || rawAgentId || null,
    };
  }

  buildApprovalContinuationPrompt(
    approval: Record<string, unknown>,
    linkedTask?: Record<string, unknown> | null
  ): string {
    const status = String(approval.status || "approved").toLowerCase();
    const isApproved = status === "approved";
    const actionType = String(approval.action_type || "action");
    const approvalId = String(approval.id || "");
    const founderNotes =
      typeof approval.founder_notes === "string" ? approval.founder_notes.trim() : "";
    const rawPayload =
      approval.payload && typeof approval.payload === "object"
        ? { ...(approval.payload as Record<string, unknown>) }
        : {};
    delete rawPayload.agent_role;
    delete rawPayload.agent_name;
    delete rawPayload.session_id;

    const taskId =
      typeof approval.task_id === "string"
        ? approval.task_id
        : typeof linkedTask?.id === "string"
        ? linkedTask.id
        : undefined;
    const taskTitle =
      typeof linkedTask?.title === "string" ? linkedTask.title : undefined;

    const lines: string[] = [
      `[Founder Approval Resolved: ${isApproved ? "APPROVED" : "REJECTED"}]`,
      `Your approval request for "${actionType}" (Approval ID: ${approvalId}) has been ${
        isApproved ? "APPROVED" : "REJECTED"
      } by the founder.`,
    ];
    if (taskId) {
      lines.push(
        `Linked Blackboard Task: ${taskTitle ? `"${taskTitle}" ` : ""}(#${taskId})`
      );
    }
    if (founderNotes) {
      lines.push(`Founder Notes: "${founderNotes}"`);
    }
    lines.push(`Action Payload:\n${JSON.stringify(rawPayload, null, 2)}`);

    if (isApproved) {
      lines.push(
        `Instructions: Proceed immediately to execute this approved "${actionType}" action. Once completed, publish any resulting output artifact via \`.tools/bin/blackboard artifact-create\`${
          taskId
            ? ` and mark task ${taskId} as done via \`.tools/bin/blackboard task-update ${taskId} done\`.`
            : "."
        }`
      );
    } else {
      lines.push(
        `Instructions: Do NOT execute this "${actionType}" action as-is. Review the founder's notes above, revise your draft or approach accordingly, and submit a new approval request via \`.tools/bin/blackboard approval-request\` when ready.`
      );
    }
    return lines.join("\n\n");
  }

  async proxyBlackboardRequest(
    projectPath: string,
    subPath: string,
    method: string,
    body?: unknown,
    sessionHint?: AgentaSessionHint
  ): Promise<{ status: number; data: unknown }> {
    const lockKey = path.resolve(projectPath);
    const companyFilePath = path.join(projectPath, ".80degrees_company.json");
    let company: Partial<CompanyInfo> | null = null;
    if (fsSync.existsSync(companyFilePath)) {
      try {
        company = JSON.parse(await fs.readFile(companyFilePath, "utf-8")) as Partial<CompanyInfo>;
      } catch {}
    }

    // If provisioning is currently in flight and agentaProjectId is not yet written (or on write requests), await it
    if ((!company || !company.agentaProjectId) && this.inFlightProvisioning.has(lockKey)) {
      try {
        company = await this.inFlightProvisioning.get(lockKey)!;
      } catch {}
    }

    // On write requests (e.g. POST /tasks) or when company file exists without agentaProjectId, resolve/provision on the spot
    if (company && !company.agentaProjectId && method !== "GET") {
      const projName = company.projectName || path.basename(projectPath);
      try {
        const ensured = await this.ensureCompanyProvisioned(projectPath, projName, sessionHint);
        if (ensured?.agentaProjectId) {
          company = ensured;
        } else {
          const initialized = await this.initializeCompany(
            projectPath,
            projName,
            { name: company.name, tagline: company.tagline },
            sessionHint
          );
          if (initialized?.agentaProjectId) {
            company = initialized;
          }
        }
      } catch {}
    }

    const fallbackRoster = getCompanyRoster(company?.agents);

    if (!company || !company.agentaProjectId) {
      if (method === "GET") {
        if (subPath.startsWith("/tasks")) {
          return { status: 200, data: { count: 0, tasks: [], agents: fallbackRoster } };
        }
        if (subPath.startsWith("/approvals")) {
          return { status: 200, data: { count: 0, approvals: [] } };
        }
        if (subPath.startsWith("/artifacts")) {
          return { status: 200, data: { count: 0, artifacts: [] } };
        }
        if (subPath.startsWith("/briefing")) {
          return {
            status: 200,
            data: {
              summary: "Provisioning company workspace…",
              metrics: {
                total_tasks: 0,
                backlog: 0,
                in_progress: 0,
                review: 0,
                done: 0,
                blocked: 0,
                pending_approvals: 0,
                total_artifacts: 0,
              },
              pending_approvals: [],
              active_tasks: [],
              blocked_tasks: [],
              recent_artifacts: [],
              agents: fallbackRoster,
            },
          };
        }
      }
      return !company
        ? { status: 404, data: { detail: "Company not initialized for this project" } }
        : { status: 409, data: { detail: "Company is still provisioning in Agenta" } };
    }
    const authCtx = {
      userId: company.agentaUserId,
      apiKey: company.agentaApiKey,
      accessToken: sessionHint?.accessToken,
    };

    // Refresh live project agents from Agenta so newly created custom agents or deleted agents are reflected immediately
    const liveAgents = await agentaProvisioner.fetchLiveProjectAgents(
      company.agentaProjectId,
      authCtx
    );
    let activeAgents: Array<Partial<ResolvedAgentMeta>> | undefined = company.agents;
    if (Array.isArray(liveAgents)) {
      activeAgents = liveAgents;
      const prevIds = (company.agents || [])
        .map((a) => `${a.id}:${a.workflowId || ""}:${a.slug || ""}:${a.name}`)
        .join("|");
      const nextIds = liveAgents
        .map((a) => `${a.id}:${a.workflowId || ""}:${a.slug || ""}:${a.name}`)
        .join("|");
      if (prevIds !== nextIds) {
        try {
          const latest = JSON.parse(await fs.readFile(companyFilePath, "utf-8")) as CompanyInfo;
          latest.agents = liveAgents.map((ag) => ({
            id: ag.id,
            name: ag.name,
            role: ag.role,
            category: ag.category,
            initials: ag.initials,
            color: ag.color,
            model: ag.model || undefined,
            starterPrompts: ag.starterPrompts || [],
            workflowId: ag.workflowId,
            slug: ag.slug,
            templateKey: ag.templateKey,
            isCustom: Boolean(ag.isCustom),
          }));
          latest.templateAgents = latest.agents.map((a) => a.id);
          latest.seeded = true;
          await this.writeCompanyFileSafe(companyFilePath, latest, ["agents", "templateAgents", "seeded"]);
          // Trigger background context sync so any newly created custom agent gets COMPANY.md & .tools/bin/blackboard mounted
          this.scheduleContextSync(
            projectPath,
            company.projectName || path.basename(projectPath),
            sessionHint,
            500
          );
        } catch {}
      }
    }

    const fullRoster = getCompanyRoster(activeAgents);

    // Normalize task create / update payload to resolve assignee role/name/initials -> real workflow UUID
    let outboundBody = body;
    if (
      (method === "POST" || method === "PATCH") &&
      subPath.startsWith("/tasks") &&
      body &&
      typeof body === "object" &&
      !Array.isArray(body)
    ) {
      const b = { ...(body as Record<string, unknown>) };
      const rawAssignee =
        b.assignee_agent_id !== undefined
          ? b.assignee_agent_id
          : b.assignee_role !== undefined
          ? b.assignee_role
          : b.assignee;
      if (rawAssignee === null || rawAssignee === "") {
        b.assignee_agent_id = null;
      } else if (typeof rawAssignee === "string") {
        const resolvedUuid = resolveAssigneeUuid(rawAssignee, activeAgents);
        if (resolvedUuid) {
          b.assignee_agent_id = resolvedUuid;
          const deps = Array.isArray(b.dependencies) ? b.dependencies : [];
          const assigneeMeta = resolveAgentMetadata(resolvedUuid, activeAgents);
          if (
            method === "POST" &&
            !b.status &&
            deps.length === 0 &&
            assigneeMeta &&
            !assigneeMeta.isEngineering &&
            assigneeMeta.id !== "engineering"
          ) {
            b.status = "in_progress";
          }
        } else {
          delete b.assignee_agent_id;
        }
      }
      delete b.assignee_role;
      delete b.assignee;
      outboundBody = b;
    }

    const isTaskCreate = method === "POST" && /^\/tasks(\?|$)/.test(subPath);
    // Before PATCH /tasks/:id, snapshot blocked tasks (if marking done) or check prior task state (if marking in_progress)
    const isTaskPatch = method === "PATCH" && /^\/tasks\/[^/?]+(\?|$)/.test(subPath);
    const patchStatus =
      isTaskPatch &&
      outboundBody &&
      typeof outboundBody === "object" &&
      "status" in outboundBody &&
      typeof (outboundBody as Record<string, unknown>).status === "string"
        ? String((outboundBody as Record<string, unknown>).status)
        : undefined;

    let blockedBeforePatch = new Set<string>();
    if (isTaskPatch && patchStatus === "done" && this.shouldAutoTrigger(company)) {
      blockedBeforePatch = await this.fetchBlockedTaskIds(company.agentaProjectId, authCtx);
    }

    const res = await agentaProvisioner.callBlackboardApi(
      company.agentaProjectId,
      subPath,
      method,
      outboundBody,
      authCtx
    );
    if (method !== "GET") {
      this.metricsCache.delete(company.agentaProjectId);
    }

    if (res.status >= 200 && res.status < 300 && res.data && typeof res.data === "object") {
      const payload = { ...(res.data as Record<string, unknown>) };
      if (Array.isArray(payload.tasks)) {
        payload.tasks = payload.tasks.map((t) => this.enrichBlackboardTask(t, activeAgents));
        payload.agents = fullRoster;
      }
      if (payload.task && typeof payload.task === "object") {
        const enrichedTask = this.enrichBlackboardTask(payload.task, activeAgents);
        payload.task = enrichedTask;

        if ((isTaskPatch || isTaskCreate) && this.shouldAutoTrigger(company)) {
          const effectiveStatus = isTaskPatch
            ? patchStatus
            : typeof enrichedTask.status === "string"
            ? enrichedTask.status
            : undefined;
          if (isTaskPatch && effectiveStatus === "done" && blockedBeforePatch.size > 0) {
            await this.syncGatewayForProject(company.projectPath || projectPath, company.projectName || projectName);
            const unblockedDispatches = await this.dispatchNewlyUnblockedTasks(
              company.agentaProjectId,
              blockedBeforePatch,
              activeAgents,
              authCtx,
              { completedTask: enrichedTask }
            );
            if (unblockedDispatches.length > 0) {
              payload.unblocked_dispatches = unblockedDispatches;
              payload.continuation = unblockedDispatches[0];
            }
          } else if (effectiveStatus === "in_progress") {
            const taskId = typeof enrichedTask.id === "string" ? enrichedTask.id : undefined;
            const targetAgent =
              (typeof enrichedTask.assignee_workflow_id === "string" &&
                enrichedTask.assignee_workflow_id) ||
              (typeof enrichedTask.assignee_role === "string" && enrichedTask.assignee_role);
            if (
              taskId &&
              (enrichedTask.assignee_is_engineering ||
                enrichedTask.assignee_role === "engineering") &&
              this.canDispatchTaskTurn(company.agentaProjectId, taskId)
            ) {
              const taskTitle = String(enrichedTask.title || "Implement task");
              const taskDesc =
                typeof enrichedTask.description === "string"
                  ? enrichedTask.description
                  : "";
              const engRes = await this.dispatchTaskToEngineering({
                projectPath: company.projectPath || projectPath,
                projectName: company.projectName || path.basename(projectPath),
                promptText: taskDesc ? `${taskTitle}\n\n${taskDesc}` : taskTitle,
                taskId,
              });
              payload.engineering_dispatch = engRes;
            } else if (
              taskId &&
              targetAgent &&
              !enrichedTask.assignee_is_engineering &&
              enrichedTask.assignee_role !== "engineering" &&
              !enrichedTask.assignee_removed &&
              this.canDispatchTaskTurn(company.agentaProjectId, taskId)
            ) {
              await this.syncGatewayForProject(
                company.projectPath || projectPath,
                company.projectName || path.basename(projectPath)
              );
              const prompt = this.buildTaskExecutionPrompt(enrichedTask);
              const dispatchRes = await agentaProvisioner.dispatchAgentTurn(
                company.agentaProjectId,
                targetAgent,
                prompt,
                {
                  companyAgents: activeAgents,
                  authContext: authCtx,
                }
              );
              payload.continuation = dispatchRes;
            }
          }
        }
      }
      if (Array.isArray(payload.approvals)) {
        payload.approvals = payload.approvals.map((a) => this.enrichBlackboardApproval(a, activeAgents));
      }
      if (payload.approval && typeof payload.approval === "object") {
        const enrichedApproval = this.enrichBlackboardApproval(payload.approval, activeAgents);
        const isResolveEndpoint =
          method === "POST" && /^\/approvals\/[^/?]+\/resolve(\?|$)/.test(subPath);

        if (isResolveEndpoint) {
          let linkedTask: Record<string, unknown> | null = null;
          const linkedTaskId =
            typeof enrichedApproval.task_id === "string" ? enrichedApproval.task_id : undefined;

          if (linkedTaskId) {
            try {
              const taskRes = await agentaProvisioner.callBlackboardApi(
                company.agentaProjectId,
                `/tasks/${encodeURIComponent(linkedTaskId)}`,
                "GET",
                undefined,
                authCtx
              );
              if (
                taskRes.status === 200 &&
                taskRes.data &&
                typeof taskRes.data === "object" &&
                "task" in taskRes.data &&
                taskRes.data.task &&
                typeof taskRes.data.task === "object"
              ) {
                linkedTask = taskRes.data.task as Record<string, unknown>;
              }
            } catch {}

            const currentTaskStatus =
              typeof linkedTask?.status === "string" ? linkedTask.status : undefined;
            const approvalStatus = String(enrichedApproval.status || "").toLowerCase();
            const rawAppPayload =
              enrichedApproval.payload && typeof enrichedApproval.payload === "object"
                ? (enrichedApproval.payload as Record<string, unknown>)
                : {};

            if (approvalStatus === "approved") {
              const nextTaskStatus =
                rawAppPayload.complete_task_on_approve === true
                  ? "done"
                  : currentTaskStatus === "review" || currentTaskStatus === "blocked"
                  ? "in_progress"
                  : undefined;
              if (nextTaskStatus) {
                await agentaProvisioner
                  .callBlackboardApi(
                    company.agentaProjectId,
                    `/tasks/${encodeURIComponent(linkedTaskId)}`,
                    "PATCH",
                    { status: nextTaskStatus },
                    authCtx
                  )
                  .catch(() => {});
              }
            } else if (approvalStatus === "rejected" && currentTaskStatus === "review") {
              await agentaProvisioner
                .callBlackboardApi(
                  company.agentaProjectId,
                  `/tasks/${encodeURIComponent(linkedTaskId)}`,
                  "PATCH",
                  { status: "in_progress" },
                  authCtx
                )
                .catch(() => {});
            }
          }

          const actionTypeLower = String(enrichedApproval.action_type || "").toLowerCase();
          const inferredRoleFromAction =
            actionTypeLower === "publish_post"
              ? "copywriter"
              : actionTypeLower === "send_campaign"
              ? "sales"
              : actionTypeLower === "refund"
              ? "support"
              : actionTypeLower === "deploy_prod"
              ? "ops"
              : undefined;

          const targetAgent =
            (typeof enrichedApproval.agent_workflow_id === "string" &&
              enrichedApproval.agent_workflow_id) ||
            (typeof enrichedApproval.agent_role === "string" && enrichedApproval.agent_role) ||
            (typeof enrichedApproval.agent_name === "string" && enrichedApproval.agent_name) ||
            (typeof linkedTask?.assignee_agent_id === "string" && linkedTask.assignee_agent_id) ||
            inferredRoleFromAction;

          if (targetAgent) {
            const rawAppPayload =
              enrichedApproval.payload && typeof enrichedApproval.payload === "object"
                ? (enrichedApproval.payload as Record<string, unknown>)
                : {};
            const sessionId =
              typeof rawAppPayload.session_id === "string" ? rawAppPayload.session_id : undefined;
            const continuationPrompt = this.buildApprovalContinuationPrompt(
              enrichedApproval,
              linkedTask
            );
            await this.syncGatewayForProject(company.projectPath || projectPath, company.projectName || projectName);
            const dispatchResult = await agentaProvisioner.dispatchAgentTurn(
              company.agentaProjectId,
              targetAgent,
              continuationPrompt,
              {
                sessionId,
                companyAgents: activeAgents,
                authContext: authCtx,
              }
            );
            enrichedApproval.continuation = dispatchResult;
            payload.continuation = dispatchResult;
          }
        }

        payload.approval = enrichedApproval;
      }
      if (Array.isArray(payload.artifacts)) {
        payload.artifacts = payload.artifacts.map((art) => this.enrichBlackboardArtifact(art, activeAgents));
      }
      if (payload.artifact && typeof payload.artifact === "object") {
        payload.artifact = this.enrichBlackboardArtifact(payload.artifact, activeAgents);
      }
      if (subPath.startsWith("/briefing")) {
        if (Array.isArray(payload.active_tasks)) {
          payload.active_tasks = payload.active_tasks.map((t) => this.enrichBlackboardTask(t, activeAgents));
        }
        if (Array.isArray(payload.blocked_tasks)) {
          payload.blocked_tasks = payload.blocked_tasks.map((t) => this.enrichBlackboardTask(t, activeAgents));
        }
        if (Array.isArray(payload.pending_approvals)) {
          payload.pending_approvals = payload.pending_approvals.map((a) =>
            this.enrichBlackboardApproval(a, activeAgents)
          );
        }
        if (Array.isArray(payload.recent_artifacts)) {
          payload.recent_artifacts = payload.recent_artifacts.map((art) =>
            this.enrichBlackboardArtifact(art, activeAgents)
          );
        }
        payload.agents = fullRoster;
        this.metricsCache.set(company.agentaProjectId, {
          expiresAt: Date.now() + 3000,
          metrics: this.parseBriefingMetrics(payload.metrics),
        });
      }
      return { status: res.status, data: payload };
    }

    return res;
  }

  private parseBriefingMetrics(rawMetrics?: unknown): CompanyBlackboardMetrics {
    const m =
      rawMetrics && typeof rawMetrics === "object"
        ? (rawMetrics as Record<string, unknown>)
        : {};
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
    return {
      totalTasks: num(m.total_tasks ?? m.totalTasks),
      backlogTasks: num(m.backlog ?? m.backlogTasks),
      inProgressTasks: num(m.in_progress ?? m.inProgressTasks),
      reviewTasks: num(m.review ?? m.reviewTasks),
      doneTasks: num(m.done ?? m.doneTasks),
      blockedTasks: num(m.blocked ?? m.blockedTasks),
      pendingApprovals: num(m.pending_approvals ?? m.pendingApprovals),
      totalArtifacts: num(m.total_artifacts ?? m.totalArtifacts),
    };
  }

  /**
   * Queries live Blackboard summary counts for a company (cached for 3s, graceful fallback).
   */
  async getCompanyBlackboardMetrics(
    company: Partial<CompanyInfo> | null | undefined,
    sessionHint?: AgentaSessionHint
  ): Promise<CompanyBlackboardMetrics> {
    const empty = this.parseBriefingMetrics();
    if (!company || !company.agentaProjectId || company.status !== "active") {
      return empty;
    }
    const projId = company.agentaProjectId;
    const now = Date.now();
    const cached = this.metricsCache.get(projId);
    if (cached && cached.expiresAt > now) {
      return cached.metrics;
    }

    try {
      const res = await agentaProvisioner.callBlackboardApi(
        projId,
        "/briefing",
        "GET",
        undefined,
        {
          userId: company.agentaUserId,
          apiKey: company.agentaApiKey,
          accessToken: sessionHint?.accessToken,
        }
      );
      if (res.status >= 200 && res.status < 300 && res.data && typeof res.data === "object") {
        const data = res.data as Record<string, unknown>;
        const metrics = this.parseBriefingMetrics(data.metrics);
        this.metricsCache.set(projId, {
          expiresAt: Date.now() + 3000,
          metrics,
        });
        return metrics;
      }
    } catch {}
    return empty;
  }

  /**
   * Initializes or refreshes the company workspace inside the project.
   */
  async initializeCompany(
    projectPath: string,
    projectName: string,
    data: { name?: string; tagline?: string } = {},
    sessionHint?: AgentaSessionHint
  ): Promise<CompanyInfo> {
    const lockKey = path.resolve(projectPath);
    const existingLock = this.inFlightProvisioning.get(lockKey);
    if (existingLock) {
      logCompany("Service", `initializeCompany awaiting in-flight provisioning for "${projectName}"`);
      return await existingLock;
    }

    const task = this._doInitializeCompany(projectPath, projectName, data, sessionHint);
    this.inFlightProvisioning.set(lockKey, task);
    try {
      return await task;
    } finally {
      if (this.inFlightProvisioning.get(lockKey) === task) {
        this.inFlightProvisioning.delete(lockKey);
      }
    }
  }

  private async _doInitializeCompany(
    projectPath: string,
    projectName: string,
    data: { name?: string; tagline?: string } = {},
    sessionHint?: AgentaSessionHint
  ): Promise<CompanyInfo> {
    logCompany("Service", `initializeCompany started for "${projectName}"`, { projectPath, data });
    const companyFilePath = path.join(projectPath, ".80degrees_company.json");
    const companyDir = path.join(projectPath, "company");
    const agentsDir = path.join(companyDir, "agents");
    const customDir = path.join(companyDir, "custom");

    // Ensure directory skeleton exists
    await fs.mkdir(agentsDir, { recursive: true });
    await fs.mkdir(customDir, { recursive: true });

    let existing: Partial<CompanyInfo> = {};
    if (fsSync.existsSync(companyFilePath)) {
      try {
        existing = JSON.parse(await fs.readFile(companyFilePath, "utf-8"));
      } catch {}
    }

    const formattedName =
      (data.name || existing.name || projectName)
        .split(/[-_]+/)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ")
        .trim();

    const contextBundle = await buildProjectContextBundle(
      projectPath,
      projectName,
      data.name || existing.name || formattedName,
      data.tagline || existing.tagline
    );
    const resolvedCompanyName = contextBundle.companyName || formattedName;
    const projectDesc = contextBundle.description;

    const companyId = existing.id || `comp_${projectName.toLowerCase().replace(/[^a-z0-9_-]/g, "_")}`;
    const tagline = contextBundle.tagline;

    // 1. Write enriched company/COMPANY.md
    const companyMdPath = path.join(companyDir, "COMPANY.md");
    await fs.writeFile(companyMdPath, contextBundle.companyMd, "utf-8");

    // 2. Scaffold all 7 baseline Agenta packages in company/agents/<id>
    const agentSummaries: CompanyAgentSummary[] = [];

    for (const agent of BASELINE_COMPANY_AGENTS) {
      const agentFolder = path.join(agentsDir, agent.id);
      const agentPackageFiles = buildAgentPackageFiles(agent, resolvedCompanyName, projectDesc);
      await fs.mkdir(path.join(agentFolder, "ai.agenta", "agents", agent.id), { recursive: true });

      // Write plugin.json
      await fs.writeFile(
        path.join(agentFolder, "plugin.json"),
        agentPackageFiles["plugin.json"],
        "utf-8"
      );

      // Write ai.agenta/agents.json
      await fs.writeFile(
        path.join(agentFolder, "ai.agenta", "agents.json"),
        agentPackageFiles["ai.agenta/agents.json"],
        "utf-8"
      );

      // Write ai.agenta/agents/<id>/AGENTS.md
      await fs.writeFile(
        path.join(agentFolder, "ai.agenta", "agents", agent.id, "AGENTS.md"),
        agentPackageFiles["ai.agenta/agents/AGENTS.md"],
        "utf-8"
      );

      // Write ai.agenta/agents/<id>/SETUP.md
      await fs.writeFile(
        path.join(agentFolder, "ai.agenta", "agents", agent.id, "SETUP.md"),
        agentPackageFiles["ai.agenta/agents/SETUP.md"],
        "utf-8"
      );

      agentSummaries.push({
        id: agent.id,
        name: agent.name,
        role: agent.role,
        category: agent.category,
        initials: agent.initials,
        color: agent.color,
        model: agent.model,
        starterPrompts: agent.starterPrompts,
        isCustom: false,
      });
    }

    // Retain any already-registered custom agents
    if (Array.isArray(existing.agents)) {
      for (const ag of existing.agents) {
        if (ag.isCustom && !agentSummaries.some((a) => a.id === ag.id)) {
          agentSummaries.push(ag);
        }
      }
    }

    // 3. Save initial .80degrees_company.json before provisioning so concurrent readers see it
    const agentaBase = (process.env.AGENTA_WEB_URL || "http://localhost").replace(/\/$/, "");
    let agentaUrl = existing.agentaUrl || `${agentaBase}/m?project=${encodeURIComponent(projectName)}&company=${encodeURIComponent(companyId)}`;
    let status: "active" | "provisioning" = "provisioning";
    let agentaProjectId: string | undefined = existing.agentaProjectId;
    let agentaWorkspaceId: string | undefined = existing.agentaWorkspaceId;
    let agentaUserId: string | undefined = existing.agentaUserId;
    let agentaApiKey: string | undefined = existing.agentaApiKey;

    const initialCompanyInfo: CompanyInfo = {
      id: companyId,
      name: resolvedCompanyName,
      tagline,
      projectName,
      projectPath,
      createdAt: existing.createdAt || new Date().toISOString(),
      agents: agentSummaries,
      templateAgents: agentSummaries.map((a) => a.id),
      agentaProjectId,
      agentaWorkspaceId,
      agentaUserId,
      agentaApiKey,
      agentaUrl,
      status,
    };
    await this.writeCompanyFileSafe(companyFilePath, initialCompanyInfo);
    let finalAgents = agentSummaries;
    let seeded = Boolean(existing.seeded);
    try {
      logCompany("Service", `Calling agentaProvisioner.provisionCompanyAgents for "${resolvedCompanyName}"...`);
      const provisionResult = await agentaProvisioner.provisionCompanyAgents(
        resolvedCompanyName,
        projectName,
        BASELINE_COMPANY_AGENTS,
        projectDesc,
        sessionHint,
        contextBundle,
        { alreadySeeded: Boolean(existing.seeded) }
      );
      logCompany("Service", `agentaProvisioner returned:`, {
        success: provisionResult.success,
        needsAuth: provisionResult.needsAuth,
        agentaProjectId: provisionResult.agentaProjectId,
        agentaUrl: provisionResult.agentaUrl,
        error: provisionResult.error,
      });
      if (provisionResult.agentaUrl) {
        agentaUrl = provisionResult.agentaUrl;
      }
      if (provisionResult.success && provisionResult.agentaProjectId) {
        status = "active";
        agentaProjectId = provisionResult.agentaProjectId;
        agentaWorkspaceId = provisionResult.agentaWorkspaceId;
        agentaUserId = provisionResult.agentaUserId || agentaUserId;
        agentaApiKey = provisionResult.agentaApiKey || agentaApiKey;
        seeded = true;
        if (Array.isArray(provisionResult.agents)) {
          finalAgents = provisionResult.agents.map((ag) => ({
            id: ag.id,
            name: ag.name,
            role: ag.role,
            category: ag.category,
            initials: ag.initials,
            color: ag.color,
            model: ag.model || undefined,
            starterPrompts: ag.starterPrompts || [],
            workflowId: ag.workflowId,
            slug: ag.slug,
            templateKey: ag.templateKey,
            isCustom: Boolean(ag.isCustom),
          }));
        }
      } else {
        status = "provisioning";
      }
    } catch (err) {
      logCompany("Service", `agentaProvisioner threw exception:`, err);
      status = "provisioning";
    }

    const companyInfo: CompanyInfo = {
      id: companyId,
      name: resolvedCompanyName,
      tagline,
      projectName,
      projectPath,
      createdAt: existing.createdAt || new Date().toISOString(),
      agents: finalAgents,
      templateAgents: finalAgents.map((a) => a.id),
      agentaProjectId,
      agentaWorkspaceId,
      agentaUserId,
      agentaApiKey,
      agentaUrl,
      status,
      seeded,
    };
    await this.writeCompanyFileSafe(companyFilePath, companyInfo);
    if (status === "active" && agentaProjectId) {
      await this.syncGatewayForProject(projectPath, projectName, true);
    }
    return companyInfo;
  }

  /**
   * If the user previously saw the login screen and has now logged in,
   * this builds the project and baseline templates in their newly authenticated organization.
   */
  async ensureCompanyProvisioned(
    projectPath: string,
    projectName: string,
    sessionHint?: AgentaSessionHint
  ): Promise<CompanyInfo | null> {
    const lockKey = path.resolve(projectPath);
    const existingLock = this.inFlightProvisioning.get(lockKey);
    if (existingLock) {
      logCompany("Service", `ensureCompanyProvisioned awaiting in-flight provisioning for "${projectName}"`);
      return await existingLock;
    }

    const companyFilePath = path.join(projectPath, ".80degrees_company.json");
    if (!fsSync.existsSync(companyFilePath)) {
      return null;
    }
    const company: CompanyInfo = JSON.parse(await fs.readFile(companyFilePath, "utf-8"));
    const effectiveHint: AgentaSessionHint | undefined =
      sessionHint?.authState === "logged-out"
        ? sessionHint
        : {
            ...sessionHint,
            userId: company.agentaUserId,
            orgId: company.agentaWorkspaceId,
            projectId: company.agentaProjectId,
            apiKey: company.agentaApiKey,
          };
    const tenant = await agentaProvisioner.resolveActiveTenant(effectiveHint);
    if (!tenant) {
      company.status = "provisioning";
      const agentaBase = (process.env.AGENTA_WEB_URL || "http://localhost").replace(/\/$/, "");
      company.agentaUrl = `${agentaBase}/m`;
      return company;
    }

    // Verify the project still exists in Agenta before reusing it
    let projectStillExists = true;
    if (company.agentaProjectId) {
      if (tenant.projects && tenant.projects.length > 0) {
        projectStillExists = tenant.projects.some((p) => p.project_id === company.agentaProjectId);
      } else if (isPostgresConfigured()) {
        try {
          const dbCore = getCoreDb();
          const rows = await dbCore`SELECT id FROM projects WHERE id = ${company.agentaProjectId} LIMIT 1`;
          projectStillExists = Boolean(rows && rows.length > 0 && rows[0]?.id);
        } catch {}
      }
    }

    // If already active in the currently logged in user's organization, reuse it
    if (
      projectStillExists &&
      company.status === "active" &&
      company.agentaProjectId &&
      company.agentaWorkspaceId === tenant.orgId &&
      company.agentaUrl.includes(`/w/${tenant.orgId}/p/${company.agentaProjectId}`)
    ) {
      let updated = false;
      if (!company.agentaUserId && tenant.userId) {
        company.agentaUserId = tenant.userId;
        updated = true;
      }
      const liveAgents = await agentaProvisioner.fetchLiveProjectAgents(
        company.agentaProjectId,
        {
          userId: company.agentaUserId,
          apiKey: company.agentaApiKey,
          accessToken: sessionHint?.accessToken,
        }
      );
      if (Array.isArray(liveAgents)) {
        company.agents = liveAgents.map((ag) => ({
          id: ag.id,
          name: ag.name,
          role: ag.role,
          category: ag.category,
          initials: ag.initials,
          color: ag.color,
          model: ag.model || undefined,
          starterPrompts: ag.starterPrompts || [],
          workflowId: ag.workflowId,
          slug: ag.slug,
          templateKey: ag.templateKey,
          isCustom: Boolean(ag.isCustom),
        }));
        company.templateAgents = company.agents.map((a) => a.id);
        company.seeded = true;
        updated = true;
      }
      if (updated) {
        await this.writeCompanyFileSafe(companyFilePath, company).catch(() => {});
      }
      logCompany("Service", `Company "${projectName}" is already provisioned in user org ${tenant.orgId}. Reusing & scheduling context sync.`);
      this.scheduleContextSync(projectPath, projectName, sessionHint, 300);
      await this.syncGatewayForProject(projectPath, projectName, false);
      return company;
    }
    // Double-check lock after async resolveActiveTenant
    const postTenantLock = this.inFlightProvisioning.get(lockKey);
    if (postTenantLock) {
      return await postTenantLock;
    }

    const reprovisionTask = (async (): Promise<CompanyInfo> => {
      logCompany("Service", `Re-provisioning company project in active user org ${tenant.orgId} (${tenant.orgName})...`);
      const contextBundle = await buildProjectContextBundle(
        projectPath,
        projectName,
        company.name,
        company.tagline,
        company.agents
      );
      const provisionResult = await agentaProvisioner.provisionCompanyAgents(
        company.name,
        projectName,
        BASELINE_COMPANY_AGENTS,
        contextBundle.description,
        sessionHint,
        contextBundle,
        { alreadySeeded: Boolean(company.seeded) }
      );
      logCompany("Service", `ensureCompanyProvisioned outcome:`, provisionResult);

      if (provisionResult.success && provisionResult.agentaProjectId) {
        company.status = "active";
        company.agentaProjectId = provisionResult.agentaProjectId;
        company.agentaWorkspaceId = provisionResult.agentaWorkspaceId;
        company.agentaUserId = provisionResult.agentaUserId || company.agentaUserId;
        company.agentaApiKey = provisionResult.agentaApiKey || company.agentaApiKey;
        company.agentaUrl = provisionResult.agentaUrl;
        company.seeded = true;
        if (Array.isArray(provisionResult.agents)) {
          company.agents = provisionResult.agents.map((ag) => ({
            id: ag.id,
            name: ag.name,
            role: ag.role,
            category: ag.category,
            initials: ag.initials,
            color: ag.color,
            model: ag.model || undefined,
            starterPrompts: ag.starterPrompts || [],
            workflowId: ag.workflowId,
            slug: ag.slug,
            templateKey: ag.templateKey,
            isCustom: Boolean(ag.isCustom),
          }));
          company.templateAgents = company.agents.map((a) => a.id);
        }
      } else {
        company.status = "provisioning";
        company.agentaUrl = provisionResult.agentaUrl || `${process.env.AGENTA_WEB_URL || "http://localhost"}/m`;
      }
      await this.writeCompanyFileSafe(companyFilePath, company);
      if (company.status === "active" && company.agentaProjectId) {
        await this.syncGatewayForProject(projectPath, projectName, true);
      }
      return company;
    })();

    this.inFlightProvisioning.set(lockKey, reprovisionTask);
    try {
      return await reprovisionTask;
    } finally {
      if (this.inFlightProvisioning.get(lockKey) === reprovisionTask) {
        this.inFlightProvisioning.delete(lockKey);
      }
    }
  }

  /**
   * Deletes a company workspace, removes local files, and purges the project & agents from Agenta.
   */
  async deleteCompany(projectPath: string, projectName: string): Promise<boolean> {
    const companyFilePath = path.join(projectPath, ".80degrees_company.json");
    const companyDir = path.join(projectPath, "company");

    // 1. Read agentaProjectId before deleting file
    let agentaProjectId: string | undefined;
    if (fsSync.existsSync(companyFilePath)) {
      try {
        const company = JSON.parse(await fs.readFile(companyFilePath, "utf-8"));
        agentaProjectId = company.agentaProjectId;
      } catch {}
    }
    logCompany("Service", `deleteCompany called for "${projectName}" (agentaProjectId: ${agentaProjectId})`);

    // 2. Remove local files on disk
    if (fsSync.existsSync(companyFilePath)) {
      await fs.rm(companyFilePath, { force: true });
    }
    if (fsSync.existsSync(companyDir)) {
      await fs.rm(companyDir, { recursive: true, force: true });
    }

    // 3. Purge company project and its agents from Agenta via Admin API
    const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");
    const authKey = process.env.AGENTA_AUTH_KEY || "";

    if (agentaProjectId && authKey) {
      try {
        const delRes = await fetch(`${apiUrl}/admin/simple/accounts/projects/${agentaProjectId}`, {
          method: "DELETE",
          headers: {
            Authorization: `Access ${authKey}`,
          },
        });
        if (delRes.ok) {
          return true;
        }
      } catch (apiErr) {
        console.warn("[CompanyService] Could not delete company project via Agenta Admin API:", apiErr);
      }
    }

    // Fallback: Safe database deletion (only when local Postgres is enabled)
    if (isPostgresConfigured()) {
      try {
        const dbCore = getCoreDb();
        if (agentaProjectId) {
          await dbCore`DELETE FROM projects WHERE id = ${agentaProjectId} AND is_default = false`;
        } else {
          const legacyNameInAgenta = `${projectName} (Company)`;
          await dbCore`DELETE FROM projects WHERE (project_name ILIKE ${projectName} OR project_name ILIKE ${legacyNameInAgenta}) AND is_default = false`;
        }
      } catch (err) {
        console.warn("[CompanyService] Could not delete company project from Agenta DB:", err);
      }
    }
    return true;
  }

  /**
   * Reads the live Agenta workflow revision configuration, triggers/automations, and
   * mounted workspace files for a specific company agent.
   */
  async getAgentSpec(
    projectPath: string,
    projectName: string,
    agentId: string
  ): Promise<Record<string, unknown>> {
    interface AgentLlmConnection {
      mode?: "agenta" | "self_managed" | string;
      slug?: string | null;
      namespace?: "standard" | "custom" | "builtin" | "organization" | string | null;
      scope?: "project" | "organization" | string | null;
    }
    interface AgentLlmRef {
      model?: string;
      provider?: string | null;
      connection?: AgentLlmConnection | null;
      extras?: Record<string, unknown>;
      [key: string]: unknown;
    }
    interface AgentParamsRecord {
      llm?: AgentLlmRef;
      harness?: { kind?: string };
      instructions?: { agents_md?: string };
      tools?: unknown[];
      mcps?: unknown[];
      skills?: unknown[];
      runner?: { permissions?: { default?: string } };
      sandbox?: { kind?: string; credentials?: unknown[] };
    }
    interface PersistedCompanyRecord {
      agentaProjectId?: string;
      agentaApiKey?: string;
      agents?: CompanyAgentSummary[];
      agentSpecs?: Record<string, Record<string, unknown>>;
      vaultSecrets?: Array<Record<string, unknown>>;
    }
    interface RevisionQueryResponse {
      workflow_revisions?: Array<{
        workflow_variant_id?: string;
        variant_id?: string;
        data?: {
          parameters?: {
            agent?: AgentParamsRecord;
          };
        };
      }>;
    }

    const companyFilePath = path.join(projectPath, ".80degrees_company.json");
    let company: PersistedCompanyRecord = {};
    if (fsSync.existsSync(companyFilePath)) {
      try {
        company = JSON.parse(await fs.readFile(companyFilePath, "utf-8")) as PersistedCompanyRecord;
      } catch {}
    }

    const savedSpec: Record<string, unknown> =
      (company.agentSpecs && company.agentSpecs[agentId]) || {};
    const agentEntry = Array.isArray(company.agents)
      ? company.agents.find(
          (a) =>
            a.id === agentId ||
            a.workflowId === agentId ||
            Boolean(a.slug && a.slug.startsWith(`${agentId}-`))
        )
      : null;
    const workflowId = agentEntry?.workflowId;
    const projId = company.agentaProjectId;
    const apiKey = company.agentaApiKey || process.env.AGENTA_AUTH_KEY || "";
    const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");

    let liveAgentParams: AgentParamsRecord | null = null;
    if (projId && workflowId && isValidUuid(workflowId) && workflowId !== LOCAL_ENGINEERING_UUID) {
      try {
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          ...(apiKey ? { Authorization: `ApiKey ${apiKey}` } : {}),
        };
        const queryRes = await fetch(
          `${apiUrl}/workflows/revisions/query?project_id=${encodeURIComponent(projId)}`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              workflow_refs: [{ id: workflowId }],
              grouping: { by: "artifact", get: "latest" },
            }),
            signal: AbortSignal.timeout(2500),
          }
        );
        if (queryRes.ok) {
          const qData = (await queryRes.json()) as RevisionQueryResponse;
          const rev = qData?.workflow_revisions?.[0];
          if (rev?.data?.parameters?.agent) {
            liveAgentParams = rev.data.parameters.agent;
          }
        }
      } catch {}

      if (!liveAgentParams && isPostgresConfigured()) {
        try {
          const dbCore = getCoreDb();
          const rows = (await dbCore`
            SELECT data->'parameters'->'agent' as agent_params
            FROM workflow_revisions
            WHERE artifact_id = ${workflowId} AND deleted_at IS NULL
            ORDER BY created_at DESC
            LIMIT 1
          `) as unknown as Array<{ agent_params?: AgentParamsRecord }>;
          if (rows?.[0]?.agent_params) {
            liveAgentParams = rows[0].agent_params;
          }
        } catch {}
      }
    }

    let bundleFiles: Array<{ name: string; path: string; time: string; content: string }> = [];
    try {
      const bundle = await buildProjectContextBundle(projectPath, projectName);
      bundleFiles = [
        {
          name: "COMPANY.md",
          path: "COMPANY.md",
          time: "synced",
          content: bundle.companyMd,
        },
        {
          name: "CODEBASE_MAP.md",
          path: "project/CODEBASE_MAP.md",
          time: "synced",
          content: bundle.codebaseMapMd,
        },
        {
          name: "GIT_HISTORY.md",
          path: "project/GIT_HISTORY.md",
          time: "synced",
          content: bundle.gitHistoryMd,
        },
        {
          name: "CONTEXT_README.md",
          path: "CONTEXT_README.md",
          time: "synced",
          content: bundle.contextReadmeMd,
        },
      ];
    } catch {}

    const liveLlm = liveAgentParams?.llm || null;
    const liveModel =
      typeof liveLlm?.model === "string" && liveLlm.model ? liveLlm.model : undefined;
    const liveProvider =
      typeof liveLlm?.provider === "string" && liveLlm.provider ? liveLlm.provider : null;
    const liveConnection = liveLlm?.connection || null;
    const liveHarness =
      typeof liveAgentParams?.harness?.kind === "string" && liveAgentParams.harness.kind
        ? liveAgentParams.harness.kind
        : undefined;
    const liveAgentsMd =
      typeof liveAgentParams?.instructions?.agents_md === "string" &&
      liveAgentParams.instructions.agents_md
        ? liveAgentParams.instructions.agents_md
        : undefined;
    const livePolicy =
      typeof liveAgentParams?.runner?.permissions?.default === "string"
        ? liveAgentParams.runner.permissions.default
        : undefined;
    const liveSandbox =
      typeof liveAgentParams?.sandbox?.kind === "string"
        ? liveAgentParams.sandbox.kind
        : undefined;

    const gwSync = this.modelsService
      ? await ensureProjectCrbnGatewaySynced({
          projectPath,
          projectName,
          modelsService: this.modelsService,
        }).catch(() => null)
      : null;

    const savedLlm =
      savedSpec.llm && typeof savedSpec.llm === "object"
        ? (savedSpec.llm as AgentLlmRef)
        : null;

    const hasInheritedCrbnModel = Boolean(gwSync?.effectiveModel);
    const rawModelId =
      gwSync?.effectiveModel ||
      (typeof savedLlm?.model === "string" && savedLlm.model) ||
      (typeof savedSpec.modelId === "string" ? savedSpec.modelId : undefined) ||
      liveModel ||
      agentEntry?.model ||
      "";
    const resolvedModelId = hasInheritedCrbnModel
      ? rawModelId
      : rawModelId.startsWith("google/")
      ? `gemini/${rawModelId.slice("google/".length)}`
      : rawModelId;
    const resolvedHarness = hasInheritedCrbnModel
      ? "pi_core"
      : (typeof savedSpec.harness === "string" && savedSpec.harness) ||
        liveHarness ||
        "pi_core";
    const rawResolvedProvider = gwSync?.llm
      ? "openai"
      : (typeof savedLlm?.provider === "string" ? savedLlm.provider : undefined) ??
        (typeof savedSpec.provider === "string" ? savedSpec.provider : undefined) ??
        liveProvider ??
        (resolvedModelId.includes("/") ? resolvedModelId.split("/")[0] : null);
    const resolvedProvider =
      !gwSync?.llm && rawResolvedProvider === "google" ? "gemini" : rawResolvedProvider;
    const resolvedMode = gwSync?.llm
      ? "agenta"
      : savedLlm?.connection?.mode === "self_managed" || savedSpec.mode === "self_managed"
      ? "self_managed"
      : liveConnection?.mode === "self_managed"
      ? "self_managed"
      : "agenta";
    const resolvedSlug =
      gwSync?.gatewaySlug ??
      (typeof savedLlm?.connection?.slug === "string" ? savedLlm.connection.slug : undefined) ??
      (typeof savedSpec.slug === "string" ? savedSpec.slug : undefined) ??
      (typeof liveConnection?.slug === "string" ? liveConnection.slug : null);
    const resolvedNamespace = gwSync?.gatewaySlug
      ? "custom"
      : (typeof savedLlm?.connection?.namespace === "string"
          ? savedLlm.connection.namespace
          : undefined) ??
        (typeof savedSpec.namespace === "string" ? savedSpec.namespace : undefined) ??
        (typeof liveConnection?.namespace === "string" ? liveConnection.namespace : null);
    let savedRunnerDefault: string | undefined;
    if (
      savedSpec.runner &&
      typeof savedSpec.runner === "object" &&
      "permissions" in savedSpec.runner
    ) {
      const perms = savedSpec.runner.permissions;
      if (perms && typeof perms === "object" && "default" in perms) {
        if (typeof perms.default === "string") {
          savedRunnerDefault = perms.default;
        }
      }
    }
    const isAllowedPolicy = (val: string | undefined): val is string =>
      Boolean(val && ["allow_reads", "allow", "ask", "deny"].includes(val));
    const resolvedPolicy =
      (typeof savedSpec.permissionPolicy === "string" &&
      isAllowedPolicy(savedSpec.permissionPolicy)
        ? savedSpec.permissionPolicy
        : undefined) ||
      (isAllowedPolicy(savedRunnerDefault) ? savedRunnerDefault : undefined) ||
      (isAllowedPolicy(livePolicy) ? livePolicy : undefined) ||
      "allow";
    const hasConfiguredTools =
      Array.isArray(savedSpec.tools) || Array.isArray(liveAgentParams?.tools);
    const resolvedTools = Array.isArray(savedSpec.tools)
      ? savedSpec.tools
      : Array.isArray(liveAgentParams?.tools)
      ? liveAgentParams.tools
      : [];
    const derivedRefSlugs = resolvedTools
      .filter(
        (t): t is Record<string, unknown> =>
          Boolean(t && typeof t === "object" && !Array.isArray(t) && (t as Record<string, unknown>).type === "reference")
      )
      .map((t) => (typeof t.slug === "string" ? t.slug.trim() : ""))
      .filter(Boolean);
    const resolvedSubagents = Array.isArray(savedSpec.subagents)
      ? savedSpec.subagents
      : hasConfiguredTools
      ? derivedRefSlugs
      : null;

    return {
      agentId,
      workflowId: workflowId || null,
      modelId: resolvedModelId,
      provider: resolvedProvider,
      mode: resolvedMode,
      slug: resolvedSlug,
      namespace: resolvedNamespace,
      harness: resolvedHarness,
      inheritedFromCrbn: hasInheritedCrbnModel,
      reasoningEffort: gwSync?.reasoningEffort || null,
      isLocalOnlyModel: Boolean(gwSync?.isLocalOnly),
      gatewayMode: gwSync?.gatewayMode || null,
      llm:
        gwSync?.llm ||
        savedLlm ||
        liveLlm || {
          model: resolvedModelId,
          ...(resolvedProvider ? { provider: resolvedProvider } : {}),
          ...(resolvedMode !== "agenta" || resolvedSlug
            ? {
                connection: {
                  mode: resolvedMode,
                  ...(resolvedSlug ? { slug: resolvedSlug } : {}),
                  ...(resolvedNamespace ? { namespace: resolvedNamespace } : {}),
                },
              }
            : {}),
        },
      agentsMd: (() => {
        const raw =
          (typeof savedSpec.agentsMd === "string" ? savedSpec.agentsMd : undefined) ??
          liveAgentsMd ??
          null;
        if (typeof raw !== "string") return null;
        const startMarker = "<!-- 80DEGREES_COMPANY_CONTEXT_START -->";
        const endMarker = "<!-- 80DEGREES_COMPANY_CONTEXT_END -->";
        let cleaned = raw.trim();
        if (cleaned.includes(startMarker) && cleaned.includes(endMarker)) {
          const sIdx = cleaned.indexOf(startMarker);
          const eIdx = cleaned.indexOf(endMarker) + endMarker.length;
          cleaned = (cleaned.slice(0, sIdx) + cleaned.slice(eIdx))
            .replace(/^(?:\s*---\s*)+/, "")
            .trim();
        }
        return cleaned || null;
      })(),
      hasConfiguredTools,
      tools: resolvedTools,
      integrations: Array.isArray(savedSpec.integrations) ? savedSpec.integrations : [],
      subagents: resolvedSubagents,
      mcpServers: Array.isArray(savedSpec.mcpServers)
        ? savedSpec.mcpServers
        : Array.isArray(liveAgentParams?.mcps)
        ? liveAgentParams.mcps
        : [],
      skills: Array.isArray(savedSpec.skills)
        ? savedSpec.skills
        : Array.isArray(liveAgentParams?.skills)
        ? liveAgentParams.skills
        : [],
      permissionPolicy: resolvedPolicy,
      runner:
        savedSpec.runner && typeof savedSpec.runner === "object"
          ? savedSpec.runner
          : liveAgentParams?.runner || {
              permissions: {
                default: resolvedPolicy,
              },
            },
      sandboxKind:
        (typeof savedSpec.sandboxKind === "string" ? savedSpec.sandboxKind : undefined) ||
        liveSandbox ||
        "inprocess",
      customSecrets: Array.isArray(savedSpec.customSecrets)
        ? savedSpec.customSecrets
        : Array.isArray(liveAgentParams?.sandbox?.credentials)
        ? liveAgentParams.sandbox.credentials
        : [],
      vaultSecrets: Array.isArray(company.vaultSecrets) ? company.vaultSecrets : [],
      buildKit:
        savedSpec.buildKit && typeof savedSpec.buildKit === "object"
          ? savedSpec.buildKit
          : null,
      automations: Array.isArray(savedSpec.automations) ? savedSpec.automations : [],
      files: bundleFiles,
    };
  }

  /**
   * Persists agent configuration changes to `.80degrees_company.json` AND commits a new
   * workflow revision to Agenta when the agent has a provisioned Agenta workflow.
   */
  async updateAgentSpec(
    projectPath: string,
    projectName: string,
    agentId: string,
    patch: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    interface MutableCompanyRecord {
      id?: string;
      name?: string;
      projectName?: string;
      projectPath?: string;
      status?: string;
      agentaProjectId?: string;
      agentaApiKey?: string;
      agents?: CompanyAgentSummary[];
      agentSpecs?: Record<string, Record<string, unknown>>;
      [key: string]: unknown;
    }
    interface RevisionCommitQueryResponse {
      workflow_revisions?: Array<{
        workflow_variant_id?: string;
        variant_id?: string;
        data?: {
          parameters?: {
            agent?: Record<string, Record<string, unknown>>;
            [key: string]: unknown;
          };
          [key: string]: unknown;
        };
      }>;
    }

    const companyFilePath = path.join(projectPath, ".80degrees_company.json");
    let company: MutableCompanyRecord = {
      id: `comp_${Date.now()}`,
      name: projectName,
      projectName,
      projectPath,
      status: "active",
      agents: [],
      agentSpecs: {},
    };
    if (fsSync.existsSync(companyFilePath)) {
      try {
        company = JSON.parse(await fs.readFile(companyFilePath, "utf-8")) as MutableCompanyRecord;
      } catch {}
    }

    if (!company.agentSpecs || typeof company.agentSpecs !== "object") {
      company.agentSpecs = {};
    }
    if (patch.newVaultSecret && typeof patch.newVaultSecret === "object") {
      const existingVault = Array.isArray(company.vaultSecrets) ? company.vaultSecrets : [];
      const candidate = patch.newVaultSecret as Record<string, unknown>;
      if (typeof candidate.slug === "string" && candidate.slug) {
        const filtered = existingVault.filter(
          (s) => !(s && typeof s === "object" && (s as Record<string, unknown>).slug === candidate.slug)
        );
        company.vaultSecrets = [...filtered, candidate];
      }
    }
    const cleanPatch = { ...patch };
    delete cleanPatch.newVaultSecret;

    const existingSpec = company.agentSpecs[agentId] || {};
    const nextSpec: Record<string, unknown> = {
      ...existingSpec,
      ...cleanPatch,
      updatedAt: new Date().toISOString(),
    };
    company.agentSpecs[agentId] = nextSpec;

    const agentEntry = Array.isArray(company.agents)
      ? company.agents.find(
          (a) =>
            a.id === agentId ||
            a.workflowId === agentId ||
            Boolean(a.slug && a.slug.startsWith(`${agentId}-`))
        )
      : null;
    if (agentEntry && typeof nextSpec.modelId === "string") {
      agentEntry.model = nextSpec.modelId;
    }

    await this.writeCompanyFileSafe(companyFilePath, company, [
      "agentSpecs",
      "vaultSecrets",
      ...(agentEntry ? ["agents"] : []),
    ]);

    const workflowId = agentEntry?.workflowId;
    const projId = company.agentaProjectId;
    const apiKey = company.agentaApiKey || process.env.AGENTA_AUTH_KEY || "";
    const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");

    if (projId && workflowId && isValidUuid(workflowId) && workflowId !== LOCAL_ENGINEERING_UUID) {
      try {
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          ...(apiKey ? { Authorization: `ApiKey ${apiKey}` } : {}),
        };
        const queryRes = await fetch(
          `${apiUrl}/workflows/revisions/query?project_id=${encodeURIComponent(projId)}`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              workflow_refs: [{ id: workflowId }],
              grouping: { by: "artifact", get: "latest" },
            }),
            signal: AbortSignal.timeout(2500),
          }
        );
        if (queryRes.ok) {
          const qData = (await queryRes.json()) as RevisionCommitQueryResponse;
          const latestRev = qData?.workflow_revisions?.[0];
          const variantId = latestRev?.workflow_variant_id || latestRev?.variant_id;
          if (latestRev?.data?.parameters?.agent && variantId) {
            const prevAgent = latestRev.data.parameters.agent;
            const prevRunnerPerms =
              prevAgent.runner && typeof prevAgent.runner.permissions === "object"
                ? (prevAgent.runner.permissions as Record<string, unknown>)
                : {};
            const composedLlm =
              nextSpec.llm && typeof nextSpec.llm === "object"
                ? (nextSpec.llm as Record<string, unknown>)
                : typeof nextSpec.modelId === "string" && nextSpec.modelId
                ? {
                    ...(prevAgent.llm || {}),
                    model: nextSpec.modelId,
                    ...(typeof nextSpec.provider === "string" && nextSpec.provider
                      ? { provider: nextSpec.provider }
                      : {}),
                    ...(nextSpec.mode === "self_managed" || nextSpec.slug
                      ? {
                          connection: {
                            mode: nextSpec.mode === "self_managed" ? "self_managed" : "agenta",
                            ...(typeof nextSpec.slug === "string" && nextSpec.slug
                              ? { slug: nextSpec.slug }
                              : {}),
                            ...(typeof nextSpec.namespace === "string" && nextSpec.namespace
                              ? { namespace: nextSpec.namespace }
                              : {}),
                          },
                        }
                      : {}),
                  }
                : prevAgent.llm;
            const updatedAgent = {
              ...prevAgent,
              ...(composedLlm ? { llm: composedLlm } : {}),
              ...(typeof nextSpec.harness === "string" && nextSpec.harness
                ? { harness: { ...(prevAgent.harness || {}), kind: nextSpec.harness } }
                : {}),
              ...(typeof nextSpec.agentsMd === "string"
                ? {
                    instructions: {
                      ...(prevAgent.instructions || {}),
                      agents_md: nextSpec.agentsMd,
                    },
                  }
                : {}),
              ...(Array.isArray(nextSpec.tools) ? { tools: nextSpec.tools } : {}),
              ...(Array.isArray(nextSpec.mcpServers) ? { mcps: nextSpec.mcpServers } : {}),
              ...(Array.isArray(nextSpec.skills) ? { skills: nextSpec.skills } : {}),
              ...(nextSpec.runner && typeof nextSpec.runner === "object"
                ? {
                    runner: {
                      ...(prevAgent.runner || {}),
                      ...(nextSpec.runner as Record<string, unknown>),
                      permissions: {
                        ...prevRunnerPerms,
                        ...((nextSpec.runner as Record<string, unknown>).permissions &&
                        typeof (nextSpec.runner as Record<string, unknown>).permissions === "object"
                          ? ((nextSpec.runner as Record<string, unknown>).permissions as Record<
                              string,
                              unknown
                            >)
                          : {}),
                        ...(typeof nextSpec.permissionPolicy === "string" &&
                        nextSpec.permissionPolicy
                          ? { default: nextSpec.permissionPolicy }
                          : {}),
                      },
                    },
                  }
                : typeof nextSpec.permissionPolicy === "string" && nextSpec.permissionPolicy
                ? {
                    runner: {
                      ...(prevAgent.runner || {}),
                      permissions: {
                        ...prevRunnerPerms,
                        default: nextSpec.permissionPolicy,
                      },
                    },
                  }
                : {}),
              ...(typeof nextSpec.sandboxKind === "string" || Array.isArray(nextSpec.customSecrets)
                ? {
                    sandbox: {
                      ...(prevAgent.sandbox || {}),
                      ...(typeof nextSpec.sandboxKind === "string" && nextSpec.sandboxKind
                        ? { kind: nextSpec.sandboxKind }
                        : {}),
                      ...(Array.isArray(nextSpec.customSecrets)
                        ? { credentials: nextSpec.customSecrets }
                        : {}),
                    },
                  }
                : {}),
            };

            await fetch(
              `${apiUrl}/workflows/revisions/commit?project_id=${encodeURIComponent(projId)}`,
              {
                method: "POST",
                headers,
                body: JSON.stringify({
                  workflow_revision: {
                    workflow_id: workflowId,
                    workflow_variant_id: variantId,
                    slug: `rev-${Date.now().toString(36)}`,
                    name: "default",
                    data: {
                      ...latestRev.data,
                      parameters: {
                        ...latestRev.data.parameters,
                        agent: updatedAgent,
                      },
                    },
                    message: "Update agent configuration from 80degrees Company UI",
                  },
                }),
                signal: AbortSignal.timeout(2500),
              }
            );
          }
        }
      } catch {}
    }

    return this.getAgentSpec(projectPath, projectName, agentId);
  }

  private async resolveAgentaServiceAuth(
    projectPath: string,
    projectName?: string
  ): Promise<{
    projId: string;
    apiKey: string;
    apiUrl: string;
  } | null> {
    const companyFilePath = path.join(projectPath, ".80degrees_company.json");
    const readAuth = async () => {
      let projId = "";
      let apiKey = process.env.AGENTA_AUTH_KEY || "";
      if (fsSync.existsSync(companyFilePath)) {
        try {
          const parsed: unknown = JSON.parse(await fs.readFile(companyFilePath, "utf-8"));
          if (isPlainRecord(parsed)) {
            if (typeof parsed.agentaProjectId === "string") projId = parsed.agentaProjectId;
            if (typeof parsed.agentaApiKey === "string") apiKey = parsed.agentaApiKey;
          }
        } catch {}
      }
      if (!projId || !isValidUuid(projId) || projId === "00000000-0000-0000-0000-000000000001") {
        return null;
      }
      const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");
      return { projId, apiKey, apiUrl };
    };

    const existing = await readAuth();
    if (existing) return existing;

    if (
      projectName &&
      process.env.NODE_ENV !== "test" &&
      process.env.BUN_ENV !== "test"
    ) {
      try {
        await this.initializeCompany(projectPath, projectName, {});
        return await readAuth();
      } catch {}
    }
    return null;
  }

  private async forwardAgentaJson(
    auth: { projId: string; apiKey: string; apiUrl: string },
    apiPathWithQuery: string,
    method: string,
    body?: unknown,
    timeoutMs = 20_000
  ): Promise<{ status: number; data: unknown }> {
    const sep = apiPathWithQuery.includes("?") ? "&" : "?";
    const targetUrl = `${auth.apiUrl}${apiPathWithQuery}${sep}project_id=${encodeURIComponent(
      auth.projId
    )}`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(auth.apiKey ? { Authorization: `ApiKey ${auth.apiKey}` } : {}),
    };
    if (method === "POST") {
      headers["Idempotency-Key"] = `proxy-${crypto.randomUUID()}`;
    }
    const res = await fetch(targetUrl, {
      method,
      headers,
      body:
        method !== "GET" && method !== "HEAD" && body !== undefined
          ? JSON.stringify(body)
          : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 204) {
      return { status: 204, data: null };
    }
    const data = await res.json().catch(async () => ({
      detail: (await res.text().catch(() => "")) || `HTTP ${res.status}`,
    }));
    return { status: res.status, data };
  }

  /**
   * Proxies `/api/projects/:name/company/tools/*` directly to Agenta's `/api/tools/*`.
   */
  async proxyToolsRequest(
    projectPath: string,
    projectName: string,
    subPath: string,
    method: string,
    body?: unknown
  ): Promise<{ status: number; data: unknown }> {
    const auth = await this.resolveAgentaServiceAuth(projectPath, projectName);
    if (!auth) {
      if (method === "GET" || subPath.includes("/query")) {
        return {
          status: 200,
          data: { count: 0, connections: [], integrations: [], categories: [], providers: [] },
        };
      }
      return { status: 503, data: { detail: "Agenta tools gateway is not connected." } };
    }

    const [rawPathOnly, rawQueryStr] = subPath.split("?");
    let normalizedPath = rawPathOnly;
    if (/^\/catalog\/integrations\/?$/.test(rawPathOnly)) {
      normalizedPath = "/catalog/providers/composio/integrations/";
    } else {
      const shortToolsMatch = rawPathOnly.match(
        /^\/catalog\/integrations\/([^/]+)\/([^/]+)\/tools\/?$/
      );
      if (shortToolsMatch) {
        normalizedPath = `/catalog/providers/${shortToolsMatch[1]}/integrations/${shortToolsMatch[2]}/actions/`;
      }
    }
    const queryParams = new URLSearchParams(rawQueryStr || "");
    if (/^\/connections\/query\/?$/.test(normalizedPath) && isPlainRecord(body)) {
      if (typeof body.provider_key === "string" && body.provider_key && !queryParams.has("provider_key")) {
        queryParams.set("provider_key", body.provider_key);
      }
      if (typeof body.integration_key === "string" && body.integration_key && !queryParams.has("integration_key")) {
        queryParams.set("integration_key", body.integration_key);
      }
    }
    const qsBuilt = queryParams.toString();
    const effectiveSubPath = qsBuilt ? `${normalizedPath}?${qsBuilt}` : normalizedPath;

    let outboundBody: unknown = body;
    if (/^\/call\/?$/.test(normalizedPath) && method === "POST" && isPlainRecord(body)) {
      if (!body.data && typeof body.integration === "string" && typeof body.action === "string") {
        const provKey =
          typeof body.provider === "string" && body.provider.trim()
            ? body.provider.trim()
            : "composio";
        const integKey = body.integration.trim().toLowerCase();
        const actionKey = body.action.trim();
        const hintSlug =
          typeof body.connection_slug === "string" && body.connection_slug.trim()
            ? body.connection_slug.trim()
            : undefined;

        const qRes = await this.forwardAgentaJson(
          auth,
          `/tools/connections/query?provider_key=${encodeURIComponent(
            provKey
          )}&integration_key=${encodeURIComponent(integKey)}`,
          "POST",
          {}
        );
        const qConns =
          isPlainRecord(qRes.data) && Array.isArray(qRes.data.connections)
            ? qRes.data.connections.filter(isPlainRecord)
            : [];
        const validConns = qConns.filter((c) => {
          const flags = isPlainRecord(c.flags) ? c.flags : {};
          const rowInteg = typeof c.integration_key === "string" ? c.integration_key.toLowerCase() : "";
          return (
            rowInteg === integKey &&
            flags.is_active !== false &&
            flags.is_valid === true &&
            typeof c.slug === "string"
          );
        });
        const chosen =
          (hintSlug ? validConns.find((c) => c.slug === hintSlug || c.id === hintSlug) : undefined) ||
          validConns.find((c) => c.is_default) ||
          validConns[0];
        const resolvedSlug = typeof chosen?.slug === "string" ? chosen.slug : null;
        if (!resolvedSlug) {
          return {
            status: 200,
            data: {
              ok: false,
              code: "connection_required",
              integration: integKey,
              provider: provKey,
              message: `No active connection found for '${integKey}'. Connect '${integKey}' in Integrations first.`,
            },
          };
        }
        const argsPayload = isPlainRecord(body.arguments) ? body.arguments : {};
        outboundBody = {
          data: {
            id: `call_${crypto.randomUUID().slice(0, 12)}`,
            type: "function",
            function: {
              name: `tools.${provKey}.${integKey}.${actionKey}.${resolvedSlug}`,
              arguments: argsPayload,
            },
          },
        };
      }
    }

    try {
      const agRes = await this.forwardAgentaJson(
        auth,
        `/tools${effectiveSubPath}`,
        method,
        outboundBody,
        25_000
      );
      if (
        agRes.status === 200 &&
        /^\/call\/?$/.test(normalizedPath) &&
        isPlainRecord(agRes.data) &&
        isPlainRecord(agRes.data.call)
      ) {
        const callObj = agRes.data.call;
        const callData = isPlainRecord(callObj.data) ? callObj.data : null;
        const rawContent = callData?.content;
        if (typeof rawContent === "string") {
          try {
            return { status: 200, data: JSON.parse(rawContent) };
          } catch {
            return { status: 200, data: { result: rawContent, status: callObj.status } };
          }
        }
      }
      return agRes;
    } catch (err) {
      return {
        status: 502,
        data: { detail: err instanceof Error ? err.message : String(err) },
      };
    }
  }

  /**
   * Proxies `/api/projects/:name/company/mcp/*` directly to Agenta's `/gateways/mcps/*` and `/vault/v1/secrets/*`.
   */
  async proxyMcpRequest(
    projectPath: string,
    projectName: string,
    subPath: string,
    method: string,
    body?: unknown
  ): Promise<{ status: number; data: unknown }> {
    const auth = await this.resolveAgentaServiceAuth(projectPath, projectName);
    if (!auth) {
      if (method === "GET" || subPath.includes("/query")) {
        return { status: 200, data: { count: 0, endpoints: [], secrets: [] } };
      }
      return { status: 503, data: { detail: "Agenta MCP gateway is not connected." } };
    }

    const [pathname] = subPath.split("?");
    try {
      if (/^\/secrets\/?$/.test(pathname)) {
        if (method === "GET") {
          const secRes = await this.forwardAgentaJson(auth, "/vault/v1/secrets/", "GET");
          const list = Array.isArray(secRes.data) ? secRes.data.filter(isPlainRecord) : [];
          const secrets = list
            .filter((s) => s.kind === "custom_secret" || s.kind === "mcp_secret")
            .map((s) => {
              const hdr = isPlainRecord(s.header) ? s.header : {};
              const lifecycle = isPlainRecord(s.lifecycle) ? s.lifecycle : {};
              return {
                id: s.id,
                slug: s.slug || s.id,
                name: typeof hdr.name === "string" && hdr.name ? hdr.name : String(s.slug || s.id),
                created_at: lifecycle.created_at,
              };
            });
          return { status: 200, data: { count: secrets.length, secrets } };
        }
        if (method === "POST") {
          const reqBody = isPlainRecord(body) ? body : {};
          const name = typeof reqBody.name === "string" ? reqBody.name.trim() : "";
          const value = typeof reqBody.value === "string" ? reqBody.value : "";
          if (!name || !value) {
            return {
              status: 400,
              data: { detail: { code: "invalid_secret", message: "Secret name and value are required." } },
            };
          }
          const createRes = await this.forwardAgentaJson(auth, "/vault/v1/secrets/", "POST", {
            header: { name },
            secret: {
              kind: "custom_secret",
              data: { secret: { value } },
            },
          });
          if (createRes.status >= 200 && createRes.status < 300 && isPlainRecord(createRes.data)) {
            return {
              status: 200,
              data: {
                count: 1,
                secret: {
                  id: createRes.data.id,
                  slug: createRes.data.slug || createRes.data.id,
                  name,
                },
              },
            };
          }
          return createRes;
        }
      }

      return await this.forwardAgentaJson(auth, `/gateways/mcps${subPath}`, method, body);
    } catch (err) {
      return {
        status: 502,
        data: { detail: err instanceof Error ? err.message : String(err) },
      };
    }
  }

  /**
   * Proxies `/api/projects/:name/company/skills/*` directly to Agenta's `/api/skills/*`.
   */
  async proxySkillsRequest(
    projectPath: string,
    projectName: string,
    subPath: string,
    method: string,
    body?: unknown
  ): Promise<{ status: number; data: unknown }> {
    const auth = await this.resolveAgentaServiceAuth(projectPath, projectName);
    if (!auth) {
      if (method === "GET" || subPath.includes("/query")) {
        return { status: 200, data: { count: 0, skills: [], builtin: [] } };
      }
      return { status: 503, data: { detail: "Agenta skills registry is not connected." } };
    }
    try {
      return await this.forwardAgentaJson(auth, `/skills${subPath}`, method, body);
    } catch (err) {
      return {
        status: 502,
        data: { detail: err instanceof Error ? err.message : String(err) },
      };
    }
  }

  /**
   * Proxies `/api/projects/:name/company/triggers/*` directly to Agenta's `/api/triggers/*`
   * (and `/connections/query` to `/api/tools/connections/query`).
   */
  async proxyTriggersRequest(
    projectPath: string,
    projectName: string,
    subPath: string,
    method: string,
    body?: unknown
  ): Promise<{ status: number; data: unknown }> {
    const auth = await this.resolveAgentaServiceAuth(projectPath, projectName);
    if (!auth) {
      if (method === "GET" || subPath.includes("/query")) {
        return {
          status: 200,
          data: {
            count: 0,
            schedules: [],
            subscriptions: [],
            deliveries: [],
            connections: [],
            integrations: [],
          },
        };
      }
      return { status: 503, data: { detail: "Agenta triggers service is not connected." } };
    }
    const [pathname] = subPath.split("?");
    const upstreamPath = /^\/connections\/query\/?$/.test(pathname)
      ? `/tools${subPath}`
      : `/triggers${subPath}`;
    try {
      return await this.forwardAgentaJson(auth, upstreamPath, method, body);
    } catch (err) {
      return {
        status: 502,
        data: { detail: err instanceof Error ? err.message : String(err) },
      };
    }
  }

  /**
   * Proxies and manages Agenta Drive / Mounts operations (`/mounts/*` and `/sessions/mounts/*`).
   * Bridges live Agenta mounts with a real durable filesystem drive per agent at
   * `<projectPath>/.80degrees/mounts/<agentId>/` plus the live `project/` workspace tree.
   */
  async proxyMountsRequest(
    projectPath: string,
    projectName: string,
    subPath: string,
    method: string,
    body?: unknown
  ): Promise<{
    status: number;
    data?: unknown;
    rawBody?: Uint8Array | string;
    headers?: Record<string, string>;
  }> {
    interface MountRecord {
      id: string;
      name: string;
      slug: string;
      artifact_id?: string | null;
      session_id?: string | null;
      origin: "agent" | "session";
      rootDir: string;
    }
    interface MountFileEntry {
      path: string;
      name: string;
      is_folder: boolean;
      size: number;
      mtime: number;
      item_count?: number;
      origin: "agent" | "session";
    }

    const [pathnameOnly, queryStr] = subPath.split("?");
    const cleanPath = ("/" + pathnameOnly.replace(/^\/+/, "")).replace(/\/+$/, "") || "/";
    const searchParams = new URLSearchParams(queryStr || "");
    const reqBody =
      body && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};

    const mountsBaseDir = path.join(projectPath, ".80degrees", "mounts");
    await fs.mkdir(mountsBaseDir, { recursive: true });

    const normalizeAgentKey = (rawId: string): string => {
      const cleaned = rawId
        .replace(/^mount-(?:agent|cwd)-/, "")
        .replace(/[^a-zA-Z0-9._-]/g, "-")
        .trim();
      return cleaned || "ops";
    };

    const ensureAgentDriveSeeded = async (agentKey: string): Promise<string> => {
      const agentDir = path.join(mountsBaseDir, agentKey);
      const agentFilesDir = path.join(agentDir, "agent-files");
      await fs.mkdir(agentFilesDir, { recursive: true });

      const markerPath = path.join(agentDir, ".seeded_v1");
      if (!fsSync.existsSync(markerPath)) {
        try {
          const bundle = await buildProjectContextBundle(projectPath, projectName);
          await fs.writeFile(path.join(agentFilesDir, "COMPANY.md"), bundle.companyMd, "utf-8");
          await fs.writeFile(
            path.join(agentFilesDir, "CODEBASE_MAP.md"),
            bundle.codebaseMapMd,
            "utf-8"
          );
          await fs.writeFile(
            path.join(agentFilesDir, "GIT_HISTORY.md"),
            bundle.gitHistoryMd,
            "utf-8"
          );
          await fs.writeFile(
            path.join(agentFilesDir, "CONTEXT_README.md"),
            bundle.contextReadmeMd,
            "utf-8"
          );
        } catch {}

        await fs.writeFile(markerPath, new Date().toISOString(), "utf-8");
      }
      return agentDir;
    };

    const resolveMountById = async (mountIdOrAgentId: string): Promise<MountRecord> => {
      const isAgentMount = mountIdOrAgentId.startsWith("mount-agent-");
      const agentKey = normalizeAgentKey(mountIdOrAgentId);
      const rootDir = await ensureAgentDriveSeeded(agentKey);
      return {
        id: isAgentMount ? `mount-agent-${agentKey}` : `mount-cwd-${agentKey}`,
        name: isAgentMount ? "agent-files" : "cwd",
        slug: isAgentMount ? "agent-files" : "cwd",
        artifact_id: agentKey,
        session_id: `sess-${agentKey}`,
        origin: isAgentMount ? "agent" : "session",
        rootDir,
      };
    };

    const IGNORED_NAMES: Record<string, true> = {
      node_modules: true,
      ".git": true,
      dist: true,
      build: true,
      ".80degrees": true,
      ".vite": true,
      ".next": true,
      ".DS_Store": true,
      ".seeded_v1": true,
      ".80degrees_chat.json": true,
      ".80degrees_checkpoints.json": true,
      ".80degrees_branches.json": true,
      ".80degrees_meta.json": true,
      ".80degrees_company.json": true,
    };

    const GITIGNORED_NAMES: Record<string, true> = {
      node_modules: true,
      dist: true,
      build: true,
      coverage: true,
      ".env": true,
      ".env.local": true,
      "bun.lock": true,
      "package-lock.json": true,
    };

    const isHiddenSegment = (seg: string): boolean => seg.startsWith(".");

    // Scan virtual drive tree combining `<agentDir>` and `<projectPath>` (under `workspace/`)
    const scanVirtualTree = async (
      rootDir: string,
      opts: { includeHidden?: boolean; includeGitignored?: boolean }
    ): Promise<MountFileEntry[]> => {
      const results: MountFileEntry[] = [];

      const walk = async (
        absDir: string,
        relPrefix: string,
        origin: "agent" | "session",
        maxDepth: number,
        currentDepth: number
      ) => {
        if (currentDepth > maxDepth) return;
        let entries: Dirent[] = [];
        try {
          entries = await fs.readdir(absDir, { withFileTypes: true });
        } catch {
          return;
        }

        for (const entry of entries) {
          const name = entry.name;
          if (name === ".seeded_v1" || name === ".git" || name === ".80degrees") continue;
          if (!opts.includeGitignored && (IGNORED_NAMES[name] || GITIGNORED_NAMES[name])) {
            continue;
          }
          if (!opts.includeHidden && isHiddenSegment(name)) {
            continue;
          }

          const relPath = relPrefix ? `${relPrefix}/${name}` : name;
          const fullPath = path.join(absDir, name);
          const entryOrigin: "agent" | "session" =
            relPath === "agent-files" || relPath.startsWith("agent-files/")
              ? "agent"
              : origin;

          let stat: Stats | null = null;
          try {
            stat = await fs.stat(fullPath);
          } catch {
            continue;
          }

          if (entry.isDirectory()) {
            let childEntries: string[] = [];
            try {
              childEntries = (await fs.readdir(fullPath)).filter(
                (c) =>
                  c !== ".seeded_v1" &&
                  c !== ".git" &&
                  c !== ".80degrees" &&
                  (opts.includeGitignored || (!IGNORED_NAMES[c] && !GITIGNORED_NAMES[c])) &&
                  (opts.includeHidden || !isHiddenSegment(c))
              );
            } catch {}

            results.push({
              path: relPath,
              name,
              is_folder: true,
              size: 0,
              mtime: Math.floor(stat.mtimeMs),
              item_count: childEntries.length,
              origin: entryOrigin,
            });
            await walk(fullPath, relPath, entryOrigin, maxDepth, currentDepth + 1);
          } else if (entry.isFile()) {
            results.push({
              path: relPath,
              name,
              is_folder: false,
              size: stat.size,
              mtime: Math.floor(stat.mtimeMs),
              origin: entryOrigin,
            });
          }
        }
      };

      await walk(rootDir, "", "session", 6, 0);

      // Also surface live project workspace files under `project/` inside `agent-files/project`
      const projectMountPrefix = "agent-files/project";
      const projectWalkDir = projectPath;
      if (fsSync.existsSync(projectWalkDir)) {
        let topProjectChildren = 0;
        try {
          const topEntries = await fs.readdir(projectWalkDir);
          topProjectChildren = topEntries.filter(
            (c) => !IGNORED_NAMES[c] && (opts.includeHidden || !isHiddenSegment(c))
          ).length;
        } catch {}

        if (!results.some((r) => r.path === projectMountPrefix)) {
          results.push({
            path: projectMountPrefix,
            name: "project",
            is_folder: true,
            size: 0,
            mtime: Date.now() - 3600_000,
            item_count: topProjectChildren,
            origin: "agent",
          });
          // Update `agent-files` folder item_count to include `project`
          const afFolder = results.find((r) => r.path === "agent-files" && r.is_folder);
          if (afFolder) {
            afFolder.item_count = (afFolder.item_count ?? 0) + 1;
          }
        }
        await walk(projectWalkDir, projectMountPrefix, "agent", 4, 1);
      }

      return results;
    };

    const resolvePhysicalPath = (rootDir: string, virtualRelPath: string): string => {
      const cleaned = virtualRelPath.replace(/^\/+/, "").replace(/\.\./g, "");
      if (cleaned === "agent-files/project" || cleaned.startsWith("agent-files/project/")) {
        const sub = cleaned.slice("agent-files/project".length).replace(/^\/+/, "");
        return path.resolve(projectPath, sub);
      }
      return path.resolve(rootDir, cleaned);
    };

    // 1. POST /agents/query or POST /agents/sign
    if (
      (cleanPath === "/agents/query" || cleanPath === "/agents/sign") &&
      (method === "POST" || method === "GET")
    ) {
      const artifactId = String(
        reqBody.artifact_id || searchParams.get("artifact_id") || "ops"
      );
      const agentKey = normalizeAgentKey(artifactId);
      const mount = await resolveMountById(`mount-agent-${agentKey}`);
      return {
        status: 200,
        data: {
          count: 1,
          mount,
          mounts: [mount],
        },
      };
    }

    // 2. GET /sessions or POST /sessions/query
    if (
      cleanPath === "/sessions" ||
      cleanPath === "/sessions/query" ||
      cleanPath === "/query"
    ) {
      const sessionId = String(
        reqBody.session_id ||
          reqBody.artifact_id ||
          searchParams.get("session_id") ||
          searchParams.get("artifact_id") ||
          "ops"
      );
      const agentKey = normalizeAgentKey(sessionId);
      const cwdMount = await resolveMountById(`mount-cwd-${agentKey}`);
      const agentMount = await resolveMountById(`mount-agent-${agentKey}`);
      return {
        status: 200,
        data: {
          count: 2,
          mounts: [cwdMount, agentMount],
        },
      };
    }

    // 3. Match /:mountId/files...
    const filesMatch = cleanPath.match(/^\/([^/]+)\/files(?:\/([^/]+))?$/);
    if (filesMatch) {
      const mountId = decodeURIComponent(filesMatch[1]);
      const subAction = filesMatch[2] || "";
      const mount = await resolveMountById(mountId);

      // 3a. GET /:mountId/files (Summary count, Latest recents, Lazy depth=1 dir, or Full tree)
      if (!subAction && method === "GET") {
        const includeGitignored = searchParams.get("include_gitignored") === "true";
        const includeHidden = searchParams.get("show_hidden") === "true";
        const order = searchParams.get("order") || "";
        const limitParam = searchParams.get("limit");
        const depthParam = searchParams.get("depth");
        const targetDir = (searchParams.get("path") || "").replace(/^\/+|\/+$/g, "");
        const searchFilter = (searchParams.get("search") || "").trim().toLowerCase();

        const allEntries = await scanVirtualTree(mount.rootDir, {
          includeHidden: includeHidden || Boolean(searchFilter) || depthParam === "1",
          includeGitignored,
        });

        const allFilesOnly = allEntries.filter(
          (e) => !e.is_folder && (includeHidden || !e.path.split("/").some(isHiddenSegment))
        );
        const totalFilesCount = allFilesOnly.length;

        // Count-only query (`limit=0`)
        if (limitParam === "0") {
          return {
            status: 200,
            data: {
              files: [],
              total: totalFilesCount,
              total_capped: false,
            },
          };
        }

        // Recents query (`order=recent&limit=N`)
        if (order === "recent" && limitParam != null) {
          const limit = Math.max(1, Number(limitParam) || 5);
          const sortedRecents = [...allFilesOnly]
            .sort((a, b) => (b.mtime !== a.mtime ? b.mtime - a.mtime : a.path.localeCompare(b.path)))
            .slice(0, limit);
          return {
            status: 200,
            data: {
              files: sortedRecents,
              total: totalFilesCount,
              total_capped: false,
            },
          };
        }

        // Lazy directory listing (`depth=1`)
        if (depthParam === "1" && !searchFilter) {
          const immediateChildren = allEntries.filter((entry) => {
            const slashIdx = entry.path.lastIndexOf("/");
            const parent = slashIdx === -1 ? "" : entry.path.slice(0, slashIdx);
            return parent === targetDir;
          });
          return {
            status: 200,
            data: {
              files: immediateChildren,
              total: totalFilesCount,
              total_capped: false,
            },
          };
        }

        // Search or full tree
        const filtered = searchFilter
          ? allEntries.filter((e) => e.path.toLowerCase().includes(searchFilter))
          : allEntries;
        return {
          status: 200,
          data: {
            files: filtered,
            total: totalFilesCount,
            total_capped: false,
          },
        };
      }

      // 3b. GET /:mountId/files/download?path=...
      if (subAction === "download" && method === "GET") {
        const reqPath = (searchParams.get("path") || "").replace(/^\/+/, "");
        const rawDownload = searchParams.get("raw") === "1";
        const absTarget = resolvePhysicalPath(mount.rootDir, reqPath);
        if (!fsSync.existsSync(absTarget)) {
          return { status: 404, data: { detail: `File not found: ${reqPath}` } };
        }
        const stat = await fs.stat(absTarget);
        if (stat.isDirectory()) {
          // Bundle directory files into a JSON/text archive or summary for folder download
          const allUnder = (
            await scanVirtualTree(mount.rootDir, { includeHidden: true, includeGitignored: false })
          ).filter((e) => !e.is_folder && (e.path === reqPath || e.path.startsWith(`${reqPath}/`)));
          const bundleObj: Record<string, string> = {};
          for (const f of allUnder.slice(0, 100)) {
            try {
              const p = resolvePhysicalPath(mount.rootDir, f.path);
              bundleObj[f.path] = await fs.readFile(p, "utf-8");
            } catch {}
          }
          const payload = JSON.stringify(bundleObj, null, 2);
          if (rawDownload) {
            return {
              status: 200,
              rawBody: payload,
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Content-Disposition": `attachment; filename="${path.basename(reqPath) || "drive"}-archive.json"`,
              },
            };
          }
          return {
            status: 200,
            data: { path: reqPath, is_folder: true, files: bundleObj },
          };
        }

        const ext = path.extname(absTarget).toLowerCase();
        const binaryExts: Record<string, true> = {
          ".png": true,
          ".jpg": true,
          ".jpeg": true,
          ".gif": true,
          ".webp": true,
          ".ico": true,
          ".pdf": true,
          ".mp3": true,
          ".wav": true,
          ".mp4": true,
          ".webm": true,
          ".zip": true,
          ".woff": true,
          ".woff2": true,
        };
        const mimeByExt: Record<string, string> = {
          ".md": "text/markdown; charset=utf-8",
          ".txt": "text/plain; charset=utf-8",
          ".json": "application/json; charset=utf-8",
          ".csv": "text/csv; charset=utf-8",
          ".html": "text/html; charset=utf-8",
          ".js": "text/javascript; charset=utf-8",
          ".jsx": "text/javascript; charset=utf-8",
          ".ts": "text/plain; charset=utf-8",
          ".tsx": "text/plain; charset=utf-8",
          ".css": "text/css; charset=utf-8",
          ".svg": "image/svg+xml",
          ".png": "image/png",
          ".jpg": "image/jpeg",
          ".jpeg": "image/jpeg",
          ".gif": "image/gif",
          ".webp": "image/webp",
          ".pdf": "application/pdf",
          ".mp3": "audio/mpeg",
          ".wav": "audio/wav",
          ".mp4": "video/mp4",
          ".webm": "video/webm",
        };
        const mimeType = mimeByExt[ext] || "application/octet-stream";
        const buf = await fs.readFile(absTarget);

        if (rawDownload) {
          return {
            status: 200,
            rawBody: new Uint8Array(buf),
            headers: {
              "Content-Type": mimeType,
              "Content-Disposition": `attachment; filename="${path.basename(absTarget)}"`,
            },
          };
        }

        const isBinary = Boolean(binaryExts[ext]);
        return {
          status: 200,
          data: {
            path: reqPath,
            name: path.basename(absTarget),
            size: stat.size,
            mtime: Math.floor(stat.mtimeMs),
            mimeType,
            isBinary,
            content: isBinary ? undefined : buf.toString("utf-8"),
            base64: isBinary ? buf.toString("base64") : undefined,
          },
        };
      }

      // 3c. PUT /:mountId/files?path=... (Write / Save file)
      if (!subAction && method === "PUT") {
        const reqPath = String(
          searchParams.get("path") || reqBody.path || ""
        ).replace(/^\/+/, "");
        if (!reqPath) {
          return { status: 400, data: { detail: "Missing file path" } };
        }
        const absTarget = resolvePhysicalPath(mount.rootDir, reqPath);
        await fs.mkdir(path.dirname(absTarget), { recursive: true });
        const content = typeof reqBody.content === "string" ? reqBody.content : "";
        const encoding = reqBody.encoding === "base64" ? "base64" : "utf-8";
        if (encoding === "base64") {
          await fs.writeFile(absTarget, Buffer.from(content, "base64"));
        } else {
          await fs.writeFile(absTarget, content, "utf-8");
        }
        const stat = await fs.stat(absTarget);
        return {
          status: 200,
          data: {
            file: {
              path: reqPath,
              name: path.basename(absTarget),
              is_folder: false,
              size: stat.size,
              mtime: Math.floor(stat.mtimeMs),
              origin: reqPath.startsWith("agent-files/") ? "agent" : "session",
            },
          },
        };
      }

      // 3d. POST /:mountId/files/folder (Create folder)
      if (subAction === "folder" && method === "POST") {
        const reqPath = String(
          reqBody.path || searchParams.get("path") || ""
        ).replace(/^\/+|\/+$/g, "");
        if (!reqPath) {
          return { status: 400, data: { detail: "Missing folder path" } };
        }
        const absTarget = resolvePhysicalPath(mount.rootDir, reqPath);
        await fs.mkdir(absTarget, { recursive: true });
        const stat = await fs.stat(absTarget);
        return {
          status: 200,
          data: {
            folder: {
              path: reqPath,
              name: path.basename(absTarget),
              is_folder: true,
              size: 0,
              item_count: 0,
              mtime: Math.floor(stat.mtimeMs),
              origin: reqPath.startsWith("agent-files") ? "agent" : "session",
            },
          },
        };
      }

      // 3e. POST /:mountId/files/upload (Upload 1 or more files into folder)
      if (subAction === "upload" && method === "POST") {
        const destFolder = String(
          reqBody.folder || searchParams.get("folder") || searchParams.get("path") || ""
        ).replace(/^\/+|\/+$/g, "");
        const items = Array.isArray(reqBody.files) ? reqBody.files : [];
        const uploaded: MountFileEntry[] = [];

        for (const item of items) {
          if (!item || typeof item !== "object") continue;
          const rec = item as Record<string, unknown>;
          const relName = String(rec.relativePath || rec.name || "").replace(/^\/+/, "");
          if (!relName) continue;
          const targetRel = destFolder ? `${destFolder}/${relName}` : relName;
          const absTarget = resolvePhysicalPath(mount.rootDir, targetRel);
          await fs.mkdir(path.dirname(absTarget), { recursive: true });
          const rawContent = typeof rec.content === "string" ? rec.content : "";
          if (rec.encoding === "base64") {
            await fs.writeFile(absTarget, Buffer.from(rawContent, "base64"));
          } else {
            await fs.writeFile(absTarget, rawContent, "utf-8");
          }
          const stat = await fs.stat(absTarget);
          uploaded.push({
            path: targetRel,
            name: path.basename(absTarget),
            is_folder: false,
            size: stat.size,
            mtime: Math.floor(stat.mtimeMs),
            origin: targetRel.startsWith("agent-files/") ? "agent" : "session",
          });
        }
        return {
          status: 200,
          data: {
            uploaded,
            count: uploaded.length,
          },
        };
      }

      // 3f. POST /:mountId/files/rename (Move / Rename file or folder)
      if (subAction === "rename" && method === "POST") {
        const fromPath = String(reqBody.fromPath || reqBody.path || "").replace(/^\/+|\/+$/g, "");
        const toPath = String(reqBody.toPath || "").replace(/^\/+|\/+$/g, "");
        if (!fromPath || !toPath) {
          return { status: 400, data: { detail: "Missing fromPath or toPath" } };
        }
        const absFrom = resolvePhysicalPath(mount.rootDir, fromPath);
        const absTo = resolvePhysicalPath(mount.rootDir, toPath);
        if (!fsSync.existsSync(absFrom)) {
          return { status: 404, data: { detail: `Source path not found: ${fromPath}` } };
        }
        await fs.mkdir(path.dirname(absTo), { recursive: true });
        await fs.rename(absFrom, absTo);
        return {
          status: 200,
          data: {
            fromPath,
            path: toPath,
            name: path.basename(absTo),
          },
        };
      }

      // 3g. DELETE /:mountId/files?path=...
      if (!subAction && method === "DELETE") {
        const reqPath = String(
          searchParams.get("path") || reqBody.path || ""
        ).replace(/^\/+|\/+$/g, "");
        if (!reqPath) {
          return { status: 400, data: { detail: "Missing path to delete" } };
        }
        const absTarget = resolvePhysicalPath(mount.rootDir, reqPath);
        if (fsSync.existsSync(absTarget)) {
          await fs.rm(absTarget, { recursive: true, force: true });
        }
        return {
          status: 200,
          data: { deleted: true, path: reqPath },
        };
      }
    }

    return { status: 404, data: { detail: `Unhandled Mounts route: ${method} ${subPath}` } };
  }

  /* ==========================================================================
     Agent Lifecycle CRUD (Synced with Agenta Workflows)
     ========================================================================== */

  async createCustomCompanyAgent(
    projectPath: string,
    projectName: string,
    input: {
      name: string;
      role?: string;
      category?: string;
      color?: string;
      initials?: string;
      starterPrompts?: string[];
      agentsMd?: string;
      modelId?: string;
      parentId?: string;
    }
  ): Promise<CompanyAgentSummary> {
    const companyFilePath = path.join(projectPath, ".80degrees_company.json");
    let companyObj: Record<string, unknown> = {};
    if (fsSync.existsSync(companyFilePath)) {
      try {
        const parsed: unknown = JSON.parse(await fs.readFile(companyFilePath, "utf-8"));
        if (isPlainRecord(parsed)) companyObj = parsed;
      } catch {}
    }

    const cleanName = input.name.trim() || "Custom Agent";
    const baseSlug =
      cleanName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40) || "custom-agent";
    const existingAgents: CompanyAgentSummary[] = Array.isArray(companyObj.agents)
      ? (companyObj.agents as CompanyAgentSummary[])
      : [];
    let slug = existingAgents.some((a) => a.id === baseSlug || a.slug === baseSlug)
      ? `${baseSlug}-${Date.now().toString(36).slice(-4)}`
      : baseSlug;

    const words = cleanName.split(/\s+/).filter(Boolean);
    const computedInitials =
      input.initials?.trim().slice(0, 3).toUpperCase() ||
      (words.length >= 2
        ? `${words[0][0]}${words[1][0]}`.toUpperCase()
        : cleanName.slice(0, 2).toUpperCase());

    const palette = ["#2563EB", "#9333EA", "#059669", "#EA580C", "#0284C7", "#D97706"];
    const color = input.color || palette[existingAgents.length % palette.length];
    const defaultAgentsMd =
      input.agentsMd?.trim() ||
      `# ${cleanName}\n\nYou are **${cleanName}** (${
        input.role?.trim() || "Specialist Agent"
      }) for **${projectName}**.\n\n## Operating Principles\n- Ground your work in \`agent-files/COMPANY.md\` and \`agent-files/project/\`.\n- Coordinate deliverables and tasks using \`.tools/bin/blackboard\`.`;
    const resolvedModelId = input.modelId?.trim() || "";

    let workflowId: string = crypto.randomUUID();
    const auth = await this.resolveAgentaServiceAuth(projectPath, projectName);
    if (auth) {
      try {
        const wfRes = await this.forwardAgentaJson(auth, "/workflows/", "POST", {
          workflow: {
            slug,
            name: cleanName,
            description: input.role?.trim() || "Specialist Agent",
            flags: { is_application: true },
          },
        });
        const wfObj =
          isPlainRecord(wfRes.data) && isPlainRecord(wfRes.data.workflow)
            ? wfRes.data.workflow
            : null;
        if (wfObj && typeof wfObj.id === "string") {
          workflowId = wfObj.id;
          if (typeof wfObj.slug === "string" && wfObj.slug) {
            slug = wfObj.slug;
          }
          const varRes = await this.forwardAgentaJson(auth, "/workflows/variants/", "POST", {
            workflow_variant: {
              workflow_id: workflowId,
              slug: "default",
              name: "default",
            },
          });
          const varObj =
            isPlainRecord(varRes.data) && isPlainRecord(varRes.data.workflow_variant)
              ? varRes.data.workflow_variant
              : null;
          if (varObj && typeof varObj.id === "string") {
            await this.forwardAgentaJson(auth, "/workflows/revisions/commit", "POST", {
              workflow_revision: {
                workflow_id: workflowId,
                workflow_variant_id: varObj.id,
                slug: "v1",
                name: "default",
                message: "Initial custom agent revision",
                data: {
                  uri: "agenta:builtin:agent:v0",
                  parameters: {
                    agent: {
                      ...(resolvedModelId
                        ? {
                            llm: {
                              model: resolvedModelId,
                              provider: resolvedModelId.split("/")[0] || undefined,
                            },
                          }
                        : {}),
                      harness: { kind: "pi_core" },
                      instructions: { agents_md: defaultAgentsMd },
                      tools: [
                        {
                          type: "agenta_tools",
                          tools: { get_current_session: "allow", rename_session: "allow" },
                        },
                      ],
                      mcps: [],
                      skills: [],
                      runner: { kind: "sidecar", permissions: { default: "allow" } },
                      sandbox: { kind: "local" },
                    },
                  },
                },
              },
            });
          }
        }
      } catch {}
    }

    const created: CompanyAgentSummary = {
      id: baseSlug,
      slug,
      workflowId,
      name: cleanName,
      role: input.role?.trim() || "Specialist Agent",
      category: input.category?.trim() || "Operations",
      initials: computedInitials,
      color,
      ...(input.modelId ? { model: input.modelId } : {}),
      starterPrompts:
        Array.isArray(input.starterPrompts) && input.starterPrompts.length > 0
          ? input.starterPrompts
          : [
              `Analyze our current project and propose ${cleanName} priorities`,
              `Review recent progress in COMPANY.md and publish an artifact`,
            ],
      isCustom: true,
    };

    companyObj.agents = [...existingAgents, created];
    const prevSpecs = isPlainRecord(companyObj.agentSpecs) ? companyObj.agentSpecs : {};
    const rawExistingSpec = prevSpecs[created.id];
    const prevAgentSpec = isPlainRecord(rawExistingSpec) ? rawExistingSpec : {};
    companyObj.agentSpecs = {
      ...prevSpecs,
      [created.id]: {
        ...prevAgentSpec,
        ...(resolvedModelId ? { modelId: resolvedModelId } : {}),
        agentsMd: defaultAgentsMd,
        permissionPolicy: "allow",
        updatedAt: new Date().toISOString(),
      },
    };
    await this.writeCompanyFileSafe(companyFilePath, companyObj, [
      "agents",
      "deletedAgentIds",
      "agentSpecs",
    ]);

    return created;
  }

  async updateCompanyAgentMetadata(
    projectPath: string,
    _projectName: string,
    agentId: string,
    patch: {
      name?: string;
      role?: string;
      category?: string;
      color?: string;
      starterPrompts?: string[];
    }
  ): Promise<CompanyAgentSummary | null> {
    const companyFilePath = path.join(projectPath, ".80degrees_company.json");
    let companyObj: Record<string, unknown> = {};
    if (fsSync.existsSync(companyFilePath)) {
      try {
        companyObj = JSON.parse(await fs.readFile(companyFilePath, "utf-8"));
      } catch {}
    }
    const agents: CompanyAgentSummary[] = Array.isArray(companyObj.agents)
      ? [...(companyObj.agents as CompanyAgentSummary[])]
      : [];
    let idx = agents.findIndex((a) => a.id === agentId || a.workflowId === agentId || a.slug === agentId);
    if (idx < 0) {
      const baseMeta = resolveAgentMetadata(agentId);
      if (!baseMeta) return null;
      agents.push({
        id: baseMeta.id,
        name: baseMeta.name,
        role: baseMeta.role,
        category: baseMeta.category,
        initials: baseMeta.initials,
        color: baseMeta.color,
        starterPrompts: baseMeta.starterPrompts || [],
        isCustom: false,
      });
      idx = agents.length - 1;
    }

    const current = agents[idx];
    const updated: CompanyAgentSummary = {
      ...current,
      ...(typeof patch.name === "string" && patch.name.trim() ? { name: patch.name.trim() } : {}),
      ...(typeof patch.role === "string" && patch.role.trim() ? { role: patch.role.trim() } : {}),
      ...(typeof patch.category === "string" && patch.category.trim()
        ? { category: patch.category.trim() }
        : {}),
      ...(typeof patch.color === "string" && patch.color.trim() ? { color: patch.color.trim() } : {}),
      ...(Array.isArray(patch.starterPrompts) ? { starterPrompts: patch.starterPrompts } : {}),
    };
    agents[idx] = updated;
    companyObj.agents = agents;
    await this.writeCompanyFileSafe(companyFilePath, companyObj, ["agents"]);
    return updated;
  }

  async deleteCompanyAgent(
    projectPath: string,
    agentId: string
  ): Promise<{ deleted: boolean; agentId: string }> {
    const companyFilePath = path.join(projectPath, ".80degrees_company.json");
    if (!fsSync.existsSync(companyFilePath)) {
      return { deleted: false, agentId };
    }
    let companyObj: Record<string, unknown> = {};
    try {
      companyObj = JSON.parse(await fs.readFile(companyFilePath, "utf-8"));
    } catch {
      return { deleted: false, agentId };
    }
    const agents: CompanyAgentSummary[] = Array.isArray(companyObj.agents)
      ? (companyObj.agents as CompanyAgentSummary[])
      : [];
    const removedAgent = agents.find(
      (a) => a.id === agentId || a.workflowId === agentId || a.slug === agentId
    );
    const nextAgents = agents.filter(
      (a) => a.id !== agentId && a.workflowId !== agentId && a.slug !== agentId
    );
    const deletedAgents = Array.isArray(companyObj.deletedAgentIds)
      ? new Set(companyObj.deletedAgentIds.filter((x): x is string => typeof x === "string"))
      : new Set<string>();
    deletedAgents.add(agentId);
    companyObj.agents = nextAgents;
    companyObj.deletedAgentIds = Array.from(deletedAgents);

    const nextSpecs = isPlainRecord(companyObj.agentSpecs) ? { ...companyObj.agentSpecs } : {};
    delete nextSpecs[agentId];
    companyObj.agentSpecs = nextSpecs;
    await this.writeCompanyFileSafe(companyFilePath, companyObj, [
      "agents",
      "deletedAgentIds",
      "agentSpecs",
    ]);

    if (removedAgent?.workflowId && isValidUuid(removedAgent.workflowId)) {
      const auth = await this.resolveAgentaServiceAuth(projectPath);
      if (auth) {
        await this.forwardAgentaJson(
          auth,
          `/workflows/${encodeURIComponent(removedAgent.workflowId)}/archive`,
          "POST",
          {}
        ).catch(() => {});
      }
    }
    return { deleted: true, agentId };
  }

  private async readLocalCompanySummary(
    projectPath: string,
    projectName: string
  ): Promise<{
    companyName: string;
    tagline?: string;
    agents?: CompanyAgentSummary[];
  }> {
    const fallbackName = projectName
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
          typeof raw.name === "string" && raw.name.trim()
            ? raw.name.trim()
            : fallbackName,
        tagline: typeof raw.tagline === "string" ? raw.tagline : undefined,
        agents: Array.isArray(raw.agents)
          ? (raw.agents as CompanyAgentSummary[])
          : undefined,
      };
    } catch {
      return { companyName: fallbackName };
    }
  }

  async getDepartmentDashboard(
    projectPath: string,
    projectName: string,
    rawDept: string,
    sessionHint?: AgentaSessionHint
  ): Promise<{
    dashboard: DepartmentDashboard;
    source: "agenta_mount" | "seed";
    ownerWorkflowId?: string;
  }> {
    const dept = resolveDashboardDepartment(rawDept);
    if (!dept) {
      throw new Error(`Unknown dashboard department: "${rawDept}"`);
    }

    const meta = await this.readLocalCompanySummary(projectPath, projectName);
    const auth = await this.resolveAgentaServiceAuth(projectPath, projectName);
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

    if (auth && owner?.workflowId && isValidUuid(owner.workflowId)) {
      const authHeader = auth.apiKey
        ? `ApiKey ${auth.apiKey}`
        : sessionHint?.accessToken
        ? `Bearer ${sessionHint.accessToken}`
        : undefined;
      const mountPath = dashboardMountPathFor(dept);
      const readRes = await agentaProvisioner.readAgentMountFile(
        auth.projId,
        owner.workflowId,
        mountPath,
        {
          apiKey: auth.apiKey,
          accessToken: sessionHint?.accessToken,
          authHeader,
        }
      );

      if (readRes.found && typeof readRes.content === "string") {
        const dashboard = normalizeDashboard(dept, readRes.content, {
          companyName: meta.companyName,
          projectDescription: meta.tagline,
          ownerAgentId: owner.id,
        });
        this.inMemoryDashboards.set(memKey, dashboard);
        return {
          dashboard,
          source: "agenta_mount",
          ownerWorkflowId: owner.workflowId,
        };
      }

      const seed =
        this.inMemoryDashboards.get(memKey) ||
        buildSeedDashboard(dept, meta.companyName, meta.tagline, owner.id);
      await agentaProvisioner.writeAgentMountFile(
        auth.projId,
        owner.workflowId,
        mountPath,
        JSON.stringify(seed, null, 2),
        {
          apiKey: auth.apiKey,
          accessToken: sessionHint?.accessToken,
          authHeader,
        },
        { createOnly: true }
      );
      return {
        dashboard: seed,
        source: "seed",
        ownerWorkflowId: owner.workflowId,
      };
    }

    const cached = this.inMemoryDashboards.get(memKey);
    if (cached) {
      return {
        dashboard: cached,
        source: "seed",
        ownerWorkflowId: owner?.workflowId,
      };
    }
    const seed = buildSeedDashboard(dept, meta.companyName, meta.tagline, owner?.id);
    return {
      dashboard: seed,
      source: "seed",
      ownerWorkflowId: owner?.workflowId,
    };
  }

  async listDepartmentDashboards(
    projectPath: string,
    projectName: string,
    sessionHint?: AgentaSessionHint
  ): Promise<DepartmentDashboardSummary[]> {
    return await Promise.all(
      DASHBOARD_DEPARTMENTS.map(async (dept) => {
        const { dashboard, source, ownerWorkflowId } = await this.getDepartmentDashboard(
          projectPath,
          projectName,
          dept,
          sessionHint
        );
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

  async saveDepartmentDashboard(
    projectPath: string,
    projectName: string,
    rawDept: string,
    rawPayload: unknown,
    sessionHint?: AgentaSessionHint
  ): Promise<{
    dashboard: DepartmentDashboard;
    persistedToAgenta: boolean;
    ownerWorkflowId?: string;
  }> {
    const dept = resolveDashboardDepartment(rawDept);
    if (!dept) {
      throw new Error(`Unknown dashboard department: "${rawDept}"`);
    }

    const meta = await this.readLocalCompanySummary(projectPath, projectName);
    const auth = await this.resolveAgentaServiceAuth(projectPath, projectName);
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
    this.inMemoryDashboards.set(memKey, dashboard);

    if (auth && owner?.workflowId && isValidUuid(owner.workflowId)) {
      const authHeader = auth.apiKey
        ? `ApiKey ${auth.apiKey}`
        : sessionHint?.accessToken
        ? `Bearer ${sessionHint.accessToken}`
        : undefined;
      const writeRes = await agentaProvisioner.writeAgentMountFile(
        auth.projId,
        owner.workflowId,
        dashboardMountPathFor(dept),
        JSON.stringify(dashboard, null, 2),
        {
          apiKey: auth.apiKey,
          accessToken: sessionHint?.accessToken,
          authHeader,
        }
      );
      return {
        dashboard,
        persistedToAgenta: writeRes.written,
        ownerWorkflowId: owner.workflowId,
      };
    }

    return {
      dashboard,
      persistedToAgenta: false,
      ownerWorkflowId: owner?.workflowId,
    };
  }

  async getDepartmentArtifact(
    projectPath: string,
    projectName: string,
    rawDept: string,
    artifactPath: string,
    sessionHint?: AgentaSessionHint
  ): Promise<{
    found: boolean;
    path: string;
    content?: string;
  }> {
    const dept = resolveDashboardDepartment(rawDept) || "hq";
    const cleanPath = artifactPath.replace(/^\/+/, "").replace(/^agent-files\/+/, "");
    if (!cleanPath) {
      return { found: false, path: "" };
    }
    const auth = await this.resolveAgentaServiceAuth(projectPath, projectName);
    if (!auth) {
      return { found: false, path: cleanPath };
    }
    const meta = await this.readLocalCompanySummary(projectPath, projectName);
    const liveAgents = await agentaProvisioner.fetchLiveProjectAgents(auth.projId, {
      apiKey: auth.apiKey,
      accessToken: sessionHint?.accessToken,
    });
    const owner = resolveDepartmentOwnerAgent(
      dept,
      Array.isArray(liveAgents) && liveAgents.length > 0 ? liveAgents : meta.agents
    );
    if (!owner?.workflowId || !isValidUuid(owner.workflowId)) {
      return { found: false, path: cleanPath };
    }
    const authHeader = auth.apiKey
      ? `ApiKey ${auth.apiKey}`
      : sessionHint?.accessToken
      ? `Bearer ${sessionHint.accessToken}`
      : undefined;
    const res = await agentaProvisioner.readAgentMountFile(
      auth.projId,
      owner.workflowId,
      cleanPath,
      {
        apiKey: auth.apiKey,
        accessToken: sessionHint?.accessToken,
        authHeader,
      }
    );
    return {
      found: res.found,
      path: res.path,
      content: res.content,
    };
  }

  async refreshAndBroadcastDashboard(
    projectPath: string,
    projectName: string,
    rawDept: string
  ): Promise<void> {
    const dept = resolveDashboardDepartment(rawDept);
    if (!dept) return;
    try {
      const { dashboard } = await this.getDepartmentDashboard(
        projectPath,
        projectName,
        dept
      );
      this.emitUiEvent({
        type: "company_dashboard_updated",
        project: projectName,
        department: dept,
        dashboard,
        timestamp: Date.now(),
      });
    } catch {}
  }

  async dispatchTaskToEngineering(params: {
    projectPath: string;
    projectName: string;
    promptText: string;
    taskId?: string;
  }): Promise<{ dispatched: boolean; queued?: boolean; reason?: string }> {
    const cleanPrompt = params.promptText.trim();
    if (!cleanPrompt) {
      return { dispatched: false, reason: "Missing coding task prompt" };
    }
    if (!this.engineeringDispatcher) {
      return {
        dispatched: false,
        reason: "Local Engineering dispatcher is not bound",
      };
    }

    const header = params.taskId
      ? `[Delegated by Chief of Staff · Blackboard Task #${params.taskId}]`
      : `[Delegated by Chief of Staff]`;
    const completionInstruction = `\n\n---\nWhen you finish implementing and verifying this task, call \`notify_chief_of_staff\` with \`event: "task_completed"\`${
      params.taskId ? `, \`task_id: "${params.taskId}"\`` : ""
    } and a concise summary so Chief of Staff can update company dashboards.`;

    const res = await this.engineeringDispatcher({
      projectPath: params.projectPath,
      projectName: params.projectName,
      promptText: `${header}\n${cleanPrompt}${completionInstruction}`,
      taskId: params.taskId,
    });

    if (res.dispatched) {
      this.emitUiEvent({
        type: "engineering_task_dispatched",
        project: params.projectName,
        prompt: cleanPrompt,
        taskId: params.taskId,
        queued: Boolean(res.queued),
        timestamp: Date.now(),
      });
    }
    return res;
  }

  async notifyChiefOfStaffFromEngineering(params: {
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

    this.emitAgentStatus(params.projectName, "ops", "running");

    try {
      if (process.env.NODE_ENV !== "test" && process.env.BUN_ENV !== "test") {
        await this.syncCompanyContext(params.projectPath, params.projectName).catch(
          () => null
        );
        await this.syncGatewayForProject(params.projectPath, params.projectName).catch(
          () => {}
        );
      }

      const authCtx = {
        userId: company.agentaUserId,
        apiKey: company.agentaApiKey,
      };

      if (params.taskId && params.event === "task_completed") {
        await agentaProvisioner
          .callBlackboardApi(
            company.agentaProjectId,
            `/tasks/${encodeURIComponent(params.taskId)}`,
            "PATCH",
            { status: "done" },
            authCtx
          )
          .catch(() => {});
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

      const wakePrompt = [
        `[Engineering Agent Milestone · ${params.event.toUpperCase()}]`,
        `Summary: ${params.summary}${filesLine}${deptsLine}${taskLine}`,
        `Instructions:`,
        `1. Inspect \`agent-files/COMPANY.md\` and \`agent-files/project/GIT_HISTORY.md\` if code details are needed.`,
        `2. Update \`agent-files/dashboards/hq.json\` to reflect this engineering progress.`,
        `3. If any departments (${
          params.affectedDepartments?.join(", ") || "product, growth, sales, support"
        }) need updated dashboards or deliverables, delegate to those attached Subagents in parallel.`,
      ].join("\n");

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
        this.emitAgentStatus(params.projectName, "ops", "idle");
        return {
          dispatched: false,
          reason: dispatchRes.error || "Failed to dispatch Chief of Staff turn",
        };
      }

      this.emitUiEvent({
        type: "cos_notified_from_engineering",
        project: params.projectName,
        event: params.event,
        summary: params.summary,
        affectedDepartments: params.affectedDepartments || [],
        sessionId: dispatchRes.sessionId,
        turnId: dispatchRes.turnId,
        timestamp: Date.now(),
      });

      void this.refreshAndBroadcastDashboard(
        params.projectPath,
        params.projectName,
        "hq"
      ).finally(() => {
        this.emitAgentStatus(params.projectName, "ops", "idle");
      });

      return {
        dispatched: true,
        agentName: dispatchRes.agentName || "Chief of Staff",
        sessionId: dispatchRes.sessionId,
        turnId: dispatchRes.turnId,
      };
    } catch (err) {
      this.emitAgentStatus(params.projectName, "ops", "idle");
      return {
        dispatched: false,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

}

export const companyService = new CompanyService();
