import { signWorkspaceAgentIdentity } from "./workspace-identity-auth";
import * as crypto from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ModelsService } from "../models-service";
import { renderCustomAgentInstructions } from "../prompts/loader";
import { forwardAgentaJson, type AgentaServiceAuth } from "./company-agenta-proxies";
import type { CompanyAgentSummary } from "./company-service";
import { mergeDefaultAgentSkills } from "./company-skills";
import {
  resolveAgentAllowedDomainTools,
  WORKSPACE_TOOLS_CATALOG,
} from "./company-tools-domain";
import {
  canonicalizeCrbnGatewayModelId,
  composeCrbnGatewayLlmConfig,
  ensureProjectCrbnGatewaySynced,
  invalidateCrbnGatewaySyncCache,
  mergeWorkspaceBridgeSandboxCredentials,
} from "./crbn-gateway-sync";
import {
  buildProjectContextBundle,
  COMPANY_CONTEXT_END_MARKER,
  COMPANY_CONTEXT_START_MARKER,
  mergeCompanyContextIntoAgentsMd,
  type ProjectContextBundle,
} from "./project-context";
import {
  BASELINE_COMPANY_AGENTS,
  inferDepartmentFromCategory,
  isValidUuid,
  LOCAL_ENGINEERING_UUID,
  resolveAgentMetadata,
} from "./templates";
import { isSyntheticTestId } from "./company-runtime-config";

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

