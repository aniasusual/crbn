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
  buildBlackboardCliScript,
  buildProjectContextBundle,
  COMPANY_CONTEXT_END_MARKER,
  COMPANY_CONTEXT_START_MARKER,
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
} from "./company-tools-domain";
import { validateCompanyDeliverable } from "./artifact-validator";
import {
  agentaUpstreamCircuitBreaker,
  blackboardOfflineSnapshots,
  isUpstreamGatewayFailureStatus,
} from "./agenta-circuit-breaker";
import { invalidateDeploymentProbeCache } from "./product-truth";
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
  type CompanyReleaseState,
} from "./leads-service";
import {
  evaluatePolicyGate,
  getDailySpendSummary,
  loadProjectPolicyConfig,
  recordSpendEntry,
  type CompanyPolicyConfig,
  type DailySpendSummary,
  type SpendCategory,
} from "./governance-service";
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
  dbReleaseTaskCheckout,
} from "./company-state-db";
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
  seededBaselineIds?: string[];
  defaultModel?: string;
  autoTrigger?: boolean;
  autoTriggerAgents?: boolean;
  autoTriggerOnCommit?: boolean;
  blackboardMetrics?: CompanyBlackboardMetrics;
  skillsCatalogVersion?: number;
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
  private screenshotTimers = new Map<string, Timer>();
  private localEngineeringBusyResolver?: (projectPath: string) => boolean;
  private githubReleaseBridge?: GithubReleaseBridge;


  constructor() {
    agentaProvisioner.onAgentaAvailable(() => {
      void this.flushPendingCompanyDeletes().catch(() => {});
    });
    workspaceTunnelManager.setGlobalMutationListener(async (notice) => {
      const projName = path.basename(notice.projectPath);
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
    blackboardOfflineSnapshots.evictProject(projectPath);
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
          this.scheduleContextSync(projectPath, projectName, undefined, 300);
        }
      } catch {}
    }
    await materializeLocalWorkspaceContext({
      projectPath,
      projectName,
      agentaProjectId,
      agentaAuthHeader,
    });
  }

  notifyLocalCheckpointCommitted(projectPath: string, projectName: string): void {
    invalidateMaterializedWorkspaceCache(projectPath);
    this.scheduleContextSync(projectPath, projectName, undefined, 400);
  }

  async beginCloudAgentTurn(
    projectPath: string,
    projectName: string,
    _agentId: string
  ): Promise<() => void> {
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
    dbClearAllOpenTaskLocksAndCooldowns();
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
  scheduleContextSync(
    projectPath: string,
    projectName: string,
    sessionHint?: AgentaSessionHint,
    delayMs = 2000
  ): void {
    const resolvedKey = path.resolve(projectPath);
    if (this.deletingProjects.has(resolvedKey)) return;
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
   * Rebuilds deterministic PRODUCT_TRUTH.json and COMPANY.md context and syncs Agenta agent instructions.
   */
  async syncCompanyContext(
    projectPath: string,
    projectName: string,
    sessionHint?: AgentaSessionHint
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
      company.agentaProjectId !== "00000000-0000-0000-0000-000000000001" &&
      process.env.NODE_ENV !== "test" &&
      process.env.BUN_ENV !== "test"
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

    const githubLiveUrl =
      this.githubLiveUrlResolver &&
      process.env.NODE_ENV !== "test" &&
      process.env.BUN_ENV !== "test"
        ? await this.githubLiveUrlResolver(projectName).catch(() => null)
        : null;

    const bundle = await buildProjectContextBundle(
      projectPath,
      projectName,
      formattedName,
      company.tagline,
      company.agents,
      { blackboardLiveUrl, githubLiveUrl }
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
          process.env.NODE_ENV === "test" ||
          process.env.BUN_ENV === "test";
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
    const taskId = String(task.id || "");
    const title = String(task.title || "Execute assigned task");
    const description =
      typeof task.description === "string" && task.description.trim()
        ? task.description.trim()
        : "(Execute based on task title and company context)";
    const priority = String(task.priority || "medium");

    const upstreamDependencyLine = options?.completedTask?.title
      ? `Upstream Dependency Completed: "${String(options.completedTask.title)}"${
          typeof options.completedTask.commit_hash === "string"
            ? ` (commit ${options.completedTask.commit_hash.slice(0, 8)})`
            : ""
        }`
      : "";
    const milestoneStepLine = options?.milestoneStep
      ? `Latest Engineering Milestone: Step ${options.milestoneStep.step_number} (${options.milestoneStep.commit_hash.slice(
          0,
          8
        )}) — ${options.milestoneStep.prompt}`
      : "";

    return renderPromptTemplate("runtime/task-execution.md", {
      taskId,
      title,
      priority,
      description,
      upstreamDependencyLine,
      milestoneStepLine,
    });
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
    const shortSha = step.commit_hash.slice(0, 8);
    const effectiveRange =
      suggestedGitRange && suggestedGitRange.trim() ? suggestedGitRange.trim() : shortSha;
    const taskNote = completedTask?.title
      ? `\nCompleted Kanban Task: "${String(completedTask.title)}" (#${String(completedTask.id || "")})`
      : "";

    if (role === "qa") {
      return renderPromptTemplate("runtime/milestone-qa.md", {
        stepNumber: step.step_number,
        shortSha,
        prompt: step.prompt,
        taskNote,
      });
    }

    if (role === "changelog") {
      const diffCmd = effectiveRange.includes("..")
        ? `git diff --stat -p ${effectiveRange}`
        : `git show --stat -p ${shortSha}`;
      return renderPromptTemplate("runtime/milestone-changelog.md", {
        stepNumber: step.step_number,
        shortSha,
        prompt: step.prompt,
        taskNote,
        diffCmd,
        effectiveRange,
      });
    }

    return renderPromptTemplate("runtime/milestone-copywriter.md", {
      stepNumber: step.step_number,
      shortSha,
      prompt: step.prompt,
      taskNote,
    });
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

        if (!this.canDispatchTaskTurn(agentaProjectId, taskId, 15000, projectPath)) continue;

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

    const verdictUpper = isApproved ? "APPROVED" : "REJECTED";
    const linkedTaskLine = taskId
      ? `Linked Blackboard Task: ${taskTitle ? `"${taskTitle}" ` : ""}(#${taskId})`
      : "";
    const founderNotesLine = founderNotes ? `Founder Notes: "${founderNotes}"` : "";
    const nextStepsLine = isApproved
      ? `Instructions: Proceed immediately to execute this approved "${actionType}" action. Once completed, publish any resulting output artifact via \`.tools/bin/blackboard artifact-create\`${
          taskId
            ? ` and mark task ${taskId} as done via \`.tools/bin/blackboard task-update ${taskId} done\`.`
            : "."
        }`
      : `Instructions: Do NOT execute this "${actionType}" action as-is. Review the founder's notes above, revise your draft or approach accordingly, and submit a new approval request via \`.tools/bin/blackboard approval-request\` when ready.`;

    return renderPromptTemplate("runtime/approval-continuation.md", {
      verdictUpper,
      actionType,
      approvalId,
      linkedTaskLine,
      founderNotesLine,
      payloadJson: JSON.stringify(rawPayload, null, 2),
      nextStepsLine,
    });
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
          latest.agents = this.toCompanyAgentSummaries(liveAgents, latest.agents);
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
        const released = this.releaseTaskExecutionCheckout(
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
      const lock = this.acquireTaskExecutionCheckout(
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
            const lock = this.acquireTaskExecutionCheckout(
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
            this.releaseTaskExecutionCheckout(projectPath, company.agentaProjectId, patchTaskId);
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
      if (rawAction === "launch_ad_campaign" || rawAction === "ad_spend_change") {
        const adPayload = isPlainRecord(outboundBody.payload)
          ? (outboundBody.payload as unknown as Partial<AdCampaignPayload>)
          : {};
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
      }
      const approvalPayloadRecord = isPlainRecord(outboundBody.payload)
        ? outboundBody.payload
        : {};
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
            await this.syncGatewayForProject(
              company.projectPath || projectPath,
              company.projectName || path.basename(projectPath)
            );
            const unblockedDispatches = await this.dispatchNewlyUnblockedTasks(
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
              this.canDispatchTaskTurn(company.agentaProjectId, taskId, 15000, projectPath)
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
              this.canDispatchTaskTurn(company.agentaProjectId, taskId, 15000, projectPath)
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
          if (
            approvalStatusLower === "approved" &&
            actionTypeLower === "launch_ad_campaign" &&
            typeof enrichedApproval.id === "string"
          ) {
            const activated = await activateAdCampaignByApproval(
              projectPath,
              enrichedApproval.id
            ).catch(() => null);
            if (activated) {
              payload.activated_campaign = activated;
            }
          }
          if (
            approvalStatusLower === "approved" &&
            (actionTypeLower === "approve_spec" || actionTypeLower === "spec_approval")
          ) {
            const specPayload = isPlainRecord(enrichedApproval.payload)
              ? enrichedApproval.payload
              : {};
            await this.emitProjectCompanyEvent(
              projectPath,
              company.projectName || path.basename(projectPath),
              {
                topic: "spec.approved",
                producer: String(specPayload.agent_role || "product"),
                payload: {
                  approval_id: enrichedApproval.id || null,
                  title: specPayload.title || "Approved Spec",
                  markdown_path: specPayload.markdown_path || specPayload.file_path || null,
                },
              }
            ).catch(() => {});
          }
          if (
            approvalStatusLower === "approved" &&
            actionTypeLower === "publish_release" &&
            this.githubReleaseBridge
          ) {
            const rawRel =
              enrichedApproval.payload && typeof enrichedApproval.payload === "object"
                ? (enrichedApproval.payload as Record<string, unknown>)
                : {};
            const tagName = String(rawRel.tag_name || rawRel.tagName || rawRel.version || "").trim();
            const title = String(rawRel.title || rawRel.name || tagName).trim();
            let bodyText = typeof rawRel.body === "string" ? rawRel.body : "";
            if (!bodyText.trim()) {
              const clPath = path.join(projectPath, "company", "CHANGELOG.md");
              if (fsSync.existsSync(clPath)) {
                bodyText = await fs.readFile(clPath, "utf-8").catch(() => "");
              }
            }
            const targetCommitish =
              typeof rawRel.target_commitish === "string"
                ? rawRel.target_commitish
                : typeof rawRel.commit_sha === "string"
                ? rawRel.commit_sha
                : undefined;
            try {
              const published = await this.githubReleaseBridge.createRelease(
                company.projectName || path.basename(projectPath),
                {
                  tagName,
                  name: title || tagName,
                  body: bodyText,
                  targetCommitish,
                  draft: Boolean(rawRel.draft),
                  prerelease: Boolean(rawRel.prerelease),
                }
              );
              payload.published_release = published;
              if (enrichedApproval.payload && typeof enrichedApproval.payload === "object") {
                (enrichedApproval.payload as Record<string, unknown>).published_release_url =
                  published.html_url;
              }
            } catch (relErr) {
              payload.publish_release_error =
                relErr instanceof Error ? relErr.message : String(relErr);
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
            await this.syncGatewayForProject(
              company.projectPath || projectPath,
              company.projectName || path.basename(projectPath)
            );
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
        const enrichedArt = this.enrichBlackboardArtifact(payload.artifact, activeAgents);
        payload.artifact = enrichedArt;
        const artData = isPlainRecord(enrichedArt.data) ? enrichedArt.data : {};
        if (isArtifactCreate && artData.artifact_kind === "release_notes") {
          const releaseState = await this.handleReleaseNotesArtifactPublished(
            projectPath,
            company.projectName || path.basename(projectPath),
            enrichedArt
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
          const creativeHandoff = await this.handleCreativeAssetArtifactPublished(
            projectPath,
            company.projectName || path.basename(projectPath),
            enrichedArt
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
          await this.emitProjectCompanyEvent(
            projectPath,
            company.projectName || path.basename(projectPath),
            {
              topic: "spec.approved",
              producer: String(artData.agent_role || enrichedArt.agent_role || "product"),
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
          await this.emitProjectCompanyEvent(
            projectPath,
            company.projectName || path.basename(projectPath),
            {
              topic: "bug.confirmed",
              producer: String(artData.agent_role || enrichedArt.agent_role || "support"),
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
          await this.emitProjectCompanyEvent(
            projectPath,
            company.projectName || path.basename(projectPath),
            {
              topic: "warm_threads.detected",
              producer: String(artData.agent_role || enrichedArt.agent_role || "growth"),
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
      if (method === "GET") {
        await blackboardOfflineSnapshots.recordSuccess(projectPath, subPath, payload);
      }
      return { status: res.status, data: payload };
    }

    if (isUpstreamGatewayFailureStatus(res.status)) {
      if (method === "GET") {
        const offlineFallback = await blackboardOfflineSnapshots.buildOfflineGetResponse(
          projectPath,
          subPath,
          fullRoster
        );
        if (offlineFallback) {
          return offlineFallback;
        }
      }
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
    data: {
      name?: string;
      tagline?: string;
      autoTrigger?: boolean;
      autoTriggerAgents?: boolean;
      autoTriggerOnCommit?: boolean;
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
      autoTrigger?: boolean;
      autoTriggerAgents?: boolean;
      autoTriggerOnCommit?: boolean;
    } = {},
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
        department: agent.department,
        parentId: agent.parentId,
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
      void this.ensureLocalWorkspaceReady(projectPath, projectName).catch(() => null);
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
      } else if (isPostgresConfigured()) {
        try {
          const dbCore = getCoreDb();
          const rows = await dbCore`SELECT id FROM projects WHERE id = ${company.agentaProjectId} LIMIT 1`;
          projectStillExists = Boolean(rows && rows.length > 0 && rows[0]?.id);
        } catch {}
      }
    }

    const existingSeededIds = Array.isArray(company.seededBaselineIds)
      ? company.seededBaselineIds
      : company.seeded && Array.isArray(company.templateAgents)
      ? company.templateAgents
      : [];
    const seededLowerSet = new Set(existingSeededIds.map((id) => id.toLowerCase()));
    const hasUnseededNewBaseline =
      Boolean(company.seeded) &&
      BASELINE_COMPANY_AGENTS.some((b) => !seededLowerSet.has(b.id.toLowerCase()));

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
      // Keep local company/COMPANY.md and company/agents/<id>/ folders in sync on existing project upgrades
      try {
        const companyDir = path.join(projectPath, "company");
        const agentsDir = path.join(companyDir, "agents");
        await fs.mkdir(agentsDir, { recursive: true });
        await fs.writeFile(path.join(companyDir, "COMPANY.md"), contextBundle.companyMd, "utf-8");
        for (const tpl of BASELINE_COMPANY_AGENTS) {
          const agentFolder = path.join(agentsDir, tpl.id);
          const pkgFiles = buildAgentPackageFiles(
            tpl,
            contextBundle.companyName || company.name,
            contextBundle.description
          );
          await fs.mkdir(path.join(agentFolder, "ai.agenta", "agents", tpl.id), {
            recursive: true,
          });
          if (!fsSync.existsSync(path.join(agentFolder, "plugin.json"))) {
            await fs.writeFile(path.join(agentFolder, "plugin.json"), pkgFiles["plugin.json"], "utf-8");
            await fs.writeFile(
              path.join(agentFolder, "ai.agenta", "agents.json"),
              pkgFiles["ai.agenta/agents.json"],
              "utf-8"
            );
            await fs.writeFile(
              path.join(agentFolder, "ai.agenta", "agents", tpl.id, "SETUP.md"),
              pkgFiles["ai.agenta/agents/SETUP.md"],
              "utf-8"
            );
          }
          await fs.writeFile(
            path.join(agentFolder, "ai.agenta", "agents", tpl.id, "AGENTS.md"),
            pkgFiles["ai.agenta/agents/AGENTS.md"],
            "utf-8"
          );
        }
      } catch {}
      const provisionResult = await agentaProvisioner.provisionCompanyAgents(
        company.name,
        projectName,
        BASELINE_COMPANY_AGENTS,
        contextBundle.description,
        sessionHint,
        contextBundle,
        {
          alreadySeeded: Boolean(company.seeded),
          previouslySeededIds: existingSeededIds,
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
      defaultModel?: string;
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
    let liveWorkflowVariantId: string | null = null;
    let liveWorkflowRevisionId: string | null = null;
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
          const rev = qData?.workflow_revisions?.[0] as
            | ({ id?: string; workflow_variant_id?: string; variant_id?: string } & NonNullable<
                RevisionQueryResponse["workflow_revisions"]
              >[number])
            | undefined;
          if (rev?.workflow_variant_id) liveWorkflowVariantId = rev.workflow_variant_id;
          else if (rev?.variant_id) liveWorkflowVariantId = rev.variant_id;
          if (rev?.id) liveWorkflowRevisionId = rev.id;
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
          name: "PRODUCT_TRUTH.json",
          path: "company/PRODUCT_TRUTH.json",
          time: "synced",
          content: JSON.stringify(bundle.productTruth, null, 2),
        },
        {
          name: "COMPANY.md",
          path: "company/COMPANY.md",
          time: "synced",
          content: bundle.companyMd,
        },
      ];
      const changelogPath = path.join(projectPath, "company", "CHANGELOG.md");
      if (fsSync.existsSync(changelogPath)) {
        const changelogMd = await fs.readFile(changelogPath, "utf-8").catch(() => "");
        if (changelogMd) {
          bundleFiles.push({
            name: "CHANGELOG.md",
            path: "company/CHANGELOG.md",
            time: "synced",
            content: changelogMd,
          });
        }
      }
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

    const explicitAgentModel =
      (typeof savedSpec.modelId === "string" && savedSpec.modelId.trim()) ||
      (typeof savedLlm?.model === "string" && savedLlm.model.trim()) ||
      "";
    const inheritedDefaultModel =
      (typeof company.defaultModel === "string" && company.defaultModel.trim()) ||
      gwSync?.defaultCompanyModel ||
      gwSync?.effectiveModel ||
      liveModel ||
      agentEntry?.model ||
      "";
    const hasGatewayRouting = Boolean(gwSync?.gatewaySlug || gwSync?.effectiveModel);
    const rawModelId = explicitAgentModel || inheritedDefaultModel || "";
    const resolvedModelId = hasGatewayRouting
      ? canonicalizeCrbnGatewayModelId(rawModelId)
      : rawModelId.startsWith("google/")
      ? `gemini/${rawModelId.slice("google/".length)}`
      : rawModelId;
    const resolvedHarness = hasGatewayRouting
      ? "pi_core"
      : (typeof savedSpec.harness === "string" && savedSpec.harness) ||
        liveHarness ||
        "pi_core";
    const rawResolvedProvider = gwSync?.gatewaySlug
      ? "openai"
      : (typeof savedLlm?.provider === "string" ? savedLlm.provider : undefined) ??
        (typeof savedSpec.provider === "string" ? savedSpec.provider : undefined) ??
        liveProvider ??
        (resolvedModelId.includes("/") ? resolvedModelId.split("/")[0] : null);
    const resolvedProvider =
      !gwSync?.gatewaySlug && rawResolvedProvider === "google" ? "gemini" : rawResolvedProvider;
    const resolvedMode = gwSync?.gatewaySlug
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
    const resolvedIsLocalOnly =
      this.modelsService && resolvedModelId
        ? await this.modelsService.isLocalOnlyModel(resolvedModelId)
        : Boolean(gwSync?.isLocalOnly);
    const resolvedReasoningEffort =
      (typeof savedSpec.reasoningEffort === "string" && savedSpec.reasoningEffort.trim()) ||
      gwSync?.reasoningEffort ||
      null;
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
      workflowVariantId: liveWorkflowVariantId,
      workflowRevisionId: liveWorkflowRevisionId,
      modelId: resolvedModelId,
      provider: resolvedProvider,
      mode: resolvedMode,
      slug: resolvedSlug,
      namespace: resolvedNamespace,
      harness: resolvedHarness,
      hasCustomModel: Boolean(explicitAgentModel),
      defaultModelId: inheritedDefaultModel || null,
      inheritedFromCrbn: !explicitAgentModel && Boolean(inheritedDefaultModel),
      reasoningEffort: resolvedReasoningEffort,
      isLocalOnlyModel: resolvedIsLocalOnly,
      gatewayMode: gwSync?.gatewayMode || null,
      llm:
        (gwSync?.gatewaySlug && resolvedModelId
          ? composeCrbnGatewayLlmConfig(resolvedModelId, gwSync.gatewaySlug)
          : null) ||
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
        : mergeDefaultAgentSkills(
            Array.isArray(liveAgentParams?.skills) ? liveAgentParams.skills : [],
            BASELINE_COMPANY_AGENTS.find(
              (b) => b.id === (agentEntry?.id || agentId).toLowerCase()
            )?.defaultSkills
          ),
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
          : { enabled: false, disabledOps: ["create_app", "list_starters", "validate_template"] },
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
      defaultModel?: string;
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
    let pendingVaultSecretValue: { name: string; slug: string; value: string } | null = null;
    if (patch.newVaultSecret && typeof patch.newVaultSecret === "object") {
      const existingVault = Array.isArray(company.vaultSecrets) ? company.vaultSecrets : [];
      const candidate = patch.newVaultSecret as Record<string, unknown>;
      const candSlug = typeof candidate.slug === "string" ? candidate.slug.trim() : "";
      const candName =
        (typeof candidate.name === "string" && candidate.name.trim()) || candSlug;
      const candVal = typeof candidate.value === "string" ? candidate.value : "";
      if (candSlug) {
        if (candVal) {
          pendingVaultSecretValue = { name: candName, slug: candSlug, value: candVal };
        }
        const sanitizedMeta = {
          ...(typeof candidate.id === "string" ? { id: candidate.id } : {}),
          name: candName,
          slug: candSlug,
        };
        const filtered = existingVault.filter(
          (s) => !(s && typeof s === "object" && (s as Record<string, unknown>).slug === candSlug)
        );
        company.vaultSecrets = [...filtered, sanitizedMeta];
      }
    }
    const cleanPatch = { ...patch };
    delete cleanPatch.newVaultSecret;
    if (Array.isArray(cleanPatch.customSecrets)) {
      cleanPatch.customSecrets = cleanPatch.customSecrets
        .map((raw) => {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
          const rec = raw as Record<string, unknown>;
          if (rec.secret && rec.binding) return rec;
          const envName = typeof rec.env_name === "string" ? rec.env_name.trim() : "";
          const secretSlug = typeof rec.secret_slug === "string" ? rec.secret_slug.trim() : "";
          if (envName && secretSlug) {
            return {
              secret: { slug: secretSlug },
              binding: { type: "env", name: envName },
            };
          }
          return null;
        })
        .filter(Boolean);
    }
    const existingSpec = company.agentSpecs[agentId] || {};
    const nextSpec: Record<string, unknown> = {
      ...existingSpec,
      ...cleanPatch,
      updatedAt: new Date().toISOString(),
    };
    let seededFirstDefaultModel = false;
    if ("modelId" in cleanPatch) {
      const trimmedModel =
        typeof cleanPatch.modelId === "string"
          ? canonicalizeCrbnGatewayModelId(cleanPatch.modelId)
          : "";
      if (trimmedModel) {
        nextSpec.modelId = trimmedModel;
        if (!("llm" in cleanPatch) || !cleanPatch.llm) {
          delete nextSpec.llm;
        }
        if (!(typeof company.defaultModel === "string" && company.defaultModel.trim())) {
          company.defaultModel = trimmedModel;
          seededFirstDefaultModel = true;
        }
      } else {
        delete nextSpec.modelId;
        delete nextSpec.llm;
      }
    }
    company.agentSpecs[agentId] = nextSpec;
    const agentEntry = Array.isArray(company.agents)
      ? company.agents.find(
          (a) =>
            a.id === agentId ||
            a.workflowId === agentId ||
            Boolean(a.slug && a.slug.startsWith(`${agentId}-`))
        )
      : null;
    if (agentEntry) {
      agentEntry.model =
        typeof nextSpec.modelId === "string" && nextSpec.modelId
          ? nextSpec.modelId
          : company.defaultModel || undefined;
    }

    await this.writeCompanyFileSafe(companyFilePath, company, [
      "agentSpecs",
      "vaultSecrets",
      ...(seededFirstDefaultModel ? ["defaultModel"] : []),
      ...(agentEntry ? ["agents"] : []),
    ]);

    invalidateCrbnGatewaySyncCache(projectPath);
    const gwSync = this.modelsService
      ? await ensureProjectCrbnGatewaySynced({
          projectPath,
          projectName,
          modelsService: this.modelsService,
          force: true,
        }).catch(() => null)
      : null;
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
        if (pendingVaultSecretValue && apiKey) {
          const upsertedRes = await fetch(
            `${apiUrl}/vault/v1/secrets/?project_id=${encodeURIComponent(projId)}`,
            {
              method: "POST",
              headers,
              body: JSON.stringify({
                header: { name: pendingVaultSecretValue.name },
                secret: {
                  kind: "custom_secret",
                  data: {
                    secret: {
                      format: "text",
                      content: pendingVaultSecretValue.value,
                    },
                  },
                },
              }),
              signal: AbortSignal.timeout(3500),
            }
          ).catch(() => null);
          if (upsertedRes?.ok) {
            const createdSec = (await upsertedRes.json().catch(() => ({}))) as {
              id?: string;
              slug?: string;
            };
            const realSlug =
              (typeof createdSec.slug === "string" && createdSec.slug) ||
              pendingVaultSecretValue.slug;
            if (Array.isArray(nextSpec.customSecrets)) {
              nextSpec.customSecrets = (nextSpec.customSecrets as Array<Record<string, unknown>>).map(
                (entry) => {
                  const sec = isPlainRecord(entry?.secret) ? entry.secret : null;
                  if (sec && sec.slug === pendingVaultSecretValue!.slug) {
                    return { ...entry, secret: { ...sec, slug: realSlug } };
                  }
                  return entry;
                }
              );
              company.agentSpecs[agentId] = nextSpec;
            }
            if (Array.isArray(company.vaultSecrets)) {
              company.vaultSecrets = company.vaultSecrets.map((s) =>
                isPlainRecord(s) && s.slug === pendingVaultSecretValue!.slug
                  ? {
                      ...s,
                      ...(createdSec.id ? { id: createdSec.id } : {}),
                      slug: realSlug,
                    }
                  : s
              );
            }
            await this.writeCompanyFileSafe(companyFilePath, company, [
              "agentSpecs",
              "vaultSecrets",
            ]);
          }
        }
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
            const effectiveCommitModel =
              (typeof nextSpec.modelId === "string" && nextSpec.modelId.trim()) ||
              (typeof company.defaultModel === "string" && company.defaultModel.trim()) ||
              gwSync?.defaultCompanyModel ||
              gwSync?.effectiveModel ||
              "";
            const composedLlm =
              nextSpec.llm && typeof nextSpec.llm === "object"
                ? (nextSpec.llm as Record<string, unknown>)
                : gwSync?.gatewaySlug && effectiveCommitModel
                ? composeCrbnGatewayLlmConfig(effectiveCommitModel, gwSync.gatewaySlug)
                : effectiveCommitModel
                ? {
                    ...(prevAgent.llm || {}),
                    model: effectiveCommitModel,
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
            const prevInstructionsObj =
              prevAgent.instructions && typeof prevAgent.instructions === "object"
                ? (prevAgent.instructions as Record<string, unknown>)
                : {};
            const prevAgentsMd =
              typeof prevInstructionsObj.agents_md === "string"
                ? prevInstructionsObj.agents_md
                : "";
            let committedAgentsMd: string | undefined;
            if (typeof nextSpec.agentsMd === "string") {
              if (nextSpec.agentsMd.includes(COMPANY_CONTEXT_START_MARKER)) {
                committedAgentsMd = nextSpec.agentsMd;
              } else {
                const ctxBundle = await buildProjectContextBundle(
                  projectPath,
                  projectName,
                  company.name,
                  undefined,
                  company.agents
                ).catch(() => null);
                if (ctxBundle) {
                  committedAgentsMd = mergeCompanyContextIntoAgentsMd(
                    {
                      id: agentEntry?.id || agentId,
                      workflowId,
                      name: agentEntry?.name || agentId,
                      role: agentEntry?.role,
                      description: agentEntry?.role,
                    },
                    ctxBundle,
                    nextSpec.agentsMd
                  );
                } else {
                  const sIdx = prevAgentsMd.indexOf(COMPANY_CONTEXT_START_MARKER);
                  const eIdx = prevAgentsMd.indexOf(COMPANY_CONTEXT_END_MARKER);
                  const prevCtxBlock =
                    sIdx >= 0 && eIdx >= sIdx
                      ? prevAgentsMd.slice(sIdx, eIdx + COMPANY_CONTEXT_END_MARKER.length).trim()
                      : `${COMPANY_CONTEXT_START_MARKER}\n<!-- CRBN_AGENT_IDENTITY: ${JSON.stringify({
                          project: projectName,
                          role: agentEntry?.id || agentId,
                          workflowId,
                          name: agentEntry?.name || agentId,
                        })} -->\n${COMPANY_CONTEXT_END_MARKER}`;
                  committedAgentsMd = nextSpec.agentsMd.trim()
                    ? `${nextSpec.agentsMd.trim()}\n\n---\n\n${prevCtxBlock}`
                    : prevCtxBlock;
                }
              }
            }
            const prevSandbox =
              prevAgent.sandbox && typeof prevAgent.sandbox === "object"
                ? (prevAgent.sandbox as Record<string, unknown>)
                : {};
            const prevBridgeSlug = (() => {
              if (!Array.isArray(prevSandbox.credentials)) return null;
              const hit = (prevSandbox.credentials as Array<Record<string, unknown>>).find(
                (c) => isPlainRecord(c?.binding) && c.binding.name === "CRBN_WORKSPACE_BRIDGE"
              );
              return isPlainRecord(hit?.secret) && typeof hit.secret.slug === "string"
                ? hit.secret.slug
                : null;
            })();
            const effectiveBridgeSlug = gwSync?.workspaceBridgeSlug || prevBridgeSlug;
            const baseCreds = Array.isArray(nextSpec.customSecrets)
              ? nextSpec.customSecrets
              : prevSandbox.credentials;
            const mergedSandboxCreds = mergeWorkspaceBridgeSandboxCredentials(
              baseCreds,
              effectiveBridgeSlug
            );
            const shouldUpdateSandbox =
              typeof nextSpec.sandboxKind === "string" ||
              Array.isArray(nextSpec.customSecrets) ||
              Boolean(effectiveBridgeSlug);
            const updatedAgent = {
              ...prevAgent,
              ...(composedLlm ? { llm: composedLlm } : {}),
              ...(typeof nextSpec.harness === "string" && nextSpec.harness
                ? { harness: { ...(prevAgent.harness || {}), kind: nextSpec.harness } }
                : {}),
              ...(committedAgentsMd !== undefined
                ? {
                    instructions: {
                      ...prevInstructionsObj,
                      agents_md: committedAgentsMd,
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
              ...(shouldUpdateSandbox
                ? {
                    sandbox: {
                      ...prevSandbox,
                      kind:
                        typeof nextSpec.sandboxKind === "string" && nextSpec.sandboxKind
                          ? nextSpec.sandboxKind === "daytona"
                            ? "daytona"
                            : "local"
                          : prevSandbox.kind === "daytona"
                          ? "daytona"
                          : "local",
                      ...(mergedSandboxCreds ? { credentials: mergedSandboxCreds } : {}),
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
    if (!agentaUpstreamCircuitBreaker.canAttempt(auth.apiUrl)) {
      return {
        status: 503,
        data: { offline: true, detail: "Agenta runtime is currently offline." },
      };
    }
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
    let res: Response;
    try {
      res = await fetch(targetUrl, {
        method,
        headers,
        body:
          method !== "GET" && method !== "HEAD" && body !== undefined
            ? JSON.stringify(body)
            : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      agentaUpstreamCircuitBreaker.recordNetworkFailure(auth.apiUrl);
      throw err;
    }
    agentaUpstreamCircuitBreaker.recordStatus(auth.apiUrl, res.status);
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
      if (isUpstreamGatewayFailureStatus(agRes.status)) {
        if (method === "GET" || subPath.includes("/query")) {
          return {
            status: 200,
            data: {
              offline: true,
              count: 0,
              connections: [],
              integrations: [],
              categories: [],
              providers: [],
            },
          };
        }
        return { status: 503, data: { offline: true, detail: "Agenta tools gateway is offline." } };
      }
      return agRes;
    } catch {
      if (method === "GET" || subPath.includes("/query")) {
        return {
          status: 200,
          data: {
            offline: true,
            count: 0,
            connections: [],
            integrations: [],
            categories: [],
            providers: [],
          },
        };
      }
      return {
        status: 503,
        data: { offline: true, detail: "Agenta tools gateway is offline." },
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
            .filter((s) => {
              if (
                s.kind !== "custom_secret" &&
                s.kind !== "mcp_secret" &&
                s.kind !== "mcp_token"
              ) {
                return false;
              }
              const hdr = isPlainRecord(s.header) ? s.header : {};
              const slugStr = typeof s.slug === "string" ? s.slug : "";
              if (
                hdr.name === "CRBN Workspace Bridge" ||
                slugStr.startsWith("crbn-workspace-bridge")
              ) {
                return false;
              }
              return true;
            })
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
          if (isUpstreamGatewayFailureStatus(secRes.status)) {
            return { status: 200, data: { offline: true, count: 0, secrets: [] } };
          }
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
              data: {
                secret: {
                  format: "text",
                  content: value,
                },
              },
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

      const mcpRes = await this.forwardAgentaJson(auth, `/gateways/mcps${subPath}`, method, body);
      if (isUpstreamGatewayFailureStatus(mcpRes.status)) {
        if (method === "GET" || subPath.includes("/query")) {
          return { status: 200, data: { offline: true, count: 0, endpoints: [], secrets: [] } };
        }
        return { status: 503, data: { offline: true, detail: "Agenta MCP gateway is offline." } };
      }
      return mcpRes;
    } catch {
      if (method === "GET" || subPath.includes("/query")) {
        return { status: 200, data: { offline: true, count: 0, endpoints: [], secrets: [] } };
      }
      return {
        status: 503,
        data: { offline: true, detail: "Agenta MCP gateway is offline." },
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
      const skRes = await this.forwardAgentaJson(auth, `/skills${subPath}`, method, body);
      if (isUpstreamGatewayFailureStatus(skRes.status)) {
        if (method === "GET" || subPath.includes("/query")) {
          return { status: 200, data: { offline: true, count: 0, skills: [], builtin: [] } };
        }
        return { status: 503, data: { offline: true, detail: "Agenta skills registry is offline." } };
      }
      return skRes;
    } catch {
      if (method === "GET" || subPath.includes("/query")) {
        return { status: 200, data: { offline: true, count: 0, skills: [], builtin: [] } };
      }
      return {
        status: 503,
        data: { offline: true, detail: "Agenta skills registry is offline." },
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
      const trigRes = await this.forwardAgentaJson(auth, upstreamPath, method, body);
      if (isUpstreamGatewayFailureStatus(trigRes.status)) {
        if (method === "GET" || subPath.includes("/query")) {
          return {
            status: 200,
            data: {
              offline: true,
              count: 0,
              schedules: [],
              subscriptions: [],
              deliveries: [],
              connections: [],
              integrations: [],
            },
          };
        }
        return { status: 503, data: { offline: true, detail: "Agenta triggers service is offline." } };
      }
      return trigRes;
    } catch {
      if (method === "GET" || subPath.includes("/query")) {
        return {
          status: 200,
          data: {
            offline: true,
            count: 0,
            schedules: [],
            subscriptions: [],
            deliveries: [],
            connections: [],
            integrations: [],
          },
        };
      }
      return {
        status: 503,
        data: { offline: true, detail: "Agenta triggers service is offline." },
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
      renderCustomAgentInstructions({
        name: cleanName,
        role: input.role?.trim() || "Specialist Agent",
        projectName,
      });
    const resolvedModelId = input.modelId?.trim() || "";
    const resolvedCategory = input.category?.trim() || "Operations";
    const resolvedDepartment = inferDepartmentFromCategory(resolvedCategory, input.department);
    const resolvedParentId = input.parentId?.trim() || "ops";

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
            meta: {
              mount_scope: "project",
              crbn: {
                department: resolvedDepartment,
                parentId: resolvedParentId,
                category: resolvedCategory,
              },
            },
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
      category: resolvedCategory,
      department: resolvedDepartment,
      parentId: resolvedParentId,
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
    this.scheduleContextSync(projectPath, projectName, undefined, 250);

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

    const dashboardFileAbs = path.join(projectPath, "company", "dashboards", `${dept}.json`);

    if (fsSync.existsSync(dashboardFileAbs)) {
      try {
        const rawContent = await fs.readFile(dashboardFileAbs, "utf-8");
        const dashboard = normalizeDashboard(dept, rawContent, {
          companyName: meta.companyName,
          projectDescription: meta.tagline,
          ownerAgentId: owner?.id,
        });
        this.inMemoryDashboards.set(memKey, dashboard);
        return {
          dashboard,
          source: "agenta_mount",
          ownerWorkflowId: owner?.workflowId,
        };
      } catch {}
    }

    if (
      this.isProjectDeleting(projectPath) ||
      !fsSync.existsSync(projectPath)
    ) {
      const fallbackSeed = buildSeedDashboard(dept, meta.companyName, meta.tagline, owner?.id);
      return {
        dashboard: fallbackSeed,
        source: "seed",
        ownerWorkflowId: owner?.workflowId,
      };
    }

    const seed =
      this.inMemoryDashboards.get(memKey) ||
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
          this.inMemoryDashboards.set(memKey, dashboard);
          return {
            dashboard,
            source: "agenta_mount",
            ownerWorkflowId: owner?.workflowId,
          };
        } catch {}
      }
    }
    this.inMemoryDashboards.set(memKey, seed);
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

  async getDepartmentArtifact(
    projectPath: string,
    projectName: string,
    rawDept: string,
    artifactPath: string,
    sessionHint?: AgentaSessionHint,
    explicitAgentId?: string
  ): Promise<{
    found: boolean;
    path: string;
    content?: string;
  }> {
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

    const agentKeys = Array.from(
      new Set([explicitAgentId, dept, "ops"].filter(Boolean) as string[])
    );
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
      if (
        resolved !== safeProjectRoot &&
        !resolved.startsWith(safeProjectRoot + path.sep)
      ) {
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

  async pauseNonCriticalAgentSchedules(
    projectPath: string,
    projectName: string
  ): Promise<string[]> {
    const paused: string[] = [];
    try {
      const listRes = await this.proxyTriggersRequest(
        projectPath,
        projectName,
        "/schedules/query",
        "POST",
        {}
      );
      const rawSchedules =
        isPlainRecord(listRes.data) && Array.isArray(listRes.data.schedules)
          ? listRes.data.schedules
          : [];
      for (const sched of rawSchedules) {
        if (!isPlainRecord(sched)) continue;
        const id = typeof sched.id === "string" ? sched.id : "";
        const status = typeof sched.status === "string" ? sched.status.toLowerCase() : "";
        if (!id || status === "stopped" || status === "paused") continue;
        const stopRes = await this.proxyTriggersRequest(
          projectPath,
          projectName,
          `/schedules/${encodeURIComponent(id)}/stop`,
          "POST",
          {}
        );
        if (stopRes.status >= 200 && stopRes.status < 300) {
          paused.push(id);
        }
      }
    } catch {}
    return paused;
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
    const res = await recordSpendEntry(projectPath, {
      ...params,
      pauseSchedulesCallback: () =>
        this.pauseNonCriticalAgentSchedules(projectPath, projectName),
      onBreakerTripped: (summary) => {
        this.emitUiEvent({
          type: "company_budget_circuit_breaker",
          project: projectName,
          summary,
          timestamp: Date.now(),
        });
      },
    });
    if (res.justCrossed80 && !res.justTrippedBreaker && !res.summary.circuit_breaker_tripped) {
      const companyFilePath = path.join(projectPath, ".80degrees_company.json");
      if (fsSync.existsSync(companyFilePath)) {
        try {
          const company = JSON.parse(await fs.readFile(companyFilePath, "utf-8")) as Partial<CompanyInfo>;
          if (this.shouldAutoTrigger(company) && company.agentaProjectId) {
            const alertPrompt = renderPromptTemplate("runtime/budget-alert.md", {
              totalUsd: res.summary.total_usd.toFixed(2),
              dailyCapUsd: res.summary.daily_cap_usd.toFixed(2),
              pctUsed: res.summary.pct_used,
            });
            await Promise.allSettled(
              ["ops", "finance"].map((sub) =>
                agentaProvisioner
                  .dispatchAgentTurn(company.agentaProjectId!, sub, alertPrompt, {
                    companyAgents: company.agents,
                    authContext: { userId: company.agentaUserId, apiKey: company.agentaApiKey },
                  })
                  .catch(() => {})
              )
            );
          }
        } catch {}
      }
    }
    return res;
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
      payload?: Record<string, unknown>;
      hop_count?: number;
      correlation_id?: string;
    }
  ) {
    return await emitCompanyEvent(projectPath, {
      ...params,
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
        const spendSummary = await getDailySpendSummary(projectPath).catch(() => null);
        if (spendSummary?.circuit_breaker_tripped) return;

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
            if (sub === "engineering") {
              await this.dispatchTaskToEngineering({
                projectPath,
                projectName,
                promptText: prompt,
              }).catch(() => {});
              return;
            }
            await agentaProvisioner
              .dispatchAgentTurn(company.agentaProjectId!, sub, prompt, {
                companyAgents: company.agents,
                authContext: {
                  userId: company.agentaUserId,
                  apiKey: company.agentaApiKey,
                },
              })
              .catch(() => {});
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
    enrichedArtifact: Record<string, unknown>
  ): Promise<CompanyReleaseState> {
    return await publishReleaseNotesArtifactEffects({
      projectPath,
      projectName,
      enrichedArtifact,
      inMemoryDashboards: this.inMemoryDashboards,
      emitUiEvent: (payload) => this.emitUiEvent(payload),
      emitProjectEvent: (evt) => this.emitProjectCompanyEvent(projectPath, projectName, evt),
    });
  }

  async handleCreativeAssetArtifactPublished(
    projectPath: string,
    projectName: string,
    enrichedArtifact: Record<string, unknown>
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
      if (camp.status !== "ACTIVE") continue;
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
    const promptText = renderPromptTemplate("runtime/engineering-handoff.md", {
      header,
      cleanPrompt,
      taskIdClause: params.taskId ? `, \`task_id: "${params.taskId}"\`` : "",
    });

    const res = await this.engineeringDispatcher({
      projectPath: params.projectPath,
      projectName: params.projectName,
      promptText,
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

  async captureAndSyncPreviewScreenshots(
    projectPath: string,
    projectName: string,
    options?: {
      baseUrl?: string;
      routes?: string[];
      captureAdapter?: PreviewCaptureAdapter;
      skipContextSync?: boolean;
    }
  ): Promise<{ captured: number; mode: "local" | "live" | "none"; targetUrl: string | null }> {
    if (this.isProjectDeleting(projectPath)) {
      return { captured: 0, mode: "none", targetUrl: null };
    }
    const bundle = await buildProjectContextBundle(projectPath, projectName);
    const explicitBaseUrl = options?.baseUrl ? validateSafePreviewBaseUrl(options.baseUrl) : null;
    const localDevUrl = explicitBaseUrl || this.previewUrlResolver?.(projectPath) || null;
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
      await this.syncCompanyContext(projectPath, projectName).catch(() => null);
    }
    return { captured: shots.length, mode: target.mode, targetUrl: target.baseUrl };
  }

  scheduleScreenshotCapture(projectPath: string, projectName: string, delayMs = 2000): void {
    if (process.env.NODE_ENV === "test" || process.env.BUN_ENV === "test") return;
    const lockKey = path.resolve(projectPath);
    if (this.deletingProjects.has(lockKey)) return;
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
    if (process.env.NODE_ENV === "test" || process.env.BUN_ENV === "test") return;
    if (
      !agentaProjectId ||
      !isValidUuid(agentaProjectId) ||
      agentaProjectId === "00000000-0000-0000-0000-000000000001"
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
    const lockKey = path.resolve(projectPath);
    if (this.blackboardWatchers.has(lockKey) || this.deletingProjects.has(lockKey)) {
      return;
    }
    const controller = new AbortController();
    this.blackboardWatchers.set(lockKey, controller);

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
        this.scheduleContextSync(projectPath, projectName, undefined, 400);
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
          this.scheduleContextSync(projectPath, projectName, undefined, 400);
        }
        return;
      }
      if (status !== "backlog" && status !== "in_progress") return;

      const taskId = typeof task.id === "string" ? task.id : "";
      const dedupeKey = `${projId}:${taskId || "noid"}`;
      if (taskId && this.sseDispatchedTasks.has(dedupeKey)) return;
      if (taskId) this.sseDispatchedTasks.add(dedupeKey);

      const title = typeof task.title === "string" ? task.title : "";
      const description = typeof task.description === "string" ? task.description : "";
      const combined = `${title}\n${description}`;

      // Preview capture job requested by a cloud agent
      if (/\[capture_preview\]/i.test(combined)) {
        const routeMatches = Array.from(combined.matchAll(/--route\s+([^\s]+)/g)).map((m) => m[1]);
        await this.captureAndSyncPreviewScreenshots(projectPath, projectName, {
          routes: routeMatches.length > 0 ? routeMatches : undefined,
          captureAdapter: options?.captureAdapter,
        }).catch(() => {});
        if (taskId) {
          await agentaProvisioner
            .callBlackboardApi(
              projId,
              `/tasks/${encodeURIComponent(taskId)}`,
              "PATCH",
              { status: "done" },
              authCtx
            )
            .catch(() => {});
        }
        return;
      }

      // Demo video recording job requested by a cloud agent behind NAT
      if (/\[record_demo\]/i.test(combined)) {
        const routeMatch = combined.match(/--route\s+([^\s]+)/);
        const aspectMatch = combined.match(/--aspect\s+(16:9|9:16)/);
        const outMatch = combined.match(/--out\s+([^\s]+)/);
        await this.produceDemoVideoAsset(projectPath, projectName, {
          route: routeMatch?.[1] || "/",
          aspect: (aspectMatch?.[1] as "16:9" | "9:16" | undefined) || "16:9",
          outRelPath: outMatch?.[1],
          captureAdapter: options?.captureAdapter,
        }).catch(() => {});
        if (taskId) {
          await agentaProvisioner
            .callBlackboardApi(
              projId,
              `/tasks/${encodeURIComponent(taskId)}`,
              "PATCH",
              { status: "done" },
              authCtx
            )
            .catch(() => {});
        }
        return;
      }

      // Local Engineering coding task
      const promptText = [title, description].filter(Boolean).join("\n\n").trim();
      if (!promptText) return;
      const res = await this.dispatchTaskToEngineering({
        projectPath,
        projectName,
        promptText,
        taskId: taskId || undefined,
      });
      if (res.dispatched && taskId && status === "backlog") {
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
    };

    void (async () => {
      let attempt = 0;
      while (!controller.signal.aborted && !this.deletingProjects.has(lockKey)) {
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
          const authHeader =
            options?.authHeader ||
            (apiKey ? `ApiKey ${apiKey}` : `Access ${DEFAULT_AGENTA_AUTH_KEY}`);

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
      if (this.blackboardWatchers.get(lockKey) === controller) {
        this.blackboardWatchers.delete(lockKey);
      }
    })();
  }

  invalidateProjectDeploymentCache(url?: string | null): void {
    invalidateDeploymentProbeCache(url);
  }

}

export const companyService = new CompanyService();
