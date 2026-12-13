import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import {
  runPreAdPreflightCheck,
  stageAdCampaign,
  validateAdSpendChangePreflight,
  type AdCampaignPayload,
} from "./ads-guard";
import { isUpstreamGatewayFailureStatus } from "./agenta-circuit-breaker";
import {
  agentaProvisioner,
  type AgentaSessionHint,
  type AgentTurnDispatchResult,
} from "./agenta-provisioner";
import { executeApprovedCompanyAction } from "./approval-executor";
import { validateCompanyDeliverable } from "./artifact-validator";
import {
  buildApprovalContinuationPromptImpl,
  buildTaskExecutionPromptImpl,
  enrichBlackboardApproval,
  enrichBlackboardArtifact,
  enrichBlackboardTask,
  parseBriefingMetrics,
} from "./company-blackboard-enrichment";
import type {
  CompanyAgentSummary,
  CompanyBlackboardMetrics,
  CompanyInfo,
  CompanyService,
  GithubReleaseBridge,
} from "./company-service";
import {
  BlackboardArtifactSpec,
  BlackboardTaskStatusSpec,
  canonicalizeCompanyRole,
} from "./company-tools-domain";
import {
  evaluatePolicyGate,
  getDailySpendSummary,
  loadProjectPolicyConfig,
} from "./governance-service";
import { validateOutreachCampaignPayload } from "./leads-service";
import { logCompany } from "./logger";
import { buildProjectContextBundle } from "./project-context";
import {
  getCompanyRoster,
  getDefaultSubagentIdsForParent,
  resolveAgentMetadata,
  resolveAssigneeUuid,
  type ResolvedAgentMeta,
} from "./templates";