export async function getCompanyAgentSpec(params: {
  projectPath: string;
  projectName: string;
  agentId: string;
  modelsService?: ModelsService;
}): Promise<Record<string, unknown>> {
  const { projectPath, projectName, agentId, modelsService } = params;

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
    name?: string;
    tagline?: string;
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
      message?: string;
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
  let liveRevisionMessage = "";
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
        if (typeof rev?.message === "string") liveRevisionMessage = rev.message.trim();
        if (rev?.data?.parameters?.agent) {
          liveAgentParams = rev.data.parameters.agent;
        }
      }
    } catch {}
  }

  let bundleFiles: Array<{ name: string; path: string; time: string; content: string }> = [];
  let resolvedBundle: ProjectContextBundle | null = null;
  try {
    const bundle = await buildProjectContextBundle(
      projectPath,
      projectName,
      company.name,
      company.tagline,
      company.agents
    );
    resolvedBundle = bundle;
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
    typeof liveAgentParams?.sandbox?.kind === "string" ? liveAgentParams.sandbox.kind : undefined;

  const gwSync = modelsService
    ? await ensureProjectCrbnGatewaySynced({
        projectPath,
        projectName,
        modelsService,
      }).catch(() => null)
    : null;

  const savedLlm =
    savedSpec.llm && typeof savedSpec.llm === "object" ? (savedSpec.llm as AgentLlmRef) : null;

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
    : (typeof savedSpec.harness === "string" && savedSpec.harness) || liveHarness || "pi_core";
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
    modelsService && resolvedModelId
      ? await modelsService.isLocalOnlyModel(resolvedModelId)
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
  const preferLiveAgentaRevision = Boolean(
    liveAgentParams &&
      liveWorkflowRevisionId &&
      savedSpec.syncedRevisionId !== liveWorkflowRevisionId
  );
  const resolvedPolicy = preferLiveAgentaRevision
    ? (isAllowedPolicy(livePolicy) ? livePolicy : undefined) ||
      (typeof savedSpec.permissionPolicy === "string" && isAllowedPolicy(savedSpec.permissionPolicy)
        ? savedSpec.permissionPolicy
        : undefined) ||
      (isAllowedPolicy(savedRunnerDefault) ? savedRunnerDefault : undefined) ||
      "allow"
    : (typeof savedSpec.permissionPolicy === "string" && isAllowedPolicy(savedSpec.permissionPolicy)
        ? savedSpec.permissionPolicy
        : undefined) ||
      (isAllowedPolicy(savedRunnerDefault) ? savedRunnerDefault : undefined) ||
      (isAllowedPolicy(livePolicy) ? livePolicy : undefined) ||
      "allow";
  const hasConfiguredTools =
    Array.isArray(savedSpec.tools) || Array.isArray(liveAgentParams?.tools);
  const resolvedTools =
    preferLiveAgentaRevision && Array.isArray(liveAgentParams?.tools)
      ? liveAgentParams.tools
      : Array.isArray(savedSpec.tools)
      ? savedSpec.tools
      : Array.isArray(liveAgentParams?.tools)
      ? liveAgentParams.tools
      : [];
  const derivedRefSlugs = resolvedTools
    .filter(
      (t): t is Record<string, unknown> =>
        Boolean(
          t &&
            typeof t === "object" &&
            !Array.isArray(t) &&
            (t as Record<string, unknown>).type === "reference"
        )
    )
    .map((t) => (typeof t.slug === "string" ? t.slug.trim() : ""))
    .filter(Boolean);
  const resolvedSubagents =
    preferLiveAgentaRevision && hasConfiguredTools
      ? derivedRefSlugs
      : Array.isArray(savedSpec.subagents)
      ? savedSpec.subagents
      : hasConfiguredTools
      ? derivedRefSlugs
      : null;
  const canonicalRoleKey = (agentEntry?.id || agentId).trim().toLowerCase();
  const isBaselineRole = BASELINE_COMPANY_AGENTS.some((b) => b.id === canonicalRoleKey);
  const isSystemManagedRevision =
    !liveRevisionMessage ||
    liveRevisionMessage === "Initial commit" ||
    liveRevisionMessage === "Configure company instructions" ||
    liveRevisionMessage === "Configure company instructions and model connection" ||
    liveRevisionMessage === "Baseline company agent setup" ||
    liveRevisionMessage === "Company baseline configuration" ||
    liveRevisionMessage === "Baseline configuration" ||
    liveRevisionMessage.startsWith("Attach shared ") ||
    liveRevisionMessage.startsWith("Remove shared ") ||
    liveRevisionMessage.startsWith("Sync ") ||
    liveRevisionMessage.startsWith("Load template") ||
    liveRevisionMessage.startsWith("Loaded from template");

  const resolvedSkillsValue = (() => {
    const baselineSkills = BASELINE_COMPANY_AGENTS.find(
      (b) => b.id === canonicalRoleKey
    )?.defaultSkills;
    return preferLiveAgentaRevision && Array.isArray(liveAgentParams?.skills)
      ? Array.isArray(savedSpec.skills)
        ? liveAgentParams.skills
        : mergeDefaultAgentSkills(liveAgentParams.skills, baselineSkills)
      : Array.isArray(savedSpec.skills)
      ? savedSpec.skills
      : mergeDefaultAgentSkills(
          Array.isArray(liveAgentParams?.skills) ? liveAgentParams.skills : [],
          baselineSkills
        );
  })();

  const resolvedWorkspaceToolsValue = resolveAgentAllowedDomainTools(
    agentEntry?.id || agentId,
    savedSpec.workspaceTools,
    preferLiveAgentaRevision && Array.isArray(liveAgentParams?.skills)
      ? liveAgentParams.skills
      : Array.isArray(savedSpec.skills)
      ? savedSpec.skills
      : liveAgentParams?.skills
  );

  const baselineTplForRole = BASELINE_COMPANY_AGENTS.find((b) => b.id === canonicalRoleKey);
  const baselineRoleAgentsMd = baselineTplForRole
    ? baselineTplForRole
        .instructionsPrompt(
          resolvedBundle?.companyName || company.name || projectName,
          resolvedBundle?.description
        )
        .trim()
    : null;

  const strippedAgentsMd = (() => {
    const rawSaved = typeof savedSpec.agentsMd === "string" ? savedSpec.agentsMd.trim() : "";
    const isLegacyFallbackStub =
      rawSaved.includes(".tools/bin/blackboard") ||
      (rawSaved.includes("## Role & Mission") && rawSaved.includes("## Starter Workflows"));
    const hasExplicitSavedMd = rawSaved.length > 0 && !isLegacyFallbackStub;
    if (!hasExplicitSavedMd && isBaselineRole && isSystemManagedRevision) {
      return null;
    }
    if (isLegacyFallbackStub && isBaselineRole) {
      return null;
    }
    const raw = preferLiveAgentaRevision
      ? liveAgentsMd ??
        (typeof savedSpec.agentsMd === "string" ? savedSpec.agentsMd : undefined) ??
        null
      : (typeof savedSpec.agentsMd === "string" ? savedSpec.agentsMd : undefined) ??
        liveAgentsMd ??
        null;
    if (typeof raw !== "string") return null;
    let cleaned = raw.trim();
    if (
      cleaned.includes(COMPANY_CONTEXT_START_MARKER) &&
      cleaned.includes(COMPANY_CONTEXT_END_MARKER)
    ) {
      const sIdx = cleaned.indexOf(COMPANY_CONTEXT_START_MARKER);
      const eIdx = cleaned.indexOf(COMPANY_CONTEXT_END_MARKER) + COMPANY_CONTEXT_END_MARKER.length;
      cleaned = (cleaned.slice(0, sIdx) + cleaned.slice(eIdx))
        .replace(/^(?:\s*---\s*)+/, "")
        .trim();
    }
    return cleaned || null;
  })();

  const fullBuiltAgentsMd = resolvedBundle
    ? mergeCompanyContextIntoAgentsMd(
        {
          id: agentEntry?.id || agentId,
          workflowId: workflowId || "",
          name: agentEntry?.name || agentId,
          role: agentEntry?.role,
          description: agentEntry?.role,
        },
        resolvedBundle,
        strippedAgentsMd || undefined,
        undefined,
        resolvedWorkspaceToolsValue
      )
    : null;

  const builtContextBlock = (() => {
    if (!fullBuiltAgentsMd) return null;
    const sIdx = fullBuiltAgentsMd.indexOf(COMPANY_CONTEXT_START_MARKER);
    if (sIdx < 0) return null;
    const eIdx = fullBuiltAgentsMd.indexOf(COMPANY_CONTEXT_END_MARKER);
    if (eIdx < sIdx) return null;
    return fullBuiltAgentsMd.slice(sIdx, eIdx + COMPANY_CONTEXT_END_MARKER.length).trim();
  })();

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
    defaultAgentsMd: baselineRoleAgentsMd,
    agentsMd: strippedAgentsMd ?? baselineRoleAgentsMd ?? null,
    fullBuiltAgentsMd,
    builtContextBlock,
    hasConfiguredTools,
    tools: resolvedTools,
    integrations: preferLiveAgentaRevision
      ? resolvedTools
      : Array.isArray(savedSpec.integrations)
      ? savedSpec.integrations
      : [],
    subagents: resolvedSubagents,
    mcpServers:
      preferLiveAgentaRevision && Array.isArray(liveAgentParams?.mcps)
        ? liveAgentParams.mcps
        : Array.isArray(savedSpec.mcpServers)
        ? savedSpec.mcpServers
        : Array.isArray(liveAgentParams?.mcps)
        ? liveAgentParams.mcps
        : [],
    skills: resolvedSkillsValue,
    workspaceTools: resolvedWorkspaceToolsValue,
    workspaceToolsCatalog: WORKSPACE_TOOLS_CATALOG,
    permissionPolicy: resolvedPolicy,
    runner:
      preferLiveAgentaRevision && liveAgentParams?.runner
        ? liveAgentParams.runner
        : savedSpec.runner && typeof savedSpec.runner === "object"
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

export async function updateCompanyAgentSpec(params: {
  projectPath: string;
  projectName: string;
  agentId: string;
  patch: Record<string, unknown>;
  modelsService?: ModelsService;
  writeCompanyFileSafe: (
    companyFilePath: string,
    companyPayload: Record<string, unknown>,
    ownedTopLevelKeys?: string[]
  ) => Promise<void>;
}): Promise<Record<string, unknown>> {
  const { projectPath, projectName, agentId, patch, modelsService, writeCompanyFileSafe } = params;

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
    const candName = (typeof candidate.name === "string" && candidate.name.trim()) || candSlug;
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
  if ("workspaceTools" in cleanPatch) {
    cleanPatch.workspaceTools = resolveAgentAllowedDomainTools(
      agentId,
      cleanPatch.workspaceTools
    );
  }
  const existingSpec = company.agentSpecs[agentId] || {};
  const nextSpec: Record<string, unknown> = {
    ...existingSpec,
    ...cleanPatch,
    updatedAt: new Date().toISOString(),
  };
  if ("reasoningEffort" in cleanPatch) {
    const rawEff =
      typeof cleanPatch.reasoningEffort === "string" ? cleanPatch.reasoningEffort.trim() : "";
    if (rawEff) {
      nextSpec.reasoningEffort = rawEff.toLowerCase();
    } else {
      delete nextSpec.reasoningEffort;
    }
  }
  if ("skills" in cleanPatch && Array.isArray(cleanPatch.skills)) {
    nextSpec.customSkillsConfigured = true;
  }
  let seededFirstDefaultModel = false;
  if (cleanPatch.hasCustomModel === false) {
    delete nextSpec.modelId;
    delete nextSpec.llm;
    delete nextSpec.hasCustomModel;
  } else if ("modelId" in cleanPatch) {
    const trimmedModel =
      typeof cleanPatch.modelId === "string"
        ? canonicalizeCrbnGatewayModelId(cleanPatch.modelId)
        : "";
    const existingCustomModel =
      typeof existingSpec.modelId === "string" && existingSpec.modelId.trim()
        ? canonicalizeCrbnGatewayModelId(existingSpec.modelId)
        : "";
    const currentWorkspaceDefault =
      typeof company.defaultModel === "string" && company.defaultModel.trim()
        ? canonicalizeCrbnGatewayModelId(company.defaultModel)
        : "";
    const MODEL_PATCH_KEYS = new Set([
      "modelId",
      "provider",
      "mode",
      "slug",
      "namespace",
      "llm",
      "hasCustomModel",
    ]);
    const hasNonModelFields = Object.keys(cleanPatch).some((k) => !MODEL_PATCH_KEYS.has(k));
    const isAccidentalInheritedModelEcho =
      cleanPatch.hasCustomModel !== true &&
      hasNonModelFields &&
      !existingCustomModel &&
      Boolean(currentWorkspaceDefault) &&
      trimmedModel === currentWorkspaceDefault;

    if (trimmedModel && !isAccidentalInheritedModelEcho) {
      nextSpec.modelId = trimmedModel;
      nextSpec.hasCustomModel = true;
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
      delete nextSpec.hasCustomModel;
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

  await writeCompanyFileSafe(companyFilePath, company, [
    "agentSpecs",
    "vaultSecrets",
    ...(seededFirstDefaultModel ? ["defaultModel"] : []),
    ...(agentEntry ? ["agents"] : []),
  ]);

  invalidateCrbnGatewaySyncCache(projectPath);
  const gwSync = modelsService
    ? await ensureProjectCrbnGatewaySynced({
        projectPath,
        projectName,
        modelsService,
        force: true,
      }).catch(() => null)
    : null;
  const workflowId = agentEntry?.workflowId;
  const projId = company.agentaProjectId;
  const apiKey = company.agentaApiKey || process.env.AGENTA_AUTH_KEY || "";
  const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");

  if (
    projId &&
    !isSyntheticTestId(projId) &&
    workflowId &&
    isValidUuid(workflowId) &&
    workflowId !== LOCAL_ENGINEERING_UUID
  ) {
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
          signal: AbortSignal.timeout(5000),
        }
      );
      if (!upsertedRes.ok) {
        const errText = await upsertedRes.text().catch(() => `HTTP ${upsertedRes.status}`);
        throw new Error(`Failed to save secret '${pendingVaultSecretValue.name}' in Agenta Vault: ${errText}`);
      }
      {
        const createdSec = (await upsertedRes.json().catch(() => ({}))) as {
            id?: string;
            slug?: string;
          };
          const realSlug =
            (typeof createdSec.slug === "string" && createdSec.slug) ||
            pendingVaultSecretValue.slug;
          if (Array.isArray(nextSpec.customSecrets)) {
            nextSpec.customSecrets = (
              nextSpec.customSecrets as Array<Record<string, unknown>>
            ).map((entry) => {
              const sec = isPlainRecord(entry?.secret) ? entry.secret : null;
              if (sec && sec.slug === pendingVaultSecretValue!.slug) {
                return { ...entry, secret: { ...sec, slug: realSlug } };
              }
              return entry;
            });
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
          await writeCompanyFileSafe(companyFilePath, company, ["agentSpecs", "vaultSecrets"]);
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
      if (!queryRes.ok) {
        const qErr = await queryRes.text().catch(() => `HTTP ${queryRes.status}`);
        throw new Error(`Failed to query Agenta workflow revision for '${agentId}': ${qErr}`);
      }
      {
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
            typeof prevInstructionsObj.agents_md === "string" ? prevInstructionsObj.agents_md : "";
          const effectiveWorkspaceTools = resolveAgentAllowedDomainTools(
            agentEntry?.id || agentId,
            nextSpec.workspaceTools,
            Array.isArray(nextSpec.skills) ? nextSpec.skills : prevAgent.skills
          );
          let committedAgentsMd: string | undefined;
          if (
            typeof nextSpec.agentsMd === "string" ||
            "workspaceTools" in cleanPatch ||
            "skills" in cleanPatch
          ) {
            const baseSourceMd =
              typeof nextSpec.agentsMd === "string"
                ? nextSpec.agentsMd
                : (() => {
                    const sIdx = prevAgentsMd.indexOf(COMPANY_CONTEXT_START_MARKER);
                    const eIdx = prevAgentsMd.indexOf(COMPANY_CONTEXT_END_MARKER);
                    if (sIdx >= 0 && eIdx >= sIdx) {
                      return (
                        prevAgentsMd.slice(0, sIdx) +
                        prevAgentsMd.slice(eIdx + COMPANY_CONTEXT_END_MARKER.length)
                      )
                        .replace(/^(?:\s*---\s*)+/, "")
                        .trim();
                    }
                    return prevAgentsMd.trim();
                  })();
            if (baseSourceMd.includes(COMPANY_CONTEXT_START_MARKER)) {
              committedAgentsMd = baseSourceMd;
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
                  baseSourceMd,
                  undefined,
                  effectiveWorkspaceTools
                );
              } else {
                const fallbackRole = agentEntry?.id || agentId;
                const prevCtxBlock = `${COMPANY_CONTEXT_START_MARKER}\n<!-- CRBN_AGENT_IDENTITY: ${JSON.stringify({
                  project: projectName,
                  role: fallbackRole,
                  workflowId,
                  name: agentEntry?.name || agentId,
                  tools: effectiveWorkspaceTools,
                  sig: signWorkspaceAgentIdentity({
                    project: projectName,
                    role: fallbackRole,
                  }),
                })} -->\n${COMPANY_CONTEXT_END_MARKER}`;
                committedAgentsMd = baseSourceMd
                  ? `${baseSourceMd}\n\n---\n\n${prevCtxBlock}`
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
                      ...(typeof nextSpec.permissionPolicy === "string" && nextSpec.permissionPolicy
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

          const commitRes = await fetch(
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
              signal: AbortSignal.timeout(5000),
            }
          );
          if (!commitRes.ok) {
            const commitErr = await commitRes.text().catch(() => `HTTP ${commitRes.status}`);
            throw new Error(`Agenta rejected workflow revision commit for '${agentId}': ${commitErr}`);
          }
          const commitJson: unknown = await commitRes.json().catch(() => null);
          const committedRevId =
            isPlainRecord(commitJson) &&
            isPlainRecord(commitJson.workflow_revision) &&
            typeof commitJson.workflow_revision.id === "string"
              ? commitJson.workflow_revision.id
              : undefined;
          if (committedRevId && company.agentSpecs) {
            nextSpec.syncedRevisionId = committedRevId;
            company.agentSpecs[agentId] = nextSpec;
            await writeCompanyFileSafe(companyFilePath, company, ["agentSpecs"]);
          }
        }
      }
  }

  return await getCompanyAgentSpec({ projectPath, projectName, agentId, modelsService });
}

export function upsertGatewayConnectionToolEntry(
  existingTools: unknown[],
  params: {
    provider?: string;
    integration: string;
    connectionSlug: string;
    defaultPermission?: "allow" | "ask" | "allow_reads" | "deny";
  }
): Array<Record<string, unknown>> {
  const provider = (params.provider || "composio").trim().toLowerCase() || "composio";
  const integration = params.integration.trim().toLowerCase();
  const slug = params.connectionSlug.trim();
  const base: Array<Record<string, unknown>> = Array.isArray(existingTools)
    ? existingTools.filter(isPlainRecord)
    : [];
  if (!integration || !slug) return base;

  let matched = false;
  const updated = base.map((entry) => {
    if (entry.type !== "gateway_connection" || !isPlainRecord(entry.connection)) {
      return entry;
    }
    const entryProv = String(entry.connection.provider || "composio").trim().toLowerCase();
    const entryInt = String(entry.connection.integration || "").trim().toLowerCase();
    if (entryProv !== provider || entryInt !== integration) {
      return entry;
    }
    matched = true;
    const existingPolicy = isPlainRecord(entry.policy) ? entry.policy : null;
    const existingPerms =
      existingPolicy && isPlainRecord(existingPolicy.permissions)
        ? existingPolicy.permissions
        : { default: params.defaultPermission || "allow", tools: {} };
    return {
      ...entry,
      type: "gateway_connection",
      connection: {
        ...entry.connection,
        provider,
        integration,
        slug,
      },
      policy: {
        ...(existingPolicy || {}),
        permissions: existingPerms,
      },
    };
  });

  if (matched) return updated;

  const baseWithAgentaTools =
    updated.length > 0
      ? updated
      : [
          {
            type: "agenta_tools",
            tools: {
              get_current_session: "allow",
              rename_session: "allow",
            },
          },
        ];

  return [
    ...baseWithAgentaTools,
    {
      type: "gateway_connection",
      connection: {
        provider,
        integration,
        slug,
      },
      policy: {
        permissions: {
          default: params.defaultPermission || "allow",
          tools: {},
        },
      },
    },
  ];
}

export interface BindCompanyIntegrationAcrossTeamResult {
  provider: string;
  integration: string;
  connectionSlug: string;
  boundAgentIds: string[];
  specsByAgentId: Record<string, Record<string, unknown>>;
}

export async function bindCompanyIntegrationAcrossTeam(params: {
  projectPath: string;
  projectName: string;
  provider?: string;
  integration: string;
  connectionSlug: string;
  targetAgentIds?: string[];
  modelsService?: ModelsService;
  writeCompanyFileSafe: (
    companyFilePath: string,
    companyPayload: Record<string, unknown>,
    ownedTopLevelKeys?: string[]
  ) => Promise<void>;
}): Promise<BindCompanyIntegrationAcrossTeamResult> {
  const {
    projectPath,
    projectName,
    integration,
    connectionSlug,
    targetAgentIds,
    modelsService,
    writeCompanyFileSafe,
  } = params;
  const provider = (params.provider || "composio").trim().toLowerCase() || "composio";
  const cleanIntegration = integration.trim().toLowerCase();
  const cleanSlug = connectionSlug.trim();
  if (!cleanIntegration || !cleanSlug) {
    throw new Error("Both 'integration' and 'connectionSlug' are required.");
  }

  const companyFilePath = path.join(projectPath, ".80degrees_company.json");
  if (!fsSync.existsSync(companyFilePath)) {
    return {
      provider,
      integration: cleanIntegration,
      connectionSlug: cleanSlug,
      boundAgentIds: [],
      specsByAgentId: {},
    };
  }

  let company: StoredCompanyRecord = {};
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(companyFilePath, "utf-8"));
    if (isPlainRecord(parsed)) company = parsed as StoredCompanyRecord;
  } catch {}

  if (!company.agentSpecs || typeof company.agentSpecs !== "object") {
    company.agentSpecs = {};
  }

  const filterSet =
    Array.isArray(targetAgentIds) && targetAgentIds.length > 0
      ? new Set(targetAgentIds.map((id) => id.trim().toLowerCase()).filter(Boolean))
      : null;

  const candidateAgents = (Array.isArray(company.agents) ? company.agents : []).filter((ag) => {
    if (!ag || typeof ag.id !== "string") return false;
    const idLower = ag.id.trim().toLowerCase();
    if (!idLower || idLower === "engineering" || ag.workflowId === LOCAL_ENGINEERING_UUID) {
      return false;
    }
    if (filterSet && !filterSet.has(idLower)) return false;
    return true;
  });

  if (candidateAgents.length === 0) {
    return {
      provider,
      integration: cleanIntegration,
      connectionSlug: cleanSlug,
      boundAgentIds: [],
      specsByAgentId: {},
    };
  }

  const projId = company.agentaProjectId;
  const apiKey = company.agentaApiKey || "";
  const apiUrl = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");
  const canCommitRemote = Boolean(
    projId && !isSyntheticTestId(projId) && isValidUuid(projId) && apiKey
  );
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(apiKey ? { Authorization: `ApiKey ${apiKey}` } : {}),
  };

  const latestRevByWorkflowId = new Map<
    string,
    NonNullable<RevisionCommitQueryResponse["workflow_revisions"]>[number]
  >();

  if (canCommitRemote && projId) {
    const validWfIds = candidateAgents
      .map((a) => a.workflowId)
      .filter(
        (wfId): wfId is string =>
          typeof wfId === "string" && isValidUuid(wfId) && wfId !== LOCAL_ENGINEERING_UUID
      );
    if (validWfIds.length > 0) {
      try {
        const qRes = await fetch(
          `${apiUrl}/workflows/revisions/query?project_id=${encodeURIComponent(projId)}`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              workflow_refs: validWfIds.map((id) => ({ id })),
              grouping: { by: "artifact", get: "latest" },
            }),
            signal: AbortSignal.timeout(5000),
          }
        );
        if (qRes.ok) {
          const qData = (await qRes.json()) as RevisionCommitQueryResponse;
          for (const rev of qData.workflow_revisions || []) {
            if (rev && typeof rev === "object" && "workflow_id" in rev && typeof rev.workflow_id === "string" && rev.workflow_id) {
              latestRevByWorkflowId.set(rev.workflow_id, rev);
            }
          }
        }
      } catch {}
    }
  }

  const boundAgentIds: string[] = [];
  await Promise.allSettled(
    candidateAgents.map(async (ag) => {
      const agId = ag.id;
      const savedSpec = isPlainRecord(company.agentSpecs?.[agId])
        ? (company.agentSpecs![agId] as Record<string, unknown>)
        : {};
      const latestRev =
        typeof ag.workflowId === "string" ? latestRevByWorkflowId.get(ag.workflowId) : undefined;
      const prevAgent = latestRev?.data?.parameters?.agent;

      const existingTools =
        Array.isArray(savedSpec.tools) && savedSpec.tools.length > 0
          ? savedSpec.tools
          : Array.isArray(prevAgent?.tools)
          ? prevAgent.tools
          : [];

      const nextTools = upsertGatewayConnectionToolEntry(existingTools, {
        provider,
        integration: cleanIntegration,
        connectionSlug: cleanSlug,
      });

      company.agentSpecs![agId] = {
        ...savedSpec,
        tools: nextTools,
        integrations: nextTools,
      };
      boundAgentIds.push(agId);

      const variantId = latestRev?.workflow_variant_id || latestRev?.variant_id;
      if (
        canCommitRemote &&
        projId &&
        ag.workflowId &&
        latestRev?.data?.parameters &&
        prevAgent &&
        variantId
      ) {
        const alreadyIdentical = JSON.stringify(prevAgent.tools) === JSON.stringify(nextTools);
        if (alreadyIdentical) {
          if (
            "id" in latestRev &&
            typeof latestRev.id === "string" &&
            latestRev.id &&
            company.agentSpecs?.[agId]
          ) {
            (company.agentSpecs[agId] as Record<string, unknown>).syncedRevisionId = latestRev.id;
          }
        } else {
          const bindCommitRes = await fetch(
            `${apiUrl}/workflows/revisions/commit?project_id=${encodeURIComponent(projId)}`,
            {
              method: "POST",
              headers,
              body: JSON.stringify({
                workflow_revision: {
                  workflow_id: ag.workflowId,
                  workflow_variant_id: variantId,
                  slug: `rev-${agId}-${Date.now().toString(36)}`,
                  name: "default",
                  data: {
                    ...latestRev.data,
                    parameters: {
                      ...latestRev.data.parameters,
                      agent: {
                        ...prevAgent,
                        tools: nextTools,
                      },
                    },
                  },
                  message: `Attach shared ${cleanIntegration} (${cleanSlug}) integration across company team`,
                },
              }),
              signal: AbortSignal.timeout(5000),
            }
          ).catch(() => null);
          if (bindCommitRes?.ok) {
            const bindCommitJson: unknown = await bindCommitRes.json().catch(() => null);
            const bindRevId =
              isPlainRecord(bindCommitJson) &&
              isPlainRecord(bindCommitJson.workflow_revision) &&
              typeof bindCommitJson.workflow_revision.id === "string"
                ? bindCommitJson.workflow_revision.id
                : undefined;
            if (bindRevId && company.agentSpecs?.[agId]) {
              (company.agentSpecs[agId] as Record<string, unknown>).syncedRevisionId = bindRevId;
            }
          }
        }
      }
    })
  );

  await writeCompanyFileSafe(companyFilePath, company, ["agentSpecs"]);

  const specsByAgentId: Record<string, Record<string, unknown>> = {};
  await Promise.allSettled(
    boundAgentIds.map(async (agId) => {
      const spec = await getCompanyAgentSpec({
        projectPath,
        projectName,
        agentId: agId,
        modelsService,
      });
      specsByAgentId[agId] = spec;
    })
  );

  return {
    provider,
    integration: cleanIntegration,
    connectionSlug: cleanSlug,
    boundAgentIds,
    specsByAgentId,
  };
}

