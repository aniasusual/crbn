import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import {
  BASELINE_COMPANY_AGENTS,
  buildAgentPackageFiles,
  getCompanyRoster,
  inferDepartmentFromCategory,
  isValidUuid,
  LOCAL_ENGINEERING_UUID,
  resolveAgentMetadata,
  resolveAssigneeUuid,
  type AgentTemplatePackage,
  type ResolvedAgentMeta,
} from "./templates";
import {
  agentaProvisioner,
  DEFAULT_AGENTA_API_URL,
  DEFAULT_AGENTA_AUTH_KEY,
  type AgentaSessionHint,
  type AgentTurnDispatchResult,
} from "./agenta-provisioner";
export type { AgentaSessionHint, AgentTurnDispatchResult };
import { logCompany } from "./logger";
import {
  buildProjectContextBundle,
  COMPANY_CONTEXT_END_MARKER,
  COMPANY_CONTEXT_START_MARKER,
  inspectProjectHasRealContent,
  isGeneratedSystemMountPath,
  mergeCompanyContextIntoAgentsMd,
  type ProjectContextBundle,
} from "./project-context";
import { renderCustomAgentInstructions, renderPromptTemplate } from "../prompts/loader";
export type { ProjectContextBundle };
import {
  capturePreviewScreenshots,
  resolvePreviewCaptureTarget,
  type PreviewCaptureAdapter,
} from "./preview-capture";
import {
  BlackboardArtifactSpec,
  BlackboardTaskStatusSpec,
  canonicalizeCompanyRole,
} from "./company-tools-domain";
import { validateCompanyDeliverable } from "./artifact-validator";
import {
  agentaUpstreamCircuitBreaker,
  isUpstreamGatewayFailureStatus,
} from "./agenta-circuit-breaker";
import {
  isCompanyTestIsolationEnabled,
  isSyntheticTestId,
} from "./company-runtime-config";
import {
  invalidateDeploymentProbeCache,
  readInitialPromptFromMetaOrChat,
} from "./product-truth";
import {
  type DomInspectAdapter,
  type LiveAppInspectionResult,
  type PlaywrightWalkthroughAdapter,
  getMediaMimeType,
  validateSafePreviewBaseUrl,
  type BrandedCardSpec,
  type CarouselDeckSpec,
  type DemoActionStep,
  type DemoCaptionEntry,
  type FfmpegRunner,
  type HtmlRenderAdapter,
  type RenderedMediaAsset,
  type StoryVideoSpec,
} from "./media-engine";
import { mergeDefaultAgentSkills } from "./company-skills";
import {
  computeCompanyReadiness,
  extractValidConnectedIntegrations,
  type CompanyReadinessReport,
} from "./readiness-service";
import {
  activateAdCampaignByApproval,
  runPreAdPreflightCheck,
  stageAdCampaign,
  type AdCampaignPayload,
  evaluateAdKillSwitch,
  listAdCampaigns,
  type AdVariantMetricsInput,
} from "./ads-guard";
import {
  ensureLocalCompanyVaultSeeded,
} from "./company-vault";
import {
  emitCompanyEvent,
  listCompanyEvents,
  type CompanyEventTopic,
} from "./company-events";
import {
  readCompanyReleaseState,
  validateOutreachCampaignPayload,
  type CompanyReleaseState,
} from "./leads-service";
import {
  estimateLlmCostUsd,
  evaluatePolicyGate,
  getDailySpendSummary,
  loadProjectPolicyConfig,
  recordSpendEntry,
  type CompanyPolicyConfig,
  type DailySpendSummary,
  type SpendCategory,
} from "./governance-service";
import { resolveProjectAgentRole } from "./workspace-identity-auth";
import type { ModelsService } from "../models-service";
import {
  canonicalizeCrbnGatewayModelId,
  composeCrbnGatewayLlmConfig,
  ensureProjectCrbnGatewaySynced,
  invalidateCrbnGatewaySyncCache,
  mergeWorkspaceBridgeSandboxCredentials,
} from "./crbn-gateway-sync";
import { CheckpointManager } from "../checkpoint-manager";
import {
  assertNoSymlinkChain,
  invalidateMaterializedWorkspaceCache,
  isProtectedWorkspaceRelPath,
  materializeLocalWorkspaceContext,
  normalizeWorkspaceRelPath,
} from "./local-workspace-executor";
import { CURRENT_SKILLS_CATALOG_VERSION } from "./skills-catalog/loader";
import {
  dbAcquireTaskCheckout,
  dbClaimDispatchCooldown,
  dbClearAllOpenTaskLocksAndCooldowns,
  dbGetExecutionReceipt,
  dbReleaseDispatchCooldown,
  dbReleaseTaskCheckout,
} from "./company-state-db";
import { executeApprovedCompanyAction } from "./approval-executor";
import { workspaceTunnelManager } from "./workspace-tunnel-client";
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
import { handleCompanyMountsProxyRequest } from "./company-mounts-service";
import {
  enqueuePendingCompanyDelete,
  flushPendingCompanyDeleteQueue,
  purgeAgentaProjectData,
  removeLocalCompanyFiles,
  type DeleteCompanyOptions,
  type PendingCompanyDeleteEntry,
} from "./company-deletion-service";
import {
  inspectCompanyDemoRoute,
  produceCompanyBrandedMediaAssets,
  produceCompanyComposedStoryVideoAsset,
  produceCompanyDemoVideoAsset,
  produceCompanyRouteScreenshotAsset,
  uploadWorkspaceMediaAsset,
} from "./company-media-ops";
import {
  getCompanyReleaseOverview,
  publishCreativeAssetArtifactEffects,
  publishReleaseNotesArtifactEffects,
} from "./company-artifact-publishers";
export type { DeleteCompanyOptions, PendingCompanyDeleteEntry };
import {
  proxyCompanyMcpRequest,
  proxyCompanySkillsRequest,
  proxyCompanyToolsRequest,
  proxyCompanyTriggersRequest,
  resolveCompanyAgentaServiceAuth,
  type AgentaServiceAuth,
} from "./company-agenta-proxies";
import {
  bindCompanyIntegrationAcrossTeam,
  createCustomCompanyAgentRecord,
  deleteCompanyAgentRecord,
  getCompanyAgentSpec,
  updateCompanyAgentMetadataRecord,
  updateCompanyAgentSpec,
  type BindCompanyIntegrationAcrossTeamResult,
} from "./company-agent-spec-service";
import {
  getCompanyDepartmentArtifact,
  getCompanyDepartmentArtifactBytes,
  getCompanyDepartmentDashboard,
  listCompanyDepartmentDashboards,
  saveCompanyDepartmentDashboard,
} from "./company-dashboards-service";

import {
  buildApprovalContinuationPromptImpl,
  buildGitMilestonePromptImpl,
  buildTaskExecutionPromptImpl,
  enrichBlackboardTask,
  parseBriefingMetrics,
} from "./company-blackboard-enrichment";
import { executeBlackboardProxyRequest } from "./company-blackboard-proxy";
import {
  captureAndSyncPreviewScreenshotsImpl,
  dispatchTaskToEngineeringImpl,
  notifyChiefOfStaffFromEngineeringImpl,
  startBlackboardWatchImpl,
} from "./company-blackboard-watch";
export type EngineeringDispatchHandler = (params: {
  projectPath: string;
  projectName: string;
  promptText: string;
  taskId?: string;
}) => Promise<{ dispatched: boolean; queued?: boolean; reason?: string }>;

export type CompanyUiBroadcaster = (payload: Record<string, unknown>) => void;
export type PreviewUrlResolver = (projectPath: string) => string | null;
export type GithubLiveUrlResolver = (projectName: string) => Promise<string | null>;
export interface GithubReleaseBridge {
  getReleaseContext: (projectName: string) => Promise<{
    connected: boolean;
    github_repo: string | null;
    github_url: string | null;
    latest_releases: Array<Record<string, unknown>>;
    recent_merged_prs: Array<Record<string, unknown>>;
  }>;
  createRelease: (
    projectName: string,
    input: {
      tagName: string;
      name?: string;
      body: string;
      targetCommitish?: string;
      draft?: boolean;
      prerelease?: boolean;
    }
  ) => Promise<Record<string, unknown>>;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

export interface CompanyAgentSummary {
  id: string;
  name: string;
  role: string;
  category: string;
  department?: string;
  parentId?: string;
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

export interface CompanyOnboardingProfile {
  northStar?: string;
  audience?: string;
  audienceDetail?: string;
  wedges?: string[];
  voice?: string;
  monetization?: string;
  stage?: string;
  guardrails?: string[];
  priorities?: string[];
  instructions?: string;
}

export interface CompanyInfo {
  id: string;
  name: string;
  tagline: string;
  founderGoal?: string;
  projectName: string;
  onboardingProfile?: CompanyOnboardingProfile;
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
  seededBaselineIds?: string[];
  defaultModel?: string;
  autoTrigger?: boolean;
  autoTriggerAgents?: boolean;
  autoTriggerOnCommit?: boolean;
  blackboardMetrics?: CompanyBlackboardMetrics;
  skillsCatalogVersion?: number;
}

export interface CompanyUnlockStatus {
  exists: boolean;
  hasProjectContent: boolean;
  defaultCompanyName: string;
  detectedLiveUrl: string | null;
  nudgeDismissed: boolean;
}
export interface TaskExecutionCheckoutRecord {
  projectId: string;
  taskId: string;
  executionRunId: string;
  agentId?: string;
  checkedOutAt: number;
  expiresAt: number;
}


export class CompanyService {
  private inFlightProvisioning = new Map<string, Promise<CompanyInfo>>();
  private deletingProjects = new Map<string, number>();
  private pendingDeletesFlushInFlight: Promise<number> | null = null;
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
  private previewUrlResolver?: PreviewUrlResolver;
  private githubLiveUrlResolver?: GithubLiveUrlResolver;
  private blackboardWatchers = new Map<string, AbortController>();
  private sseDispatchedTasks = new Set<string>();
  private activeEventTurnContexts = new Map<
    string,
    { nextHopCount: number; correlationId: string; expiresAt: number }
  >();
  private screenshotTimers = new Map<string, Timer>();
  private localEngineeringBusyResolver?: (projectPath: string) => boolean;
  private githubReleaseBridge?: GithubReleaseBridge;