export interface BlackboardProxyHost {
  inFlightProvisioning: Map<string, Promise<CompanyInfo>>;
  metricsCache: Map<string, { expiresAt: number; metrics: CompanyBlackboardMetrics }>;
  githubReleaseBridge: GithubReleaseBridge | undefined;
  ensureCompanyProvisioned: CompanyService["ensureCompanyProvisioned"];
  initializeCompany: CompanyService["initializeCompany"];
  toCompanyAgentSummaries: (
    liveAgents: ResolvedAgentMeta[],
    existingAgents?: CompanyAgentSummary[]
  ) => CompanyAgentSummary[];
  writeCompanyFileSafe: (
    companyFilePath: string,
    nextData: CompanyInfo,
    authoritativeKeys?: Array<keyof CompanyInfo>
  ) => Promise<void>;
  scheduleContextSync: CompanyService["scheduleContextSync"];
  releaseTaskExecutionCheckout: CompanyService["releaseTaskExecutionCheckout"];
  acquireTaskExecutionCheckout: CompanyService["acquireTaskExecutionCheckout"];
  shouldAutoTrigger: (company?: Partial<CompanyInfo> | null) => boolean;
  fetchBlockedTaskIds: (
    agentaProjectId: string,
    authCtx: { userId?: string; apiKey?: string; accessToken?: string }
  ) => Promise<Set<string>>;
  syncGatewayForProject: (
    projectPath?: string,
    projectName?: string,
    forceWorkflowSync?: boolean
  ) => Promise<void>;
  dispatchNewlyUnblockedTasks: (
    agentaProjectId: string,
    blockedBefore: Set<string>,
    activeAgents: Array<Partial<ResolvedAgentMeta>> | undefined,
    authCtx: { userId?: string; apiKey?: string; accessToken?: string },
    upstreamContext?: {
      completedTask?: Record<string, unknown> | null;
      milestoneStep?: { step_number: number; commit_hash: string; prompt: string } | null;
    },
    projectPath?: string
  ) => Promise<AgentTurnDispatchResult[]>;
  sseDispatchedTasks: Set<string>;
  canDispatchTaskTurn: (
    agentaProjectId: string,
    taskKey: string,
    cooldownMs?: number,
    projectPath?: string
  ) => boolean;
  releaseTaskDispatchCooldown: (
    agentaProjectId: string,
    taskKey: string,
    projectPath?: string
  ) => void;
  dispatchTaskToEngineering: CompanyService["dispatchTaskToEngineering"];
  emitProjectCompanyEvent: CompanyService["emitProjectCompanyEvent"];
  handleReleaseNotesArtifactPublished: CompanyService["handleReleaseNotesArtifactPublished"];
  handleCreativeAssetArtifactPublished: CompanyService["handleCreativeAssetArtifactPublished"];
  bindIntegrationAcrossTeam?: CompanyService["bindIntegrationAcrossTeam"];
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

const lastProvisionRetryAtByProject = new Map<string, number>();
const PROVISION_RETRY_COOLDOWN_MS = 5000;

export async function executeBlackboardProxyRequest(
  host: BlackboardProxyHost,
  projectPath: string,
  subPath: string,
  method = "GET",
  body?: unknown,
  sessionHint?: AgentaSessionHint,
  options?: { actorRole?: string | null }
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
  if ((!company || !company.agentaProjectId) && host.inFlightProvisioning.has(lockKey)) {
    try {
      company = await host.inFlightProvisioning.get(lockKey)!;
    } catch {}
  }

  // When company file exists without agentaProjectId (e.g. Agenta was offline or auth session lacked token),
  // auto-heal via single-flight ensureCompanyProvisioned (throttled across concurrent GET polls).
  if (company && !company.agentaProjectId) {
    const now = Date.now();
    const lastRetry = lastProvisionRetryAtByProject.get(lockKey) || 0;
    const canRetry =
      method !== "GET" ||
      host.inFlightProvisioning.has(lockKey) ||
      now - lastRetry >= PROVISION_RETRY_COOLDOWN_MS;
    if (canRetry) {
      lastProvisionRetryAtByProject.set(lockKey, now);
      const projName = company.projectName || path.basename(projectPath);
      try {
        const ensured = await host.ensureCompanyProvisioned(projectPath, projName, sessionHint);
        if (ensured?.agentaProjectId) {
          company = ensured;
          lastProvisionRetryAtByProject.delete(lockKey);
        } else if (method !== "GET") {
          const initialized = await host.initializeCompany(
            projectPath,
            projName,
            { name: company.name, tagline: company.tagline, founderGoal: company.founderGoal },
            sessionHint
          );
          if (initialized?.agentaProjectId) {
            company = initialized;
            lastProvisionRetryAtByProject.delete(lockKey);
          }
        }
      } catch {}
    }
  }

  if (!company) {
    return { status: 404, data: { detail: "Company not initialized for this project" } };
  }

  if (!company.agentaProjectId) {
    if (method === "GET") {
      return {
        status: 200,
        data: {
          provisioning: true,
          offline: true,
          tasks: [],
          approvals: [],
          artifacts: [],
          agents: Array.isArray(company.agents) ? company.agents : [],
          metrics: {
            totalTasks: 0,
            backlogTasks: 0,
            inProgressTasks: 0,
            reviewTasks: 0,
            doneTasks: 0,
            blockedTasks: 0,
            pendingApprovals: 0,
            totalArtifacts: 0,
          },
          detail: "Waiting for Agenta runtime connection to finish company setup…",
        },
      };
    }
    return { status: 409, data: { detail: "Company is still provisioning in Agenta" } };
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
        latest.agents = host.toCompanyAgentSummaries(liveAgents, latest.agents);
        latest.templateAgents = latest.agents.map((a) => a.id);
        latest.seeded = true;
        await host.writeCompanyFileSafe(companyFilePath, latest, ["agents", "templateAgents", "seeded"]);
        // Trigger background context sync so any newly created custom agent gets COMPANY.md & .tools/bin/blackboard mounted
        host.scheduleContextSync(
          projectPath,
          company.projectName || path.basename(projectPath),
          sessionHint,
          500
        );
      } catch {}
    }
  }

  const fullRoster = getCompanyRoster(activeAgents);

  const checkoutMatch =
    method === "POST" ? subPath.match(/^\/tasks\/([^/?]+)\/(checkout|release)(\?|$)/) : null;
  if (checkoutMatch) {
    const targetTaskId = decodeURIComponent(checkoutMatch[1]!);
    const op = checkoutMatch[2]!;
    const payloadRec = isPlainRecord(body) ? body : {};
    const runId =
      (typeof payloadRec.execution_run_id === "string" && payloadRec.execution_run_id.trim()) ||
      (typeof payloadRec.run_id === "string" && payloadRec.run_id.trim()) ||
      (typeof payloadRec.executionRunId === "string" && payloadRec.executionRunId.trim()) ||
      "";
    if (op === "release") {
      const released = host.releaseTaskExecutionCheckout(
        projectPath,
        company.agentaProjectId,
        targetTaskId,
        runId || undefined
      );
      return { status: 200, data: { released, task_id: targetTaskId } };
    }
    if (!runId) {
      return {
        status: 400,
        data: {
          error: "missing_execution_run_id",
          detail: "POST /tasks/:id/checkout requires 'execution_run_id'.",
        },
      };
    }
    const agentRef =
      (typeof payloadRec.agent_id === "string" && payloadRec.agent_id.trim()) ||
      (typeof payloadRec.agent_role === "string" && payloadRec.agent_role.trim()) ||
      undefined;
    const ttlMs =
      typeof payloadRec.ttl_ms === "number" && Number.isFinite(payloadRec.ttl_ms)
        ? payloadRec.ttl_ms
        : undefined;
    const lock = host.acquireTaskExecutionCheckout(
      projectPath,
      company.agentaProjectId,
      targetTaskId,
      runId,
      agentRef,
      ttlMs
    );
    if (!lock.acquired) {
      return {
        status: 409,
        data: {
          error: "task_already_checked_out",
          detail: `Task '${targetTaskId}' is already checked out by execution run '${lock.holder.executionRunId}'.`,
          holder: lock.holder,
        },
      };
    }
    return {
      status: 200,
      data: {
        checked_out: true,
        checkout: lock.holder,
      },
    };
  }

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
    if (typeof b.status === "string" && b.status.trim()) {
      b.status = BlackboardTaskStatusSpec.normalize(b.status);
    }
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
    if (method === "PATCH") {
      const patchTaskMatch = subPath.match(/^\/tasks\/([^/?]+)(\?|$)/);
      if (patchTaskMatch) {
        const patchTaskId = decodeURIComponent(patchTaskMatch[1]!);
        const runId =
          (typeof b.execution_run_id === "string" && b.execution_run_id.trim()) ||
          (typeof b.run_id === "string" && b.run_id.trim()) ||
          "";
        if (b.status === "in_progress" && runId) {
          const lock = host.acquireTaskExecutionCheckout(
            projectPath,
            company.agentaProjectId,
            patchTaskId,
            runId,
            typeof b.assignee_agent_id === "string" ? b.assignee_agent_id : undefined
          );
          if (!lock.acquired) {
            return {
              status: 409,
              data: {
                error: "task_already_checked_out",
                detail: `Task '${patchTaskId}' is already checked out by execution run '${lock.holder.executionRunId}'.`,
                holder: lock.holder,
              },
            };
          }
        } else if (
          b.status === "done" ||
          b.status === "review" ||
          b.status === "backlog" ||
          b.status === "blocked"
        ) {
          host.releaseTaskExecutionCheckout(projectPath, company.agentaProjectId, patchTaskId);
        }
        delete b.execution_run_id;
        delete b.run_id;
      }
    }
  }

  // Code-enforced Pre-Ad Landing Page, Pixel & Spend Cap Gate on POST /approvals for paid ad launches
  const isApprovalCreate = method === "POST" && /^\/approvals(\?|$)/.test(subPath);
  let stagedAdPayload: AdCampaignPayload | null = null;
  if (isApprovalCreate && isPlainRecord(outboundBody)) {
    const rawAction = String(outboundBody.action_type || "").toLowerCase();
    const approvalPayloadRecord = isPlainRecord(outboundBody.payload)
      ? outboundBody.payload
      : {};
    if (rawAction === "launch_ad_campaign") {
      const adPayload = approvalPayloadRecord as unknown as Partial<AdCampaignPayload>;
      const bundle = await buildProjectContextBundle(
        projectPath,
        company.projectName || path.basename(projectPath)
      );
      const preflight = await runPreAdPreflightCheck({
        productTruth: bundle.productTruth,
        campaign: adPayload,
      });
      if (!preflight.passed) {
        return {
          status: 422,
          data: {
            error: "pre_ad_preflight_blocked",
            detail: preflight.blockers.join(" | "),
            preflight,
          },
        };
      }
      stagedAdPayload = adPayload as AdCampaignPayload;
    } else if (rawAction === "ad_spend_change") {
      const spendCheck = await validateAdSpendChangePreflight(
        projectPath,
        approvalPayloadRecord
      );
      if (!spendCheck.passed) {
        return {
          status: 422,
          data: {
            error: "ad_spend_change_blocked",
            detail: spendCheck.blockers.join(" | "),
            blockers: spendCheck.blockers,
          },
        };
      }
    }
    if (rawAction === "send_campaign" || rawAction === "send_proposal") {
      const outreachQa = await validateOutreachCampaignPayload(
        projectPath,
        approvalPayloadRecord
      );
      if (!outreachQa.valid) {
        return {
          status: 422,
          data: {
            error: "outreach_qa_failed",
            detail: outreachQa.fixSummary,
            word_count: outreachQa.wordCount,
            recipient_count: outreachQa.recipientCount,
            violations: outreachQa.violations,
          },
        };
      }
    }
    const approvalValidation = await validateCompanyDeliverable({
      projectPath,
      kind: rawAction,
      title:
        typeof approvalPayloadRecord.title === "string"
          ? approvalPayloadRecord.title
          : undefined,
      payload: approvalPayloadRecord,
    });
    if (!approvalValidation.valid) {
      return {
        status: 422,
        data: {
          error: "deliverable_validation_failed",
          detail: approvalValidation.fixSummary,
          violations: approvalValidation.violations,
        },
      };
    }
    const [policy, dailySpend] = await Promise.all([
      loadProjectPolicyConfig(projectPath),
      getDailySpendSummary(projectPath),
    ]);
    const estimatedCostUsd =
      typeof approvalPayloadRecord.next_daily_budget_usd === "number"
        ? approvalPayloadRecord.next_daily_budget_usd
        : typeof approvalPayloadRecord.daily_budget_usd === "number"
        ? approvalPayloadRecord.daily_budget_usd
        : typeof approvalPayloadRecord.estimated_cost_usd === "number"
        ? approvalPayloadRecord.estimated_cost_usd
        : undefined;
    const reallocationPct =
      typeof approvalPayloadRecord.reallocation_pct === "number"
        ? approvalPayloadRecord.reallocation_pct
        : undefined;
    const policyGate = evaluatePolicyGate({
      action: rawAction || "approval_request",
      policy,
      dailySpend,
      estimatedCostUsd,
      reallocationPct,
    });
    outboundBody = {
      ...outboundBody,
      payload: {
        ...approvalPayloadRecord,
        policy_gate: policyGate,
      },
    };
  }

  const isTaskCreate = method === "POST" && /^\/tasks(\?|$)/.test(subPath);
  const isArtifactCreate = method === "POST" && /^\/artifacts(\?|$)/.test(subPath);
  if (isArtifactCreate && isPlainRecord(outboundBody)) {
    const normalizedArt = BlackboardArtifactSpec.normalize({
      type: outboundBody.type,
      title: outboundBody.title,
      data: outboundBody.data,
      agentId: outboundBody.agent_id,
      taskId: outboundBody.task_id,
    });
    const artifactValidation = await validateCompanyDeliverable({
      projectPath,
      kind: normalizedArt.type,
      title: normalizedArt.title,
      payload: normalizedArt.data,
    });
    if (!artifactValidation.valid) {
      return {
        status: 422,
        data: {
          error: "deliverable_validation_failed",
          detail: artifactValidation.fixSummary,
          violations: artifactValidation.violations,
        },
      };
    }
    outboundBody = normalizedArt;
  }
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
  if (isTaskPatch && patchStatus === "done" && host.shouldAutoTrigger(company)) {
    blockedBeforePatch = await host.fetchBlockedTaskIds(company.agentaProjectId, authCtx);
  }

  const res = await agentaProvisioner.callBlackboardApi(
    company.agentaProjectId,
    subPath,
    method,
    outboundBody,
    authCtx
  );
  if (method !== "GET") {
    host.metricsCache.delete(company.agentaProjectId);
  }

  if (res.status >= 200 && res.status < 300 && res.data && typeof res.data === "object") {
    const payload = { ...(res.data as Record<string, unknown>) };
    if (Array.isArray(payload.tasks)) {
      payload.tasks = payload.tasks.map((t) => enrichBlackboardTask(t, activeAgents));
      payload.agents = fullRoster;
    }
    if (payload.task && typeof payload.task === "object") {
      const enrichedTask = enrichBlackboardTask(payload.task, activeAgents);
      payload.task = enrichedTask;

      if ((isTaskPatch || isTaskCreate) && host.shouldAutoTrigger(company)) {
        const effectiveStatus = isTaskPatch
          ? patchStatus
          : typeof enrichedTask.status === "string"
          ? enrichedTask.status
          : undefined;
        if (isTaskPatch && effectiveStatus === "done" && blockedBeforePatch.size > 0) {
          await host.syncGatewayForProject(
            company.projectPath || projectPath,
            company.projectName || path.basename(projectPath)
          );
          const unblockedDispatches = await host.dispatchNewlyUnblockedTasks(
            company.agentaProjectId,
            blockedBeforePatch,
            activeAgents,
            authCtx,
            { completedTask: enrichedTask },
            projectPath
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
            !host.sseDispatchedTasks.has(`${company.agentaProjectId}:${taskId}`) &&
            host.canDispatchTaskTurn(company.agentaProjectId, taskId, 15000, projectPath)
          ) {
            const taskTitle = String(enrichedTask.title || "Implement task");
            const taskDesc =
              typeof enrichedTask.description === "string"
                ? enrichedTask.description
                : "";
            const engRes = await host.dispatchTaskToEngineering({
              projectPath: company.projectPath || projectPath,
              projectName: company.projectName || path.basename(projectPath),
              promptText: taskDesc ? `${taskTitle}\n\n${taskDesc}` : taskTitle,
              taskId,
              agentaProjectId: company.agentaProjectId,
            });
            if (!engRes.dispatched && !engRes.queued) {
              host.releaseTaskDispatchCooldown(company.agentaProjectId, taskId, projectPath);
            }
            payload.engineering_dispatch = engRes;
          } else if (
            taskId &&
            targetAgent &&
            !enrichedTask.assignee_is_engineering &&
            enrichedTask.assignee_role !== "engineering" &&
            !enrichedTask.assignee_removed
          ) {
            // Prevent 2x-4x duplicate subagent stampedes: when an orchestrator parent ("ops" or "growth")
            // creates a Kanban ticket for one of its OWN attached `type: "reference"` subagents, it invokes
            // that subagent tool synchronously in the same turn. Firing a detached `auto_<role>_*` turn on
            // `POST /tasks` as well spawns two competing runs of the same specialist fighting over workspace files.
            const callerCanonical = options?.actorRole
              ? canonicalizeCompanyRole(options.actorRole) || options.actorRole.trim().toLowerCase()
              : "";
            const assigneeCanonical =
              typeof enrichedTask.assignee_role === "string"
                ? canonicalizeCompanyRole(enrichedTask.assignee_role) ||
                  enrichedTask.assignee_role.trim().toLowerCase()
                : "";
            const callerDirectSubagents = callerCanonical
              ? new Set(
                  (getDefaultSubagentIdsForParent(callerCanonical, activeAgents) || []).map((id) =>
                    id.toLowerCase()
                  )
                )
              : new Set<string>();
            const explicitAutoDispatch =
              isPlainRecord(body) &&
              (body.auto_dispatch === true || body.autoDispatch === true);
            const isDirectSubagentTaskCreate =
              isTaskCreate &&
              !explicitAutoDispatch &&
              Boolean(callerCanonical) &&
              Boolean(assigneeCanonical) &&
              callerDirectSubagents.has(assigneeCanonical);

            if (isDirectSubagentTaskCreate) {
              payload.delegation_mode = "direct_subagent_tool";
            } else if (
              host.canDispatchTaskTurn(company.agentaProjectId, taskId, 15000, projectPath)
            ) {
              await host.syncGatewayForProject(
                company.projectPath || projectPath,
                company.projectName || path.basename(projectPath)
              );
              const prompt = buildTaskExecutionPromptImpl(enrichedTask);
              const dispatchRes = await agentaProvisioner.dispatchAgentTurn(
                company.agentaProjectId,
                targetAgent,
                prompt,
                {
                  companyAgents: activeAgents,
                  authContext: authCtx,
                }
              );
              if (!dispatchRes.dispatched && !dispatchRes.queued) {
                host.releaseTaskDispatchCooldown(company.agentaProjectId, taskId, projectPath);
              }
              payload.continuation = dispatchRes;
            }
          }
        }
      }
    }
    if (Array.isArray(payload.approvals)) {
      payload.approvals = payload.approvals.map((a) =>
        enrichBlackboardApproval(a, activeAgents, projectPath)
      );
    }
    if (payload.approval && typeof payload.approval === "object") {
      const enrichedApproval = enrichBlackboardApproval(
        payload.approval,
        activeAgents,
        projectPath
      );
      if (isApprovalCreate && stagedAdPayload) {
        const approvalId =
          typeof enrichedApproval.id === "string" ? enrichedApproval.id : undefined;
        const staged = await stageAdCampaign(projectPath, stagedAdPayload, approvalId).catch(
          () => null
        );
        if (staged) {
          payload.staged_campaign = staged;
        }
      }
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
        const approvalStatusLower = String(enrichedApproval.status || "").toLowerCase();
        const rawAppPayload =
          enrichedApproval.payload && typeof enrichedApproval.payload === "object"
            ? (enrichedApproval.payload as Record<string, unknown>)
            : {};

        if (
          approvalStatusLower === "approved" &&
          (actionTypeLower === "approve_spec" || actionTypeLower === "spec_approval")
        ) {
          await host.emitProjectCompanyEvent(
            projectPath,
            company.projectName || path.basename(projectPath),
            {
              topic: "spec.approved",
              producer: String(rawAppPayload.agent_role || "product"),
              isRootTrigger: true,
              payload: {
                approval_id: enrichedApproval.id || null,
                title: rawAppPayload.title || "Approved Spec",
                markdown_path: rawAppPayload.markdown_path || rawAppPayload.file_path || null,
              },
            }
          ).catch(() => {});
        }

        let shouldDispatchContinuation = approvalStatusLower === "rejected";
        if (approvalStatusLower === "approved" && typeof enrichedApproval.id === "string") {
          const execOutcome = await executeApprovedCompanyAction({
            projectPath,
            projectName: company.projectName || path.basename(projectPath),
            approvalId: enrichedApproval.id,
            actionType: actionTypeLower,
            payload: rawAppPayload,
            auth: {
              projId: company.agentaProjectId,
              apiKey: company.agentaApiKey || process.env.AGENTA_AUTH_KEY || "",
              apiUrl: (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, ""),
            },
            githubReleaseBridge: host.githubReleaseBridge,
          });
          enrichedApproval.execution_receipt = execOutcome.receipt;
          payload.execution_receipt = execOutcome.receipt;
          if (execOutcome.activatedCampaign) {
            payload.activated_campaign = execOutcome.activatedCampaign;
          }
          if (execOutcome.publishedRelease) {
            payload.published_release = execOutcome.publishedRelease;
            if (enrichedApproval.payload && typeof enrichedApproval.payload === "object") {
              (enrichedApproval.payload as Record<string, unknown>).published_release_url =
                execOutcome.publishedRelease.html_url;
            }
          }
          if (
            execOutcome.receipt.status === "execution_failed" &&
            execOutcome.receipt.error &&
            actionTypeLower === "publish_release"
          ) {
            payload.publish_release_error = execOutcome.receipt.error;
          }
          shouldDispatchContinuation = execOutcome.shouldDispatchAgentContinuation;
          if (!shouldDispatchContinuation) {
            const nonDispatchedSummary = {
              dispatched: false,
              mode: execOutcome.receipt.mode,
              status: execOutcome.receipt.status,
              summary: execOutcome.receipt.summary,
              externalUrl: execOutcome.receipt.external_url || null,
              launchPackPath: execOutcome.receipt.launch_pack_path || null,
            };
            enrichedApproval.continuation = nonDispatchedSummary;
            payload.continuation = nonDispatchedSummary;
          }
        }

        const inferredRoleFromAction =
          actionTypeLower === "publish_release"
            ? "changelog"
            : actionTypeLower === "publish_post"
            ? "copywriter"
            : actionTypeLower === "launch_ad_campaign" || actionTypeLower === "ad_spend_change"
            ? "growth"
            : actionTypeLower === "send_campaign" || actionTypeLower === "send_proposal"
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
        if (targetAgent && shouldDispatchContinuation) {
          const sessionId =
            typeof rawAppPayload.session_id === "string" ? rawAppPayload.session_id : undefined;
          const continuationPrompt = buildApprovalContinuationPromptImpl(
            enrichedApproval,
            linkedTask
          );
          await host.syncGatewayForProject(
            company.projectPath || projectPath,
            company.projectName || path.basename(projectPath)
          );
          if (
            host.bindIntegrationAcrossTeam &&
            typeof payload.execution_receipt === "object" &&
            payload.execution_receipt !== null &&
            "integration" in payload.execution_receipt &&
            typeof payload.execution_receipt.integration === "string" &&
            payload.execution_receipt.integration &&
            company.agentaApiKey
          ) {
            const rcpt = payload.execution_receipt as { provider?: string; integration: string };
            const prov = (rcpt.provider || "composio").trim().toLowerCase();
            const intKey = rcpt.integration.trim().toLowerCase();
            if (prov === "composio") {
              try {
                const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");
                const qRes = await fetch(
                  `${apiUrl}/tools/connections/query?project_id=${encodeURIComponent(
                    company.agentaProjectId
                  )}&provider_key=composio&integration_key=${encodeURIComponent(intKey)}`,
                  {
                    method: "POST",
                    headers: {
                      Authorization: `ApiKey ${company.agentaApiKey}`,
                      "Content-Type": "application/json",
                      "Idempotency-Key": `bb-bind-${crypto.randomUUID()}`,
                    },
                    body: "{}",
                    signal: AbortSignal.timeout(4000),
                  }
                );
                if (qRes.ok) {
                  const qData: unknown = await qRes.json().catch(() => null);
                  const conns =
                    isPlainRecord(qData) && Array.isArray(qData.connections)
                      ? qData.connections
                      : [];
                  const validConn = conns.find((c) => {
                    if (!isPlainRecord(c)) return false;
                    const flags = isPlainRecord(c.flags) ? c.flags : null;
                    return (
                      String(c.integration_key || "").toLowerCase() === intKey &&
                      flags?.is_valid !== false &&
                      typeof c.slug === "string" &&
                      c.slug.trim().length > 0
                    );
                  });
                  if (isPlainRecord(validConn) && typeof validConn.slug === "string") {
                    await host.bindIntegrationAcrossTeam(
                      company.projectPath || projectPath,
                      company.projectName || path.basename(projectPath),
                      {
                        provider: "composio",
                        integration: intKey,
                        connectionSlug: validConn.slug,
                      }
                    );
                  }
                }
              } catch {}
            }
          }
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
      payload.artifacts = payload.artifacts.map((art) => enrichBlackboardArtifact(art, activeAgents));
    }
    if (payload.artifact && typeof payload.artifact === "object") {
      const enrichedArt = enrichBlackboardArtifact(payload.artifact, activeAgents);
      payload.artifact = enrichedArt;
      const artData = isPlainRecord(enrichedArt.data) ? enrichedArt.data : {};
      const artifactActorRole =
        options?.actorRole ||
        (typeof artData.agent_role === "string" && artData.agent_role) ||
        (typeof enrichedArt.agent_role === "string" && enrichedArt.agent_role) ||
        null;
      const explicitHopCount =
        typeof artData.hop_count === "number" && Number.isFinite(artData.hop_count)
          ? artData.hop_count
          : typeof artData.hopCount === "number" && Number.isFinite(artData.hopCount)
          ? artData.hopCount
          : undefined;
      const explicitCorrelationId =
        typeof artData.correlation_id === "string" && artData.correlation_id.trim()
          ? artData.correlation_id.trim()
          : typeof artData.correlationId === "string" && artData.correlationId.trim()
          ? artData.correlationId.trim()
          : undefined;
      if (isArtifactCreate && artData.artifact_kind === "release_notes") {
        const releaseState = await host.handleReleaseNotesArtifactPublished(
          projectPath,
          company.projectName || path.basename(projectPath),
          enrichedArt,
          { actorRole: artifactActorRole }
        ).catch(() => null);
        if (releaseState) {
          payload.release_state = releaseState;
        }
      } else if (
        isArtifactCreate &&
        typeof artData.artifact_kind === "string" &&
        (artData.artifact_kind === "demo_video" ||
          artData.artifact_kind === "carousel_deck" ||
          artData.artifact_kind === "social_graphic" ||
          artData.artifact_kind === "ad_creative")
      ) {
        const creativeHandoff = await host.handleCreativeAssetArtifactPublished(
          projectPath,
          company.projectName || path.basename(projectPath),
          enrichedArt,
          { actorRole: artifactActorRole }
        ).catch(() => null);
        if (creativeHandoff) {
          payload.creative_handoff = creativeHandoff;
        }
      } else if (
        isArtifactCreate &&
        artData.emit_event !== false &&
        (artData.artifact_kind === "prd" ||
          artData.artifact_kind === "spec" ||
          enrichedArt.type === "spec")
      ) {
        await host.emitProjectCompanyEvent(
          projectPath,
          company.projectName || path.basename(projectPath),
          {
            topic: "spec.approved",
            producer: String(artData.agent_role || enrichedArt.agent_role || "product"),
            actorRole: artifactActorRole,
            hop_count: explicitHopCount,
            correlation_id: explicitCorrelationId,
            payload: {
              artifact_id: enrichedArt.id || null,
              title: enrichedArt.title || null,
              summary: artData.summary || null,
              markdown_path: artData.markdown_path || artData.file_path || null,
            },
          }
        ).catch(() => {});
      } else if (
        isArtifactCreate &&
        artData.emit_event !== false &&
        artData.artifact_kind === "bug_reproduction"
      ) {
        await host.emitProjectCompanyEvent(
          projectPath,
          company.projectName || path.basename(projectPath),
          {
            topic: "bug.confirmed",
            producer: String(artData.agent_role || enrichedArt.agent_role || "support"),
            actorRole: artifactActorRole,
            hop_count: explicitHopCount,
            correlation_id: explicitCorrelationId,
            payload: {
              artifact_id: enrichedArt.id || null,
              title: enrichedArt.title || null,
              severity: artData.severity || "high",
              route: artData.route || null,
              reproduction_steps: artData.reproduction_steps || artData.steps || [],
              suspected_files: artData.suspected_files || [],
            },
          }
        ).catch(() => {});
      } else if (
        isArtifactCreate &&
        artData.emit_event !== false &&
        (artData.artifact_kind === "social_intel_report" ||
          (Array.isArray(artData.warm_threads) && artData.warm_threads.length > 0) ||
          (Array.isArray(artData.buyer_threads) && artData.buyer_threads.length > 0))
      ) {
        await host.emitProjectCompanyEvent(
          projectPath,
          company.projectName || path.basename(projectPath),
          {
            topic: "warm_threads.detected",
            producer: String(artData.agent_role || enrichedArt.agent_role || "growth"),
            actorRole: artifactActorRole,
            hop_count: explicitHopCount,
            correlation_id: explicitCorrelationId,
            payload: {
              artifact_id: enrichedArt.id || null,
              title: enrichedArt.title || null,
              threads: artData.warm_threads || artData.buyer_threads || [],
            },
          }
        ).catch(() => {});
      }
    }
    if (subPath.startsWith("/briefing")) {
      if (Array.isArray(payload.active_tasks)) {
        payload.active_tasks = payload.active_tasks.map((t) => enrichBlackboardTask(t, activeAgents));
      }
      if (Array.isArray(payload.blocked_tasks)) {
        payload.blocked_tasks = payload.blocked_tasks.map((t) => enrichBlackboardTask(t, activeAgents));
      }
      if (Array.isArray(payload.pending_approvals)) {
        payload.pending_approvals = payload.pending_approvals.map((a) =>
          enrichBlackboardApproval(a, activeAgents, projectPath)
        );
      }
      if (Array.isArray(payload.recent_artifacts)) {
        payload.recent_artifacts = payload.recent_artifacts.map((art) =>
          enrichBlackboardArtifact(art, activeAgents)
        );
      }
      payload.agents = fullRoster;
      payload.daily_spend = await getDailySpendSummary(projectPath).catch(() => null);
      host.metricsCache.set(company.agentaProjectId, {
        expiresAt: Date.now() + 3000,
        metrics: parseBriefingMetrics(payload.metrics),
      });
    }
    return { status: res.status, data: payload };
  }

  if (isUpstreamGatewayFailureStatus(res.status)) {
    return {
      status: 503,
      data: {
        offline: true,
        detail: {
          code: "agenta_offline",
          message: "Agenta runtime is currently offline.",
        },
      },
    };
  }

  return res;
}