export async function createCustomCompanyAgentRecord(params: {
  projectPath: string;
  projectName: string;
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
  };
  auth: AgentaServiceAuth | null;
  writeCompanyFileSafe: (
    companyFilePath: string,
    companyPayload: Record<string, unknown>,
    ownedTopLevelKeys?: string[]
  ) => Promise<void>;
  scheduleContextSync: (projectPath: string, projectName: string, delayMs: number) => void;
}): Promise<CompanyAgentSummary> {
  const { projectPath, projectName, input, auth, writeCompanyFileSafe, scheduleContextSync } =
    params;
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

  const isUnconnectedSynthetic =
    !auth &&
    typeof companyObj.agentaProjectId === "string" &&
    isSyntheticTestId(companyObj.agentaProjectId);
  if (!auth && !isUnconnectedSynthetic) {
    throw new Error(
      "Cannot create custom agent: Agenta runtime is not connected or provisioned for this project."
    );
  }

  let workflowId = "";
  if (auth) {
    const wfRes = await forwardAgentaJson(auth, "/workflows/", "POST", {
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
      wfRes.status < 300 && isPlainRecord(wfRes.data) && isPlainRecord(wfRes.data.workflow)
        ? wfRes.data.workflow
        : null;
    if (!wfObj || typeof wfObj.id !== "string") {
      throw new Error(`Failed to create workflow in Agenta (HTTP ${wfRes.status}).`);
    }
    workflowId = wfObj.id;
    if (typeof wfObj.slug === "string" && wfObj.slug) {
      slug = wfObj.slug;
    }
    const varRes = await forwardAgentaJson(auth, "/workflows/variants/", "POST", {
      workflow_variant: {
        workflow_id: workflowId,
        slug: "default",
        name: "default",
      },
    });
    const varObj =
      varRes.status < 300 && isPlainRecord(varRes.data) && isPlainRecord(varRes.data.workflow_variant)
        ? varRes.data.workflow_variant
        : null;
    if (!varObj || typeof varObj.id !== "string") {
      throw new Error(`Failed to create workflow variant in Agenta (HTTP ${varRes.status}).`);
    }
    const revRes = await forwardAgentaJson(auth, "/workflows/revisions/commit", "POST", {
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
    if (revRes.status >= 300) {
      throw new Error(`Failed to commit initial workflow revision in Agenta (HTTP ${revRes.status}).`);
    }
  } else {
    workflowId = crypto.randomUUID();
  }
  const created: CompanyAgentSummary = {
    id: slug,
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
  await writeCompanyFileSafe(companyFilePath, companyObj, [
    "agents",
    "deletedAgentIds",
    "agentSpecs",
  ]);
  scheduleContextSync(projectPath, projectName, 250);

  return created;
}

export async function updateCompanyAgentMetadataRecord(params: {
  projectPath: string;
  agentId: string;
  patch: {
    name?: string;
    role?: string;
    category?: string;
    color?: string;
    starterPrompts?: string[];
  };
  writeCompanyFileSafe: (
    companyFilePath: string,
    companyPayload: Record<string, unknown>,
    ownedTopLevelKeys?: string[]
  ) => Promise<void>;
}): Promise<CompanyAgentSummary | null> {
  const { projectPath, agentId, patch, writeCompanyFileSafe } = params;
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
  let idx = agents.findIndex(
    (a) => a.id === agentId || a.workflowId === agentId || a.slug === agentId
  );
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
  await writeCompanyFileSafe(companyFilePath, companyObj, ["agents"]);
  return updated;
}

export async function deleteCompanyAgentRecord(params: {
  projectPath: string;
  agentId: string;
  resolveAuth: () => Promise<AgentaServiceAuth | null>;
  writeCompanyFileSafe: (
    companyFilePath: string,
    companyPayload: Record<string, unknown>,
    ownedTopLevelKeys?: string[]
  ) => Promise<void>;
}): Promise<{ deleted: boolean; agentId: string }> {
  const { projectPath, agentId, resolveAuth, writeCompanyFileSafe } = params;
  const companyFilePath = path.join(projectPath, ".80degrees_company.json");
  if (!fsSync.existsSync(companyFilePath)) {
    return { deleted: false, agentId };
  }
  const companyObj = JSON.parse(await fs.readFile(companyFilePath, "utf-8")) as Record<
    string,
    unknown
  >;
  const agents: CompanyAgentSummary[] = Array.isArray(companyObj.agents)
    ? (companyObj.agents as CompanyAgentSummary[])
    : [];
  const removedAgent = agents.find(
    (a) => a.id === agentId || a.workflowId === agentId || a.slug === agentId
  );
  if (
    removedAgent?.workflowId &&
    isValidUuid(removedAgent.workflowId) &&
    removedAgent.workflowId !== LOCAL_ENGINEERING_UUID &&
    !isSyntheticTestId(removedAgent.workflowId)
  ) {
    const auth = await resolveAuth();
    if (auth) {
      const archRes = await forwardAgentaJson(
        auth,
        `/workflows/${encodeURIComponent(removedAgent.workflowId)}/archive`,
        "POST",
        {}
      );
      if (archRes.status >= 300 && archRes.status !== 404) {
        throw new Error(
          `Failed to archive workflow '${removedAgent.workflowId}' in Agenta (HTTP ${archRes.status}).`
        );
      }
    }
  }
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
  await writeCompanyFileSafe(companyFilePath, companyObj, [
    "agents",
    "deletedAgentIds",
    "agentSpecs",
  ]);
  return { deleted: true, agentId };
}