  constructor() {
    agentaProvisioner.onAgentaAvailable(() => {
      void this.flushPendingCompanyDeletes().catch(() => {});
    });
    workspaceTunnelManager.setGlobalMutationListener(async (notice) => {
      const projName = path.basename(notice.projectPath);
      if (notice.relPath.toLowerCase().endsWith("policies.md")) {
        await this.syncGatewayBudgetPolicy(notice.projectPath).catch(() => {});
      }
      if (notice.dashboardDept) {
        await this.refreshAndBroadcastDashboard(
          notice.projectPath,
          projName,
          notice.dashboardDept
        ).catch(() => {});
      }
      this.emitUiEvent({
        type: "workspace_files_changed",
        project: projName,
        paths: [notice.relPath],
        actor: notice.actorAgentId,
        timestamp: Date.now(),
      });
    });
    workspaceTunnelManager.setGlobalConnectedListener(async ({ projectPath }) => {
      await this.syncGatewayBudgetPolicy(projectPath).catch(() => {});
    });
    workspaceTunnelManager.setGlobalLlmUsageListener(async (usage) => {
      const effectiveCost =
        usage.costUsd > 0
          ? usage.costUsd
          : estimateLlmCostUsd(usage.model, usage.promptTokens, usage.completionTokens);
      if (effectiveCost <= 0) return;
      const canonicalAgent = resolveProjectAgentRole(usage.agentId, usage.projectPath);
      await this.recordCompanySpend(usage.projectPath, usage.projectName, {
        agentId: canonicalAgent,
        category: "llm",
        amountUsd: effectiveCost,
        tokens: usage.totalTokens,
        detail: `crbn-gateway:${usage.model}`,
      }).catch(() => {});
    });
  }

  private toCompanyAgentSummaries(
    agents: ResolvedAgentMeta[],
    previousAgents?: CompanyAgentSummary[]
  ): CompanyAgentSummary[] {
    const prevByWorkflow = new Map<string, CompanyAgentSummary>();
    const prevById = new Map<string, CompanyAgentSummary>();
    for (const prev of previousAgents || []) {
      if (prev.workflowId) prevByWorkflow.set(prev.workflowId.toLowerCase(), prev);
      if (prev.id) prevById.set(prev.id.toLowerCase(), prev);
    }
    return agents.map((ag) => {
      const prev =
        (ag.workflowId ? prevByWorkflow.get(ag.workflowId.toLowerCase()) : undefined) ||
        prevById.get(ag.id.toLowerCase());
      const category =
        ag.category && ag.category !== "Custom"
          ? ag.category
          : prev?.category || ag.category;
      const department = ag.department || prev?.department;
      const parentId = ag.parentId || prev?.parentId;
      return {
        id: ag.id,
        name: ag.name,
        role: ag.role,
        category,
        ...(department ? { department } : {}),
        ...(parentId ? { parentId } : {}),
        initials: ag.initials,
        color: ag.color,
        model: ag.model || undefined,
        starterPrompts: ag.starterPrompts || [],
        workflowId: ag.workflowId,
        slug: ag.slug,
        templateKey: ag.templateKey,
        isCustom: Boolean(ag.isCustom),
      };
    });
  }

  isProjectDeleting(projectPath: string): boolean {
    return this.deletingProjects.has(path.resolve(projectPath));
  }

  async prepareProjectForDeletion(
    projectPath: string,
    projectName: string,
    agentaProjectId?: string
  ): Promise<void> {
    const lockKey = path.resolve(projectPath);
    this.deletingProjects.set(lockKey, (this.deletingProjects.get(lockKey) || 0) + 1);

    const syncTimer = this.syncTimers.get(lockKey);
    if (syncTimer) {
      clearTimeout(syncTimer);
      this.syncTimers.delete(lockKey);
    }

    const milestoneTimer = this.milestoneTriggerTimers.get(lockKey);
    if (milestoneTimer) {
      clearTimeout(milestoneTimer);
      this.milestoneTriggerTimers.delete(lockKey);
    }
    const screenshotTimer = this.screenshotTimers.get(lockKey);
    if (screenshotTimer) {
      clearTimeout(screenshotTimer);
      this.screenshotTimers.delete(lockKey);
    }

    this.stopBlackboardWatch(projectPath);
    workspaceTunnelManager.disconnectProject(projectPath);
    invalidateMaterializedWorkspaceCache(projectPath);


    const inflight = this.inFlightProvisioning.get(lockKey);
    if (inflight) {
      logCompany(
        "Service",
        `prepareProjectForDeletion awaiting in-flight provisioning for "${projectName}"`
      );
      await inflight.catch(() => null);
    }

    this.evictProjectCaches(projectPath, agentaProjectId);
  }

  finishProjectDeletion(projectPath: string): void {
    const lockKey = path.resolve(projectPath);
    const next = (this.deletingProjects.get(lockKey) || 0) - 1;
    if (next <= 0) {
      this.deletingProjects.delete(lockKey);
    } else {
      this.deletingProjects.set(lockKey, next);
    }
  }

  private evictProjectCaches(projectPath: string, agentaProjectId?: string): void {
    const lockKey = path.resolve(projectPath);
    invalidateCrbnGatewaySyncCache(projectPath);
    for (const key of this.inMemoryDashboards.keys()) {
      if (key.startsWith(`${lockKey}::`)) {
        this.inMemoryDashboards.delete(key);
      }
    }
    if (agentaProjectId) {
      this.metricsCache.delete(agentaProjectId);
      const dispatchPrefix = `${agentaProjectId}:`;
      for (const key of this.recentTaskDispatches.keys()) {
        if (key.startsWith(dispatchPrefix)) {
          this.recentTaskDispatches.delete(key);
        }
      }
      agentaProvisioner.evictProjectCaches(agentaProjectId);
    }
  }
  bindModelsService(modelsService: ModelsService): void {
    this.modelsService = modelsService;
  }

  bindEngineeringDispatcher(handler: EngineeringDispatchHandler): void {
    this.engineeringDispatcher = handler;
  }

  bindUiBroadcaster(broadcaster: CompanyUiBroadcaster): void {
    this.uiBroadcaster = broadcaster;
  }
  bindPreviewUrlResolver(resolver: PreviewUrlResolver): void {
    this.previewUrlResolver = resolver;
  }
  bindGithubLiveUrlResolver(resolver: GithubLiveUrlResolver): void {
    this.githubLiveUrlResolver = resolver;
  }
  bindGithubReleaseBridge(bridge: GithubReleaseBridge): void {
    this.githubReleaseBridge = bridge;
  }
  bindLocalEngineeringBusyResolver(resolver: (projectPath: string) => boolean): void {
    this.localEngineeringBusyResolver = resolver;
  }

  async ensureLocalWorkspaceReady(projectPath: string, projectName: string): Promise<void> {
    if (this.deletingProjects.has(path.resolve(projectPath))) return;
    let agentaProjectId: string | undefined;
    let agentaAuthHeader: string | undefined;
    const companyFilePath = path.join(projectPath, ".80degrees_company.json");
    if (fsSync.existsSync(companyFilePath)) {
      try {
        const comp = JSON.parse(await fs.readFile(companyFilePath, "utf-8")) as Partial<CompanyInfo>;
        if (comp.agentaProjectId && isValidUuid(comp.agentaProjectId)) {
          agentaProjectId = comp.agentaProjectId;
        }
        if (comp.agentaApiKey) {
          agentaAuthHeader = `ApiKey ${comp.agentaApiKey}`;
        }
        if (
          agentaProjectId &&
          comp.skillsCatalogVersion !== CURRENT_SKILLS_CATALOG_VERSION &&
          process.env.NODE_ENV !== "test" &&
          process.env.BUN_ENV !== "test"
        ) {
          this.scheduleContextSync(projectPath, projectName, undefined, 300, {
            syncCloudWorkflows: true,
          });
        }
      } catch {}
    }
    const githubLiveUrl = await this.resolveGithubLiveUrlFast(projectName, 1200);
    await materializeLocalWorkspaceContext({
      projectPath,
      projectName,
      agentaProjectId,
      agentaAuthHeader,
      contextOptions: { githubLiveUrl },
    });
  }

  notifyLocalCheckpointCommitted(projectPath: string, projectName: string): void {
    invalidateMaterializedWorkspaceCache(projectPath);
    this.scheduleContextSync(projectPath, projectName, undefined, 400);
  }

  async beginCloudAgentTurn(
    projectPath: string,
    projectName: string,
    agentId: string
  ): Promise<() => void> {
    this.clearActiveEventTurnContext(projectPath, agentId);
    await this.ensureLocalWorkspaceReady(projectPath, projectName).catch(() => {});
    return () => {};
  }

  finishCloudAgentTurn(
    _projectPath: string,
    _projectName: string,
    _agentId: string,
    releaseLease: () => void
  ): void {
    releaseLease();
  }

  stopAllWorkspaceTunnels(): void {
    workspaceTunnelManager.closeAll();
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
      await fs.writeFile(tmpPath, JSON.stringify(merged, null, 2), {
        encoding: "utf-8",
        mode: 0o600,
      });
      await fs.rename(tmpPath, companyFilePath);
      await fs.chmod(companyFilePath, 0o600).catch(() => {});
    } finally {
      if (this.companyFileLocks.get(key) === chained) {
        this.companyFileLocks.delete(key);
      }
      release();
    }
  }

  clearDispatchCooldowns(): void {
    this.recentTaskDispatches.clear();
    this.sseDispatchedTasks.clear();
    this.activeEventTurnContexts.clear();
    dbClearAllOpenTaskLocksAndCooldowns();
    this.metricsCache.clear();
    for (const timer of this.milestoneTriggerTimers.values()) {
      clearTimeout(timer);
    }
    this.milestoneTriggerTimers.clear();
  }

  private static readonly EVENT_TURN_CONTEXT_TTL_MS = 20 * 60 * 1000;

  private eventTurnContextKey(projectPath: string, roleOrAgent?: string | null): string | null {
    const raw = typeof roleOrAgent === "string" ? roleOrAgent.trim() : "";
    if (!raw || raw === "system") return null;
    const canonical = canonicalizeCompanyRole(raw) || raw.toLowerCase();
    return `${path.resolve(projectPath)}:${canonical}`;
  }

  getActiveEventTurnContext(
    projectPath: string,
    roleOrAgent?: string | null
  ): { nextHopCount: number; correlationId: string } | undefined {
    const key = this.eventTurnContextKey(projectPath, roleOrAgent);
    if (!key) return undefined;
    const entry = this.activeEventTurnContexts.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.activeEventTurnContexts.delete(key);
      return undefined;
    }
    return { nextHopCount: entry.nextHopCount, correlationId: entry.correlationId };
  }

  clearActiveEventTurnContext(projectPath: string, roleOrAgent?: string | null): void {
    const key = this.eventTurnContextKey(projectPath, roleOrAgent);
    if (key) {
      this.activeEventTurnContexts.delete(key);
    }
  }

  private shouldAutoTrigger(company?: Partial<CompanyInfo> | null): boolean {
    if (process.env.CRBN_AUTO_TRIGGER_AGENTS === "false" || process.env.CRBN_AUTO_TRIGGER_AGENTS === "0") {
      return false;
    }
    if (company && (company.autoTriggerAgents === false || company.autoTrigger === false)) {
      return false;
    }
    return true;
  }

  private canDispatchTaskTurn(
    agentaProjectId: string,
    taskId: string,
    cooldownMs = 15000,
    projectPath?: string
  ): boolean {
    if (projectPath) {
      try {
        return dbClaimDispatchCooldown(projectPath, agentaProjectId, taskId, cooldownMs);
      } catch {}
    }
    const key = `${agentaProjectId}:${taskId}`;
    const now = Date.now();
    const last = this.recentTaskDispatches.get(key) || 0;
    if (now - last < cooldownMs) {
      return false;
    }
    this.recentTaskDispatches.set(key, now);
    return true;
  }

  private releaseTaskDispatchCooldown(
    agentaProjectId: string,
    taskId: string,
    projectPath?: string
  ): void {
    const key = `${agentaProjectId}:${taskId}`;
    this.recentTaskDispatches.delete(key);
    this.sseDispatchedTasks.delete(key);
    if (projectPath) {
      try {
        dbReleaseDispatchCooldown(projectPath, agentaProjectId, taskId);
      } catch {}
    }
  }

  acquireTaskExecutionCheckout(
    projectPath: string,
    agentaProjectId: string,
    taskId: string,
    executionRunId: string,
    agentId?: string,
    ttlMs = 15 * 60 * 1000
  ): { acquired: boolean; holder: TaskExecutionCheckoutRecord } {
    return dbAcquireTaskCheckout(projectPath, {
      projectId: agentaProjectId,
      taskId,
      executionRunId,
      agentId,
      ttlMs,
    });
  }

  releaseTaskExecutionCheckout(
    projectPath: string,
    agentaProjectId: string,
    taskId: string,
    executionRunId?: string
  ): boolean {
    return dbReleaseTaskCheckout(projectPath, agentaProjectId, taskId, executionRunId);
  }
  /**
   * Schedules a debounced background sync of the project's codebase & git context
   * to Agenta whenever the project has an initialized company workspace.
   */
  private async resolveGithubLiveUrlFast(projectName: string, timeoutMs = 1500): Promise<string | null> {
    if (!this.githubLiveUrlResolver) return null;
    const { promise: timeoutPromise, resolve: resolveTimeout } = Promise.withResolvers<null>();
    const timer = setTimeout(() => resolveTimeout(null), timeoutMs);
    try {
      return await Promise.race([
        this.githubLiveUrlResolver(projectName).catch(() => null),
        timeoutPromise,
      ]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async inspectCompanyUnlockStatus(
    projectPath: string,
    projectName: string,
    projectMeta?: {
      live_url?: string | null;
      deployment?: { live_url?: string | null } | null;
      company_nudge_dismissed?: boolean;
    } | null
  ): Promise<CompanyUnlockStatus> {
    const companyFilePath = path.join(projectPath, ".80degrees_company.json");
    const exists = fsSync.existsSync(companyFilePath);
    const defaultCompanyName =
      projectName
        .split(/[-_]+/)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ")
        .trim() || projectName;

    let nudgeDismissed = Boolean(projectMeta?.company_nudge_dismissed);
    let metaLiveUrl: string | null =
      projectMeta?.deployment?.live_url || projectMeta?.live_url || null;
    if (!projectMeta) {
      try {
        const metaPath = path.join(projectPath, ".80degrees_meta.json");
        if (fsSync.existsSync(metaPath)) {
          const rawMeta = JSON.parse(await fs.readFile(metaPath, "utf-8")) as {
            company_nudge_dismissed?: unknown;
            live_url?: unknown;
            deployment?: { live_url?: unknown } | null;
          };
          nudgeDismissed = Boolean(rawMeta.company_nudge_dismissed);
          if (typeof rawMeta.deployment?.live_url === "string" && rawMeta.deployment.live_url.trim()) {
            metaLiveUrl = rawMeta.deployment.live_url.trim();
          } else if (typeof rawMeta.live_url === "string" && rawMeta.live_url.trim()) {
            metaLiveUrl = rawMeta.live_url.trim();
          }
        }
      } catch {}
    }

    const [hasContent, chatMeta, ghLiveUrl] = await Promise.all([
      exists ? Promise.resolve(true) : inspectProjectHasRealContent(projectPath),
      metaLiveUrl ? Promise.resolve({ manualLiveUrl: metaLiveUrl }) : readInitialPromptFromMetaOrChat(projectPath),
      metaLiveUrl ? Promise.resolve(null) : this.resolveGithubLiveUrlFast(projectName, 1200),
    ]);

    return {
      exists,
      hasProjectContent: hasContent,
      defaultCompanyName,
      detectedLiveUrl: metaLiveUrl || chatMeta.manualLiveUrl || ghLiveUrl || null,
      nudgeDismissed,
    };
  }

  scheduleContextSync(
    projectPath: string,
    projectName: string,
    sessionHint?: AgentaSessionHint,
    delayMs = 2000,
    options?: { syncCloudWorkflows?: boolean }
  ): void {
    const resolvedKey = path.resolve(projectPath);
    if (this.deletingProjects.has(resolvedKey)) return;
    const companyFilePath = path.join(projectPath, ".80degrees_company.json");
    if (!fsSync.existsSync(companyFilePath)) return;

    const key = path.resolve(projectPath);
    clearTimeout(this.syncTimers.get(key));
    const localOnly = options?.syncCloudWorkflows !== true;
    const timer = setTimeout(() => {
      this.syncTimers.delete(key);
      this.syncCompanyContext(projectPath, projectName, sessionHint, { localOnly }).catch((err) => {
        console.warn(`[CompanyService] Background context sync error for "${projectName}":`, err);
      });
    }, delayMs);

    this.syncTimers.set(key, timer);
  }

  /**
   * Rebuilds deterministic PRODUCT_TRUTH.json and COMPANY.md context and syncs Agenta agent instructions.
   */
  async syncCompanyContext(
    projectPath: string,
    projectName: string,
    sessionHint?: AgentaSessionHint,
    options?: { localOnly?: boolean }
  ): Promise<ProjectContextBundle | null> {
    if (this.deletingProjects.has(path.resolve(projectPath))) return null;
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

    let blackboardLiveUrl: string | null = null;
    if (
      company.agentaProjectId &&
      isValidUuid(company.agentaProjectId) &&
      !isSyntheticTestId(company.agentaProjectId) &&
      !isCompanyTestIsolationEnabled()
    ) {
      try {
        const bbRes = await agentaProvisioner.callBlackboardApi(
          company.agentaProjectId,
          "/artifacts?type=live_url",
          "GET",
          undefined,
          { userId: company.agentaUserId, apiKey: company.agentaApiKey }
        );
        if (bbRes.status === 200 && isPlainRecord(bbRes.data) && Array.isArray(bbRes.data.artifacts)) {
          for (const art of bbRes.data.artifacts) {
            if (!isPlainRecord(art)) continue;
            const artData = isPlainRecord(art.data) ? art.data : {};
            const candidate =
              (typeof artData.url === "string" && artData.url) ||
              (typeof artData.live_url === "string" && artData.live_url) ||
              "";
            if (candidate.trim()) {
              blackboardLiveUrl = candidate.trim();
              break;
            }
          }
        }
      } catch {}
    }

    const githubLiveUrl = await this.resolveGithubLiveUrlFast(projectName, 1500);

    const bundle = await buildProjectContextBundle(
      projectPath,
      projectName,
      formattedName,
      company.tagline,
      company.agents,
      { blackboardLiveUrl, githubLiveUrl, founderGoal: company.founderGoal }
    );

    await materializeLocalWorkspaceContext({
      projectPath,
      projectName,
      agentaProjectId: company.agentaProjectId,
      agentaAuthHeader: company.agentaApiKey ? `ApiKey ${company.agentaApiKey}` : undefined,
      contextOptions: { blackboardLiveUrl, githubLiveUrl },
      force: true,
    }).catch(() => {});
    await agentaProvisioner
      .seedDepartmentDashboardsInWorkspace(
        projectPath,
        company.agents || BASELINE_COMPANY_AGENTS,
        formattedName,
        bundle.description
      )
      .catch(() => 0);
    const localOnly = options?.localOnly !== false;
    if (localOnly) {
      return bundle;
    }
    const effectiveHint: AgentaSessionHint = {
      ...sessionHint,
      userId: company.agentaUserId,
      orgId: company.agentaWorkspaceId,
      projectId: company.agentaProjectId,
      apiKey: company.agentaApiKey,
    };

    const existingSeededIds = Array.isArray(company.seededBaselineIds)
      ? company.seededBaselineIds
      : company.seeded && Array.isArray(company.templateAgents)
      ? company.templateAgents
      : [];
    const provisionResult = await agentaProvisioner.provisionCompanyAgents(
      formattedName,
      projectName,
      BASELINE_COMPANY_AGENTS,
      bundle.description,
      effectiveHint,
      bundle,
      {
        alreadySeeded: Boolean(company.seeded),
        previouslySeededIds: existingSeededIds,
        projectPath,
      }
    );
    if (provisionResult.success) {
      try {
        const latest = JSON.parse(await fs.readFile(companyFilePath, "utf-8")) as CompanyInfo;
        latest.agentaUserId = provisionResult.agentaUserId || latest.agentaUserId;
        latest.agentaApiKey = provisionResult.agentaApiKey || latest.agentaApiKey;
        latest.seeded = true;
        latest.seededBaselineIds = Array.from(
          new Set([
            ...(Array.isArray(latest.seededBaselineIds) ? latest.seededBaselineIds : existingSeededIds),
            ...BASELINE_COMPANY_AGENTS.map((a) => a.id),
          ])
        );
        if (Array.isArray(provisionResult.agents)) {
          latest.agents = this.toCompanyAgentSummaries(provisionResult.agents, latest.agents);
          latest.templateAgents = latest.agents.map((a) => a.id);
        }
        latest.skillsCatalogVersion = CURRENT_SKILLS_CATALOG_VERSION;
        await this.writeCompanyFileSafe(companyFilePath, latest, [
          "agents",
          "templateAgents",
          "seededBaselineIds",
          "skillsCatalogVersion",
        ]);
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
    if (this.deletingProjects.has(path.resolve(projectPath))) return result;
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
            },
            projectPath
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
          isCompanyTestIsolationEnabled();
        if (isImmediate) {
          await emitCompanyEvent(projectPath, {
            topic: "release.shipped",
            producer: "engineering",
            payload: {
              step_id: step.step_id,
              step_number: step.step_number,
              commit_hash: step.commit_hash,
              prompt: step.prompt,
            },
          }).catch(() => {});
          result.milestoneDispatches = await this.triggerGitMilestoneSpecialists(
            company,
            step,
            matchedTaskObj,
            result.unblockedDispatches
          );
        } else {
          const key = path.resolve(projectPath);
          clearTimeout(this.milestoneTriggerTimers.get(key));
          const debounceMs = Math.max(
            1000,
            Number(process.env.CRBN_MILESTONE_DEBOUNCE_MS) || 15 * 60 * 1000
          );
          const timer = setTimeout(() => {
            this.milestoneTriggerTimers.delete(key);
            void emitCompanyEvent(projectPath, {
              topic: "release.shipped",
              producer: "engineering",
              payload: {
                step_id: step.step_id,
                step_number: step.step_number,
                commit_hash: step.commit_hash,
                prompt: step.prompt,
              },
            }).catch(() => {});
            this.triggerGitMilestoneSpecialists(
              company,
              step,
              matchedTaskObj,
              result.unblockedDispatches
            ).catch((err) => {
              console.warn("[CompanyService] Milestone specialist trigger error:", err);
            });
          }, debounceMs);
          this.milestoneTriggerTimers.set(key, timer);
        }
      }
      this.scheduleScreenshotCapture(projectPath, projectName);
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
    return buildTaskExecutionPromptImpl(task, options);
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
    completedTask?: Record<string, unknown> | null,
    suggestedGitRange?: string | null
  ): string {
    return buildGitMilestonePromptImpl(role, step, completedTask, suggestedGitRange);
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
    },
    projectPath?: string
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
        const isEngineeringAssignee =
          Boolean(enriched.assignee_is_engineering) ||
          enriched.assignee_role === "engineering";

        if (isEngineeringAssignee) {
          if (!projectPath) continue;
          const dedupeKey = `${agentaProjectId}:${taskId}`;
          if (this.sseDispatchedTasks.has(dedupeKey)) continue;
          if (!this.canDispatchTaskTurn(agentaProjectId, taskId, 15000, projectPath)) continue;
          const taskTitle = String(enriched.title || "Implement task");
          const taskDesc =
            typeof enriched.description === "string" ? enriched.description : "";
          const engPrompt = taskDesc ? `${taskTitle}\n\n${taskDesc}` : taskTitle;
          dispatchPromises.push(
            this.dispatchTaskToEngineering({
              projectPath,
              projectName: path.basename(projectPath),
              promptText: engPrompt,
              taskId,
              agentaProjectId,
            }).then((engRes) => {
              if (!engRes.dispatched && !engRes.queued) {
                this.releaseTaskDispatchCooldown(agentaProjectId, taskId, projectPath);
              }
              return {
                dispatched: Boolean(engRes.dispatched || engRes.queued),
                ...(engRes.queued ? { queued: true } : {}),
                agentId: "engineering",
                agentName: "Engineering",
                agentInitials: "EN",
                ...(engRes.reason ? { error: engRes.reason } : {}),
              };
            })
          );
          continue;
        }

        const targetAgent =
          (typeof enriched.assignee_workflow_id === "string" && enriched.assignee_workflow_id) ||
          (typeof enriched.assignee_role === "string" && enriched.assignee_role);

        if (!targetAgent || enriched.assignee_removed) {
          continue;
        }

        if (!this.canDispatchTaskTurn(agentaProjectId, taskId, 15000, projectPath)) continue;

        const prompt = this.buildTaskExecutionPrompt(enriched, upstreamContext);
        dispatchPromises.push(
          agentaProvisioner
            .dispatchAgentTurn(agentaProjectId, targetAgent, prompt, {
              companyAgents: activeAgents,
              authContext: authCtx,
            })
            .then((dispatchRes) => {
              if (!dispatchRes.dispatched && !dispatchRes.queued) {
                this.releaseTaskDispatchCooldown(agentaProjectId, taskId, projectPath);
              }
              return dispatchRes;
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

    // Trigger QA + Release Manager first; Copywriter wakes automatically on `release_notes.published`
    // after Release Manager distills verified user-facing release notes.
    const rolesToTrigger: Array<"qa" | "changelog"> = ["qa", "changelog"];
    let suggestedRange: string | null = null;
    if (company.projectPath) {
      const relState = await readCompanyReleaseState(company.projectPath).catch(() => null);
      if (relState?.last_released_commit && relState.last_released_commit !== step.commit_hash.slice(0, 8)) {
        suggestedRange = `${relState.last_released_commit}..${step.commit_hash.slice(0, 8)}`;
      }
    }

    const dispatchPromises: Array<Promise<AgentTurnDispatchResult>> = [];
    for (const role of rolesToTrigger) {
      // Only trigger if this specialist currently exists in the live roster (not deleted by user)
      const presentInRoster = roster.find(
        (r) => r.id === role && !r.isEngineering && r.workflowId
      );
      if (!presentInRoster) continue;

      const prompt = this.buildGitMilestonePrompt(role, step, completedTask, suggestedRange);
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
    task: unknown,
    agents?: Array<Partial<ResolvedAgentMeta>>
  ): Record<string, unknown> {
    return enrichBlackboardTask(task, agents);
  }

  buildApprovalContinuationPrompt(
    approval: Record<string, unknown>,
    linkedTask?: Record<string, unknown> | null
  ): string {
    return buildApprovalContinuationPromptImpl(approval, linkedTask);
  }

  async proxyBlackboardRequest(
    projectPath: string,
    subPath: string,
    method = "GET",
    body?: unknown,
    sessionHint?: AgentaSessionHint,
    options?: { actorRole?: string | null }
  ): Promise<{ status: number; data: unknown }> {
    return executeBlackboardProxyRequest(
      {
        inFlightProvisioning: this.inFlightProvisioning,
        metricsCache: this.metricsCache,
        githubReleaseBridge: this.githubReleaseBridge,
        sseDispatchedTasks: this.sseDispatchedTasks,
        ensureCompanyProvisioned: this.ensureCompanyProvisioned.bind(this),
        initializeCompany: this.initializeCompany.bind(this),
        toCompanyAgentSummaries: this.toCompanyAgentSummaries.bind(this),
        writeCompanyFileSafe: this.writeCompanyFileSafe.bind(this),
        scheduleContextSync: this.scheduleContextSync.bind(this),
        releaseTaskExecutionCheckout: this.releaseTaskExecutionCheckout.bind(this),
        acquireTaskExecutionCheckout: this.acquireTaskExecutionCheckout.bind(this),
        shouldAutoTrigger: this.shouldAutoTrigger.bind(this),
        fetchBlockedTaskIds: this.fetchBlockedTaskIds.bind(this),
        syncGatewayForProject: this.syncGatewayForProject.bind(this),
        dispatchNewlyUnblockedTasks: this.dispatchNewlyUnblockedTasks.bind(this),
        canDispatchTaskTurn: this.canDispatchTaskTurn.bind(this),
        releaseTaskDispatchCooldown: this.releaseTaskDispatchCooldown.bind(this),
        dispatchTaskToEngineering: this.dispatchTaskToEngineering.bind(this),
        emitProjectCompanyEvent: this.emitProjectCompanyEvent.bind(this),
        handleReleaseNotesArtifactPublished: this.handleReleaseNotesArtifactPublished.bind(this),
        handleCreativeAssetArtifactPublished: this.handleCreativeAssetArtifactPublished.bind(this),
        bindIntegrationAcrossTeam: this.bindIntegrationAcrossTeam.bind(this),
      },
      projectPath,
      subPath,
      method,
      body,
      sessionHint,
      options
    );
  }

  private parseBriefingMetrics(rawMetrics?: unknown): CompanyBlackboardMetrics {
    return parseBriefingMetrics(rawMetrics);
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
    data: {
      name?: string;
      tagline?: string;
      founderGoal?: string;
      liveUrl?: string;
      autoTrigger?: boolean;
      autoTriggerAgents?: boolean;
      autoTriggerOnCommit?: boolean;
      onboardingProfile?: CompanyOnboardingProfile;
    } = {},
    sessionHint?: AgentaSessionHint
  ): Promise<CompanyInfo> {
    const lockKey = path.resolve(projectPath);
    if (this.deletingProjects.has(lockKey)) {
      throw new Error(`Project "${projectName}" is currently being deleted`);
    }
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
    data: {
      name?: string;
      tagline?: string;
      founderGoal?: string;
      liveUrl?: string;
      autoTrigger?: boolean;
      autoTriggerAgents?: boolean;
      autoTriggerOnCommit?: boolean;
      onboardingProfile?: CompanyOnboardingProfile;
    } = {},
    sessionHint?: AgentaSessionHint
  ): Promise<CompanyInfo> {
    logCompany("Service", `initializeCompany started for "${projectName}"`, { projectPath, data });
    const companyFilePath = path.join(projectPath, ".80degrees_company.json");
    const companyDir = path.join(projectPath, "company");
    const customDir = path.join(companyDir, "custom");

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

    const incomingProfile =
      data.onboardingProfile && typeof data.onboardingProfile === "object"
        ? {
            ...(typeof data.onboardingProfile.northStar === "string" &&
            data.onboardingProfile.northStar.trim()
              ? { northStar: data.onboardingProfile.northStar.trim() }
              : {}),
            ...(typeof data.onboardingProfile.audience === "string" &&
            data.onboardingProfile.audience.trim()
              ? { audience: data.onboardingProfile.audience.trim() }
              : {}),
            ...(typeof data.onboardingProfile.audienceDetail === "string" &&
            data.onboardingProfile.audienceDetail.trim()
              ? { audienceDetail: data.onboardingProfile.audienceDetail.trim() }
              : {}),
            ...(Array.isArray(data.onboardingProfile.wedges) &&
            data.onboardingProfile.wedges.length > 0
              ? {
                  wedges: data.onboardingProfile.wedges
                    .filter((w): w is string => typeof w === "string" && w.trim().length > 0)
                    .map((w) => w.trim()),
                }
              : {}),
            ...(typeof data.onboardingProfile.voice === "string" &&
            data.onboardingProfile.voice.trim()
              ? { voice: data.onboardingProfile.voice.trim() }
              : {}),
            ...(typeof data.onboardingProfile.monetization === "string" &&
            data.onboardingProfile.monetization.trim()
              ? { monetization: data.onboardingProfile.monetization.trim() }
              : {}),
            ...(typeof data.onboardingProfile.stage === "string" &&
            data.onboardingProfile.stage.trim()
              ? { stage: data.onboardingProfile.stage.trim() }
              : {}),
            ...(Array.isArray(data.onboardingProfile.guardrails) &&
            data.onboardingProfile.guardrails.length > 0
              ? {
                  guardrails: data.onboardingProfile.guardrails
                    .filter((g): g is string => typeof g === "string" && g.trim().length > 0)
                    .map((g) => g.trim()),
                }
              : {}),
            ...(Array.isArray(data.onboardingProfile.priorities) &&
            data.onboardingProfile.priorities.length > 0
              ? {
                  priorities: data.onboardingProfile.priorities
                    .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
                    .map((p) => p.trim()),
                }
              : {}),
            ...(typeof data.onboardingProfile.instructions === "string" &&
            data.onboardingProfile.instructions.trim()
              ? { instructions: data.onboardingProfile.instructions.trim() }
              : {}),
          }
        : undefined;
    const effectiveProfile: CompanyOnboardingProfile | undefined =
      incomingProfile && Object.keys(incomingProfile).length > 0
        ? incomingProfile
        : existing.onboardingProfile;

    const cleanFounderGoal =
      (typeof data.founderGoal === "string" && data.founderGoal.trim()) ||
      effectiveProfile?.instructions ||
      (effectiveProfile?.priorities && effectiveProfile.priorities.length > 0
        ? effectiveProfile.priorities.join("; ")
        : "") ||
      (typeof existing.founderGoal === "string" && existing.founderGoal.trim()) ||
      undefined;
    const githubLiveUrl = await this.resolveGithubLiveUrlFast(projectName, 1500);

    const contextBundle = await buildProjectContextBundle(
      projectPath,
      projectName,
      data.name || existing.name || formattedName,
      data.tagline || existing.tagline,
      existing.agents,
      {
        githubLiveUrl,
        founderGoal: cleanFounderGoal,
        onboardingProfile: effectiveProfile,
      }
    );
    const resolvedCompanyName = contextBundle.companyName || formattedName;
    const projectDesc = contextBundle.description;

    const companyId = existing.id || `comp_${projectName.toLowerCase().replace(/[^a-z0-9_-]/g, "_")}`;
    const tagline = contextBundle.tagline;

    // 1. Write enriched company/COMPANY.md
    const companyMdPath = path.join(companyDir, "COMPANY.md");
    await fs.writeFile(companyMdPath, contextBundle.companyMd, "utf-8");

    // 2. Build baseline agent roster metadata (Agenta workflows hold runtime instructions; no unused local plugin files)
    const agentSummaries: CompanyAgentSummary[] = BASELINE_COMPANY_AGENTS.map((agent) => ({
      id: agent.id,
      name: agent.name,
      role: agent.role,
      category: agent.category,
      department: agent.department,
      parentId: agent.parentId,
      initials: agent.initials,
      color: agent.color,
      model: agent.model,
      starterPrompts: agent.starterPrompts,
      isCustom: false,
    }));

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
      ...(cleanFounderGoal ? { founderGoal: cleanFounderGoal } : {}),
      ...(effectiveProfile ? { onboardingProfile: effectiveProfile } : {}),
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
    const existingSeededIds = Array.isArray(existing.seededBaselineIds)
      ? existing.seededBaselineIds
      : existing.seeded && Array.isArray(existing.templateAgents)
      ? existing.templateAgents
      : [];
    let seededBaselineIds = existingSeededIds;
    try {
      logCompany("Service", `Calling agentaProvisioner.provisionCompanyAgents for "${resolvedCompanyName}"...`);
      const provisionResult = await agentaProvisioner.provisionCompanyAgents(
        resolvedCompanyName,
        projectName,
        BASELINE_COMPANY_AGENTS,
        projectDesc,
        sessionHint,
        contextBundle,
        {
          alreadySeeded: Boolean(existing.seeded),
          previouslySeededIds: existingSeededIds,
        }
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
        seededBaselineIds = Array.from(
          new Set([...existingSeededIds, ...BASELINE_COMPANY_AGENTS.map((a) => a.id)])
        );
        if (Array.isArray(provisionResult.agents)) {
          finalAgents = this.toCompanyAgentSummaries(provisionResult.agents, existing.agents);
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
      ...(cleanFounderGoal ? { founderGoal: cleanFounderGoal } : {}),
      ...(effectiveProfile ? { onboardingProfile: effectiveProfile } : {}),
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
      skillsCatalogVersion: CURRENT_SKILLS_CATALOG_VERSION,
      ...(seededBaselineIds.length > 0 ? { seededBaselineIds } : {}),
      ...(typeof data.autoTrigger === "boolean"
        ? { autoTrigger: data.autoTrigger }
        : typeof existing.autoTrigger === "boolean"
        ? { autoTrigger: existing.autoTrigger }
        : {}),
      ...(typeof data.autoTriggerAgents === "boolean"
        ? { autoTriggerAgents: data.autoTriggerAgents }
        : typeof existing.autoTriggerAgents === "boolean"
        ? { autoTriggerAgents: existing.autoTriggerAgents }
        : {}),
      ...(typeof data.autoTriggerOnCommit === "boolean"
        ? { autoTriggerOnCommit: data.autoTriggerOnCommit }
        : typeof existing.autoTriggerOnCommit === "boolean"
        ? { autoTriggerOnCommit: existing.autoTriggerOnCommit }
        : {}),
    };
    await this.writeCompanyFileSafe(companyFilePath, companyInfo);
    if (status === "active" && agentaProjectId) {
      await this.syncGatewayForProject(projectPath, projectName, true);
      this.maybeStartBlackboardWatch(projectPath, projectName, agentaProjectId);
      await this.ensureLocalWorkspaceReady(projectPath, projectName).catch(() => null);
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
    if (this.deletingProjects.has(lockKey)) {
      return null;
    }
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
      } else if (company.agentaApiKey) {
        try {
          const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");
          const probeRes = await fetch(
            `${apiUrl}/workflows/query?project_id=${encodeURIComponent(company.agentaProjectId)}`,
            {
              method: "POST",
              headers: {
                Authorization: `ApiKey ${company.agentaApiKey}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ flags: { is_application: true } }),
              signal: AbortSignal.timeout(3000),
            }
          );
          if (probeRes.status === 401 || probeRes.status === 403 || probeRes.status === 404) {
            projectStillExists = false;
          }
        } catch {}
      }
    }

    const existingSeededIds = Array.isArray(company.seededBaselineIds)
      ? company.seededBaselineIds
      : company.seeded && Array.isArray(company.templateAgents)
      ? company.templateAgents
      : [];
    const seededLowerSet = new Set(existingSeededIds.map((id) => id.toLowerCase()));
    const hasAnyProvisionedWorkflow =
      Array.isArray(company.agents) &&
      company.agents.some((a) => a && !a.isEngineering && a.id !== "engineering" && Boolean(a.workflowId));
    const hasUnseededNewBaseline =
      !hasAnyProvisionedWorkflow ||
      (Boolean(company.seeded) &&
        BASELINE_COMPANY_AGENTS.some((b) => !seededLowerSet.has(b.id.toLowerCase())));

    // If already active in the currently logged in user's organization (and all baseline IDs were seeded once), reuse it
    if (
      !hasUnseededNewBaseline &&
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
        company.agents = this.toCompanyAgentSummaries(liveAgents, company.agents);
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
      this.maybeStartBlackboardWatch(projectPath, projectName, company.agentaProjectId);
      void this.ensureLocalWorkspaceReady(projectPath, projectName).catch(() => null);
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
      try {
        const companyDir = path.join(projectPath, "company");
        await fs.mkdir(companyDir, { recursive: true });
        await fs.writeFile(path.join(companyDir, "COMPANY.md"), contextBundle.companyMd, "utf-8");
      } catch {}
      const provisionResult = await agentaProvisioner.provisionCompanyAgents(
        company.name,
        projectName,
        BASELINE_COMPANY_AGENTS,
        contextBundle.description,
        sessionHint,
        contextBundle,
        {
          alreadySeeded: Boolean(company.seeded) && hasAnyProvisionedWorkflow,
          previouslySeededIds: hasAnyProvisionedWorkflow ? existingSeededIds : [],
        }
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
        company.skillsCatalogVersion = CURRENT_SKILLS_CATALOG_VERSION;
        company.seededBaselineIds = Array.from(
          new Set([...existingSeededIds, ...BASELINE_COMPANY_AGENTS.map((a) => a.id)])
        );
        if (Array.isArray(provisionResult.agents)) {
          company.agents = this.toCompanyAgentSummaries(provisionResult.agents, company.agents);
          company.templateAgents = company.agents.map((a) => a.id);
        }
      } else {
        company.status = "provisioning";
        company.agentaUrl = provisionResult.agentaUrl || `${process.env.AGENTA_WEB_URL || "http://localhost"}/m`;
      }
      await this.writeCompanyFileSafe(companyFilePath, company);
      if (company.status === "active" && company.agentaProjectId) {
        await this.syncGatewayForProject(projectPath, projectName, true);
        this.maybeStartBlackboardWatch(projectPath, projectName, company.agentaProjectId);
        void this.ensureLocalWorkspaceReady(projectPath, projectName).catch(() => null);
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
  async flushPendingCompanyDeletes(): Promise<number> {
    if (this.pendingDeletesFlushInFlight) {
      return await this.pendingDeletesFlushInFlight;
    }
    const task = flushPendingCompanyDeleteQueue();
    this.pendingDeletesFlushInFlight = task;
    try {
      return await task;
    } finally {
      if (this.pendingDeletesFlushInFlight === task) {
        this.pendingDeletesFlushInFlight = null;
      }
    }
  }

  /**
   * Deletes a company workspace, removes local files safely, and purges all child mounts,
   * sessions, traces, Blackboard state, and workflows from Agenta (queuing offline retries).
   */
  async deleteCompany(
    projectPath: string,
    projectName: string,
    options?: DeleteCompanyOptions
  ): Promise<boolean> {
    const companyFilePath = path.join(projectPath, ".80degrees_company.json");

    // 1. Stop background syncs, await in-flight provisioning, and read metadata before file removal
    await this.prepareProjectForDeletion(projectPath, projectName);
    let agentaProjectId: string | undefined;
    try {
      let agentaApiKey: string | undefined;
      let agentaUserId: string | undefined;
      if (fsSync.existsSync(companyFilePath)) {
        try {
          const company = JSON.parse(
            await fs.readFile(companyFilePath, "utf-8")
          ) as Partial<CompanyInfo>;
          agentaProjectId = company.agentaProjectId;
          agentaApiKey = company.agentaApiKey;
          agentaUserId = company.agentaUserId;
        } catch {}
      }

      logCompany(
        "Service",
        `deleteCompany called for "${projectName}" (agentaProjectId: ${agentaProjectId}, preserveSourceRepo: ${Boolean(options?.preserveSourceRepo)})`
      );

      // 2. Remove local company files (preserving user source files & tracked company/ files on symlinks)
      await removeLocalCompanyFiles(projectPath, Boolean(options?.preserveSourceRepo));

      // 3. Purge Agenta child resources + project row (or enqueue if Agenta is offline)
      if (agentaProjectId) {
        const apiUrl = (process.env.AGENTA_API_URL || DEFAULT_AGENTA_API_URL).replace(
          /\/$/,
          ""
        );
        const outcome = await purgeAgentaProjectData({
          agentaProjectId,
          agentaApiKey,
          agentaUserId,
          projectName,
          apiUrlOverride: apiUrl,
        });
        if (!outcome.purged) {
          logCompany(
            "Service",
            `Agenta purge deferred for "${projectName}" (${agentaProjectId}); queuing in pending_company_deletes.json`
          );
          await enqueuePendingCompanyDelete({
            agentaProjectId,
            agentaApiKey,
            agentaUserId,
            projectName,
            apiUrl,
            addedAt: new Date().toISOString(),
          }).catch((err) => {
            console.warn("[CompanyService] Could not enqueue pending company delete:", err);
          });
        }
      }

      return true;
    } finally {
      this.evictProjectCaches(projectPath, agentaProjectId);
      this.finishProjectDeletion(projectPath);
    }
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
    return await getCompanyAgentSpec({
      projectPath,
      projectName,
      agentId,
      modelsService: this.modelsService,
    });
  }

  async updateAgentSpec(
    projectPath: string,
    projectName: string,
    agentId: string,
    patch: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    return await updateCompanyAgentSpec({
      projectPath,
      projectName,
      agentId,
      patch,
      modelsService: this.modelsService,
      writeCompanyFileSafe: (filePath, payload, keys) =>
        this.writeCompanyFileSafe(filePath, payload, keys),
    });
  }

  async bindIntegrationAcrossTeam(
    projectPath: string,
    projectName: string,
    input: {
      provider?: string;
      integration: string;
      connectionSlug: string;
      targetAgentIds?: string[];
    }
  ): Promise<BindCompanyIntegrationAcrossTeamResult> {
    return await bindCompanyIntegrationAcrossTeam({
      projectPath,
      projectName,
      provider: input.provider,
      integration: input.integration,
      connectionSlug: input.connectionSlug,
      targetAgentIds: input.targetAgentIds,
      modelsService: this.modelsService,
      writeCompanyFileSafe: (filePath, payload, keys) =>
        this.writeCompanyFileSafe(filePath, payload, keys),
    });
  }

  private async resolveAgentaServiceAuth(
    projectPath: string,
    projectName?: string,
    sessionHint?: AgentaSessionHint
  ): Promise<AgentaServiceAuth | null> {
    return await resolveCompanyAgentaServiceAuth({
      projectPath,
      projectName,
      initializeIfMissing: async (pPath, pName) => {
        if (!fsSync.existsSync(path.join(pPath, ".80degrees_company.json"))) {
          return null;
        }
        return await this.ensureCompanyProvisioned(pPath, pName, sessionHint);
      },
    });
  }

  async proxyToolsRequest(
    projectPath: string,
    projectName: string,
    subPath: string,
    method: string,
    body?: unknown,
    sessionHint?: AgentaSessionHint
  ): Promise<{ status: number; data: unknown }> {
    const auth = await this.resolveAgentaServiceAuth(projectPath, projectName, sessionHint);
    return await proxyCompanyToolsRequest({ auth, subPath, method, body });
  }

  async proxyMcpRequest(
    projectPath: string,
    projectName: string,
    subPath: string,
    method: string,
    body?: unknown
  ): Promise<{ status: number; data: unknown }> {
    const auth = await this.resolveAgentaServiceAuth(projectPath, projectName);
    return await proxyCompanyMcpRequest({ auth, subPath, method, body });
  }

  async proxySkillsRequest(
    projectPath: string,
    projectName: string,
    subPath: string,
    method: string,
    body?: unknown
  ): Promise<{ status: number; data: unknown }> {
    const auth = await this.resolveAgentaServiceAuth(projectPath, projectName);
    return await proxyCompanySkillsRequest({ auth, subPath, method, body });
  }

  async proxyTriggersRequest(
    projectPath: string,
    projectName: string,
    subPath: string,
    method: string,
    body?: unknown
  ): Promise<{ status: number; data: unknown }> {
    const auth = await this.resolveAgentaServiceAuth(projectPath, projectName);
    return await proxyCompanyTriggersRequest({ auth, subPath, method, body });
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
    body?: unknown,
    actorAgentId?: string | null
  ): Promise<{
    status: number;
    data?: unknown;
    rawBody?: Uint8Array | string;
    headers?: Record<string, string>;
  }> {
    return await handleCompanyMountsProxyRequest({
      projectPath,
      projectName,
      subPath,
      method,
      body,
      actorAgentId,
      ensureWorkspaceReady: (pPath, pName) => this.ensureLocalWorkspaceReady(pPath, pName),
    });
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
      department?: string;
    }
  ): Promise<CompanyAgentSummary> {
    const auth = await this.resolveAgentaServiceAuth(projectPath, projectName);
    return await createCustomCompanyAgentRecord({
      projectPath,
      projectName,
      input,
      auth,
      writeCompanyFileSafe: (filePath, payload, keys) =>
        this.writeCompanyFileSafe(filePath, payload, keys),
      scheduleContextSync: (pPath, pName, delayMs) =>
        this.scheduleContextSync(pPath, pName, undefined, delayMs),
    });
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
    return await updateCompanyAgentMetadataRecord({
      projectPath,
      agentId,
      patch,
      writeCompanyFileSafe: (filePath, payload, keys) =>
        this.writeCompanyFileSafe(filePath, payload, keys),
    });
  }

  async deleteCompanyAgent(
    projectPath: string,
    agentId: string
  ): Promise<{ deleted: boolean; agentId: string }> {
    return await deleteCompanyAgentRecord({
      projectPath,
      agentId,
      resolveAuth: () => this.resolveAgentaServiceAuth(projectPath),
      writeCompanyFileSafe: (filePath, payload, keys) =>
        this.writeCompanyFileSafe(filePath, payload, keys),
    });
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
    const auth = await this.resolveAgentaServiceAuth(projectPath, projectName);
    return await getCompanyDepartmentDashboard({
      projectPath,
      projectName,
      rawDept,
      sessionHint,
      auth,
      inMemoryDashboards: this.inMemoryDashboards,
      isDeleting: this.isProjectDeleting(projectPath),
    });
  }

  async listDepartmentDashboards(
    projectPath: string,
    projectName: string,
    sessionHint?: AgentaSessionHint
  ): Promise<DepartmentDashboardSummary[]> {
    const auth = await this.resolveAgentaServiceAuth(projectPath, projectName);
    return await listCompanyDepartmentDashboards({
      projectPath,
      projectName,
      sessionHint,
      auth,
      inMemoryDashboards: this.inMemoryDashboards,
      isDeleting: this.isProjectDeleting(projectPath),
    });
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
    const auth = await this.resolveAgentaServiceAuth(projectPath, projectName);
    return await saveCompanyDepartmentDashboard({
      projectPath,
      projectName,
      rawDept,
      rawPayload,
      sessionHint,
      auth,
      inMemoryDashboards: this.inMemoryDashboards,
    });
  }

  async getDepartmentArtifact(
    projectPath: string,
    _projectName: string,
    rawDept: string,
    artifactPath: string,
    _sessionHint?: AgentaSessionHint,
    explicitAgentId?: string
  ): Promise<{
    found: boolean;
    path: string;
    content?: string;
  }> {
    return await getCompanyDepartmentArtifact({
      projectPath,
      rawDept,
      artifactPath,
      explicitAgentId,
    });
  }

  async getDepartmentArtifactBytes(
    projectPath: string,
    _projectName: string,
    _rawDept: string,
    artifactPath: string,
    _sessionHint?: AgentaSessionHint,
    _explicitAgentId?: string
  ): Promise<{
    found: boolean;
    path: string;
    bytes?: Uint8Array;
    contentType?: string;
  }> {
    return await getCompanyDepartmentArtifactBytes({
      projectPath,
      artifactPath,
    });
  }
  async uploadDepartmentMediaAsset(
    projectPath: string,
    projectName: string,
    _rawDept: string,
    relPath: string,
    bytes: Uint8Array,
    _sessionHint?: AgentaSessionHint
  ): Promise<{ uploaded: boolean; path: string }> {
    return await uploadWorkspaceMediaAsset({
      projectPath,
      projectName,
      relPath,
      bytes,
      emitUiEvent: (payload) => this.emitUiEvent(payload),
    });
  }

  async inspectDemoRoute(
    projectPath: string,
    projectName: string,
    params?: {
      route?: string;
      baseUrl?: string;
      inspectAdapter?: DomInspectAdapter;
    }
  ): Promise<{ inspection: LiveAppInspectionResult | null; targetUrl: string | null }> {
    return await inspectCompanyDemoRoute({
      projectPath,
      projectName,
      ...params,
      previewUrlResolver: this.previewUrlResolver,
      emitUiEvent: (payload) => this.emitUiEvent(payload),
    });
  }

  async produceRouteScreenshotAsset(
    projectPath: string,
    projectName: string,
    params: {
      route?: string;
      aspect?: "16:9" | "9:16";
      outRelPath?: string;
      baseUrl?: string;
      captureAdapter?: PreviewCaptureAdapter;
    }
  ): Promise<{
    asset: RenderedMediaAsset | null;
    targetUrl: string | null;
    uploaded: boolean;
  }> {
    return await produceCompanyRouteScreenshotAsset({
      projectPath,
      projectName,
      ...params,
      previewUrlResolver: this.previewUrlResolver,
      emitUiEvent: (payload) => this.emitUiEvent(payload),
    });
  }

  async produceDemoVideoAsset(
    projectPath: string,
    projectName: string,
    params: {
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
    }
  ): Promise<{
    asset: RenderedMediaAsset | null;
    keyframePaths: string[];
    targetUrl: string | null;
    uploaded: boolean;
    usedPlaywright: boolean;
    error?: string;
    availableElements?: string[];
  }> {
    return await produceCompanyDemoVideoAsset({
      projectPath,
      projectName,
      ...params,
      previewUrlResolver: this.previewUrlResolver,
      emitUiEvent: (payload) => this.emitUiEvent(payload),
    });
  }

  async produceComposedStoryVideoAsset(
    projectPath: string,
    projectName: string,
    params: {
      spec: StoryVideoSpec;
      outRelPath?: string;
      baseUrl?: string;
      renderAdapter?: HtmlRenderAdapter;
      captureAdapter?: PreviewCaptureAdapter;
      playwrightAdapter?: PlaywrightWalkthroughAdapter;
      ffmpegRunner?: FfmpegRunner;
    }
  ): Promise<{
    asset: RenderedMediaAsset | null;
    keyframePaths: string[];
    sceneCount: number;
    uploaded: boolean;
  }> {
    return await produceCompanyComposedStoryVideoAsset({
      projectPath,
      projectName,
      ...params,
      previewUrlResolver: this.previewUrlResolver,
      emitUiEvent: (payload) => this.emitUiEvent(payload),
    });
  }

  async produceBrandedMediaAssets(
    projectPath: string,
    projectName: string,
    params: {
      mode: "card" | "carousel";
      cardSpec?: BrandedCardSpec;
      carouselSpec?: CarouselDeckSpec;
      outRelPath?: string;
      renderAdapter?: HtmlRenderAdapter;
    }
  ): Promise<{ assets: RenderedMediaAsset[]; uploadedPaths: string[] }> {
    return await produceCompanyBrandedMediaAssets({
      projectPath,
      projectName,
      ...params,
      emitUiEvent: (payload) => this.emitUiEvent(payload),
    });
  }
  async getCompanyReadiness(
    projectPath: string,
    projectName: string,
    _sessionHint?: AgentaSessionHint
  ): Promise<CompanyReadinessReport> {
    const [bundle, connRes] = await Promise.all([
      buildProjectContextBundle(projectPath, projectName),
      this.proxyToolsRequest(projectPath, projectName, "/connections/query", "POST", {}).catch(
        () => ({ status: 200, data: { connections: [] } })
      ),
    ]);
    const connectedIntegrations = extractValidConnectedIntegrations(connRes.data);
    return computeCompanyReadiness({
      connectedIntegrations,
      productTruth: bundle.productTruth,
    });
  }

  async syncGatewayBudgetPolicy(projectPath: string): Promise<void> {
    const [policy, dailySpend] = await Promise.all([
      loadProjectPolicyConfig(projectPath),
      getDailySpendSummary(projectPath),
    ]);
    const gate = evaluatePolicyGate({
      action: "llm_inference",
      policy,
      dailySpend,
    });
    workspaceTunnelManager.sendBudgetPolicySync(projectPath, {
      blocked: !gate.allowed_autonomous,
      reason: gate.reason,
      dailySpendUsd: dailySpend.total_usd,
      capUsd: policy.daily_spend_cap_usd,
    });
  }

  async recordCompanySpend(
    projectPath: string,
    projectName: string,
    params: {
      agentId: string;
      category: SpendCategory;
      amountUsd: number;
      tokens?: number;
      detail?: string;
      date?: string;
    }
  ) {
    const recorded = await recordSpendEntry(projectPath, params);
    await this.syncGatewayBudgetPolicy(projectPath).catch(() => {});
    return recorded;
  }
  async getCompanyGovernanceStatus(projectPath: string) {
    const [policy, spend, eventLog] = await Promise.all([
      loadProjectPolicyConfig(projectPath),
      getDailySpendSummary(projectPath),
      listCompanyEvents(projectPath, { limit: 50 }),
    ]);
    return {
      policy,
      spend,
      events: eventLog.events,
      deadLetters: eventLog.deadLetters,
    };
  }

  async emitProjectCompanyEvent(
    projectPath: string,
    projectName: string,
    params: {
      topic: CompanyEventTopic;
      producer: string;
      actorRole?: string | null;
      isRootTrigger?: boolean;
      payload?: Record<string, unknown>;
      hop_count?: number;
      correlation_id?: string;
    }
  ) {
    const inherited = !params.isRootTrigger
      ? this.getActiveEventTurnContext(projectPath, params.actorRole) ||
        this.getActiveEventTurnContext(projectPath, params.producer)
      : undefined;
    const requestedHop =
      typeof params.hop_count === "number" && Number.isFinite(params.hop_count)
        ? Math.max(0, Math.floor(params.hop_count))
        : 0;
    const effectiveHopCount = inherited
      ? Math.max(requestedHop, inherited.nextHopCount)
      : requestedHop;
    const effectiveCorrelationId =
      (typeof params.correlation_id === "string" && params.correlation_id.trim()) ||
      inherited?.correlationId;

    return await emitCompanyEvent(projectPath, {
      ...params,
      hop_count: effectiveHopCount,
      correlation_id: effectiveCorrelationId,
      onDeliver: async (evt, subscribers) => {
        const companyFilePath = path.join(projectPath, ".80degrees_company.json");
        if (!fsSync.existsSync(companyFilePath)) return;
        let company: Partial<CompanyInfo> = {};
        try {
          company = JSON.parse(await fs.readFile(companyFilePath, "utf-8")) as Partial<CompanyInfo>;
        } catch {
          return;
        }
        if (!this.shouldAutoTrigger(company) || !company.agentaProjectId) return;

        const nextHop = evt.hop_count + 1;
        const prompt = renderPromptTemplate("runtime/event-wakeup.md", {
          topic: evt.topic,
          hopCount: evt.hop_count,
          correlationId: evt.correlation_id,
          producer: evt.producer,
          payloadJson: JSON.stringify(evt.payload, null, 2),
          nextHop,
        });

        await Promise.allSettled(
          subscribers.map(async (sub) => {
            const subKey = this.eventTurnContextKey(projectPath, sub);
            const prevCtx = subKey ? this.activeEventTurnContexts.get(subKey) : undefined;
            if (subKey) {
              this.activeEventTurnContexts.set(subKey, {
                nextHopCount: nextHop,
                correlationId: evt.correlation_id,
                expiresAt: Date.now() + CompanyService.EVENT_TURN_CONTEXT_TTL_MS,
              });
            }
            const restoreIfUndispatched = (ok: boolean) => {
              if (ok || !subKey) return;
              if (prevCtx) {
                this.activeEventTurnContexts.set(subKey, prevCtx);
              } else {
                this.activeEventTurnContexts.delete(subKey);
              }
            };

            if (sub === "engineering") {
              const engRes = await this.dispatchTaskToEngineering({
                projectPath,
                projectName,
                promptText: prompt,
              }).catch(() => ({ dispatched: false, queued: false }));
              restoreIfUndispatched(Boolean(engRes.dispatched || engRes.queued));
              return;
            }
            const cloudRes = await agentaProvisioner
              .dispatchAgentTurn(company.agentaProjectId!, sub, prompt, {
                companyAgents: company.agents,
                authContext: {
                  userId: company.agentaUserId,
                  apiKey: company.agentaApiKey,
                },
              })
              .catch(() => ({ dispatched: false, queued: false }));
            restoreIfUndispatched(Boolean(cloudRes.dispatched || cloudRes.queued));
          })
        );
      },
      onDeadLetter: (evt) => {
        this.emitUiEvent({
          type: "company_event_dead_letter",
          project: projectName,
          event: evt,
          timestamp: Date.now(),
        });
      },
    });
  }

  async handleReleaseNotesArtifactPublished(
    projectPath: string,
    projectName: string,
    enrichedArtifact: Record<string, unknown>,
    options?: { actorRole?: string | null }
  ): Promise<CompanyReleaseState> {
    return await publishReleaseNotesArtifactEffects({
      projectPath,
      projectName,
      enrichedArtifact,
      actorRole: options?.actorRole,
      inMemoryDashboards: this.inMemoryDashboards,
      emitUiEvent: (payload) => this.emitUiEvent(payload),
      emitProjectEvent: (evt) => this.emitProjectCompanyEvent(projectPath, projectName, evt),
    });
  }

  async handleCreativeAssetArtifactPublished(
    projectPath: string,
    projectName: string,
    enrichedArtifact: Record<string, unknown>,
    options?: { actorRole?: string | null }
  ): Promise<{
    artifact_kind: string;
    media_files: string[];
    dashboard_path: string | null;
    event_emitted: boolean;
  }> {
    return await publishCreativeAssetArtifactEffects({
      projectPath,
      projectName,
      enrichedArtifact,
      actorRole: options?.actorRole,
      inMemoryDashboards: this.inMemoryDashboards,
      emitUiEvent: (payload) => this.emitUiEvent(payload),
      emitProjectEvent: (evt) => this.emitProjectCompanyEvent(projectPath, projectName, evt),
    });
  }

  async getReleaseOverview(projectPath: string, projectName: string) {
    return await getCompanyReleaseOverview({
      projectPath,
      projectName,
      githubReleaseBridge: this.githubReleaseBridge,
    });
  }

  async updateCompanyAutomationSettings(
    projectPath: string,
    settings: { autoTriggerOnCommit?: boolean; autoTriggerAgents?: boolean }
  ): Promise<{ autoTriggerOnCommit: boolean; autoTriggerAgents: boolean }> {
    const companyFilePath = path.join(projectPath, ".80degrees_company.json");
    let existing: Partial<CompanyInfo> = {};
    if (fsSync.existsSync(companyFilePath)) {
      try {
        existing = JSON.parse(await fs.readFile(companyFilePath, "utf-8")) as Partial<CompanyInfo>;
      } catch {}
    }
    const nextOnCommit =
      typeof settings.autoTriggerOnCommit === "boolean"
        ? settings.autoTriggerOnCommit
        : Boolean(existing.autoTriggerOnCommit);
    const nextAutoAgents =
      typeof settings.autoTriggerAgents === "boolean"
        ? settings.autoTriggerAgents
        : existing.autoTriggerAgents !== false;
    await this.writeCompanyFileSafe(
      companyFilePath,
      {
        autoTriggerOnCommit: nextOnCommit,
        autoTriggerAgents: nextAutoAgents,
      },
      ["autoTriggerOnCommit", "autoTriggerAgents"]
    );
    return { autoTriggerOnCommit: nextOnCommit, autoTriggerAgents: nextAutoAgents };
  }

  async triggerReleaseNotesRun(
    projectPath: string,
    projectName: string
  ): Promise<AgentTurnDispatchResult> {
    this.clearActiveEventTurnContext(projectPath, "changelog");
    const companyFilePath = path.join(projectPath, ".80degrees_company.json");
    if (!fsSync.existsSync(companyFilePath)) {
      return { dispatched: false, error: "Company is not initialized for this project." };
    }
    const company = JSON.parse(await fs.readFile(companyFilePath, "utf-8")) as Partial<CompanyInfo>;
    if (!company.agentaProjectId) {
      return { dispatched: false, error: "No Agenta project ID available." };
    }
    await this.syncGatewayForProject(projectPath, projectName);
    const bundle = await buildProjectContextBundle(projectPath, projectName);
    const rs = bundle.productTruth.release_state;
    const range = rs.suggested_git_range || rs.head_commit || "HEAD";
    const nextPrompt = renderPromptTemplate("runtime/manual-release-cut.md", {
      companyName: bundle.companyName,
      range,
      headCommit: rs.head_commit || "HEAD",
      previousVersionClause: rs.last_version ? `, previous: ${rs.last_version}` : "",
      rawHeadCommit: rs.head_commit || "",
    });
    return await agentaProvisioner.dispatchAgentTurn(
      company.agentaProjectId,
      "changelog",
      nextPrompt,
      {
        companyAgents: company.agents,
        authContext: {
          userId: company.agentaUserId,
          apiKey: company.agentaApiKey,
        },
      }
    );
  }

  async runScheduledAdHealthCheck(
    projectPath: string,
    projectName: string,
    metricsByCampaignId: Record<string, AdVariantMetricsInput[]>
  ): Promise<{ checked: number; pausedTotal: number }> {
    const campaigns = await listAdCampaigns(projectPath);
    let checked = 0;
    let pausedTotal = 0;
    for (const camp of campaigns) {
      if (
        camp.status !== "LIVE_ON_PLATFORM" &&
        camp.status !== "APPROVED_READY_TO_EXPORT" &&
        camp.status !== "ACTIVE"
      ) {
        continue;
      }
      const metrics = metricsByCampaignId[camp.id];
      if (!Array.isArray(metrics) || metrics.length === 0) continue;
      checked++;
      const evalRes = await evaluateAdKillSwitch(projectPath, camp.id, metrics, {
        emitEvent: false,
      });
      if (evalRes && evalRes.auto_paused.length > 0) {
        pausedTotal += evalRes.auto_paused.length;
        await this.emitProjectCompanyEvent(projectPath, projectName, {
          topic: "ad.kill_switch_triggered",
          producer: "growth",
          isRootTrigger: true,
          payload: {
            campaign_id: camp.id,
            platform: camp.platform,
            auto_paused: evalRes.auto_paused,
          },
        }).catch(() => {});
      }
    }
    return { checked, pausedTotal };
  }

  evaluateCompanyActionPolicy(params: {
    action: string;
    policy: CompanyPolicyConfig;
    dailySpend?: DailySpendSummary;
    estimatedCostUsd?: number;
    reallocationPct?: number;
  }) {
    return evaluatePolicyGate(params);
  }

  async refreshAndBroadcastDashboard(
    projectPath: string,
    projectName: string,
    rawDept: string
  ): Promise<void> {
    const dept = resolveDashboardDepartment(rawDept);
    if (!dept) return;
    if (
      this.isProjectDeleting(projectPath) ||
      !fsSync.existsSync(path.join(projectPath, ".80degrees_company.json"))
    ) {
      return;
    }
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

  private getWatchHost() {
    return {
      engineeringDispatcher: this.engineeringDispatcher,
      previewUrlResolver: this.previewUrlResolver,
      deletingProjects: this.deletingProjects,
      blackboardWatchers: this.blackboardWatchers,
      sseDispatchedTasks: this.sseDispatchedTasks,
      isProjectDeleting: this.isProjectDeleting.bind(this),
      emitUiEvent: this.emitUiEvent.bind(this),
      emitAgentStatus: this.emitAgentStatus.bind(this),
      syncCompanyContext: this.syncCompanyContext.bind(this),
      syncGatewayForProject: this.syncGatewayForProject.bind(this),
      refreshAndBroadcastDashboard: this.refreshAndBroadcastDashboard.bind(this),
      scheduleContextSync: this.scheduleContextSync.bind(this),
      captureAndSyncPreviewScreenshots: this.captureAndSyncPreviewScreenshots.bind(this),
      produceDemoVideoAsset: this.produceDemoVideoAsset.bind(this),
      dispatchTaskToEngineering: this.dispatchTaskToEngineering.bind(this),
      shouldAutoTrigger: this.shouldAutoTrigger.bind(this),
      fetchBlockedTaskIds: this.fetchBlockedTaskIds.bind(this),
      dispatchNewlyUnblockedTasks: this.dispatchNewlyUnblockedTasks.bind(this),
      canDispatchTaskTurn: this.canDispatchTaskTurn.bind(this),
      releaseTaskDispatchCooldown: this.releaseTaskDispatchCooldown.bind(this),
    };
  }

  async dispatchTaskToEngineering(params: {
    projectPath: string;
    projectName: string;
    promptText: string;
    taskId?: string;
    agentaProjectId?: string;
  }): Promise<{ dispatched: boolean; queued?: boolean; reason?: string }> {
    return dispatchTaskToEngineeringImpl(this.getWatchHost(), params);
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
    return notifyChiefOfStaffFromEngineeringImpl(this.getWatchHost(), params);
  }

  async captureAndSyncPreviewScreenshots(
    projectPath: string,
    projectName: string,
    options?: {
      baseUrl?: string | null;
      routes?: string[];
      captureAdapter?: PreviewCaptureAdapter;
      skipContextSync?: boolean;
    }
  ): Promise<{ captured: number; mode: "local" | "live" | "none"; targetUrl: string | null }> {
    return captureAndSyncPreviewScreenshotsImpl(this.getWatchHost(), projectPath, projectName, options);
  }

  scheduleScreenshotCapture(projectPath: string, projectName: string, delayMs = 2000): void {
    if (isCompanyTestIsolationEnabled()) return;
    const lockKey = path.resolve(projectPath);
    if (this.deletingProjects.has(lockKey)) return;
    if (!fsSync.existsSync(path.join(projectPath, ".80degrees_company.json"))) return;
    clearTimeout(this.screenshotTimers.get(lockKey));
    const timer = setTimeout(() => {
      this.screenshotTimers.delete(lockKey);
      void this.captureAndSyncPreviewScreenshots(projectPath, projectName).catch(() => {});
    }, delayMs);
    this.screenshotTimers.set(lockKey, timer);
  }

  private maybeStartBlackboardWatch(
    projectPath: string,
    projectName: string,
    agentaProjectId?: string
  ): void {
    if (isCompanyTestIsolationEnabled()) return;
    if (
      !agentaProjectId ||
      !isValidUuid(agentaProjectId) ||
      isSyntheticTestId(agentaProjectId)
    ) {
      return;
    }
    this.startBlackboardWatch(projectPath, projectName);
  }

  stopBlackboardWatch(projectPath: string): void {
    const lockKey = path.resolve(projectPath);
    const controller = this.blackboardWatchers.get(lockKey);
    if (controller) {
      controller.abort();
      this.blackboardWatchers.delete(lockKey);
    }
  }

  stopAllBlackboardWatches(): void {
    for (const controller of this.blackboardWatchers.values()) {
      controller.abort();
    }
    this.blackboardWatchers.clear();
  }

  /**
   * Outbound-only NAT-safe SSE subscriber to Agenta's GET /api/blackboard/watch.
   * Picks up cloud tasks assigned to LOCAL_ENGINEERING_UUID and [capture_preview] jobs.
   */
  startBlackboardWatch(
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
    startBlackboardWatchImpl(this.getWatchHost(), projectPath, projectName, options);
  }

  invalidateProjectDeploymentCache(url?: string | null): void {
    invalidateDeploymentProbeCache(url);
  }

}

export const companyService = new CompanyService();
