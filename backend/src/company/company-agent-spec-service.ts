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
import { getCoreDb, isPostgresConfigured } from "./db";
import {
  buildProjectContextBundle,
  COMPANY_CONTEXT_END_MARKER,
  COMPANY_CONTEXT_START_MARKER,
  mergeCompanyContextIntoAgentsMd,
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
  const resolvedPolicy =
    (typeof savedSpec.permissionPolicy === "string" && isAllowedPolicy(savedSpec.permissionPolicy)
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
        Boolean(
          t &&
            typeof t === "object" &&
            !Array.isArray(t) &&
            (t as Record<string, unknown>).type === "reference"
        )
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
          BASELINE_COMPANY_AGENTS.find((b) => b.id === (agentEntry?.id || agentId).toLowerCase())
            ?.defaultSkills
        ),
    workspaceTools: resolveAgentAllowedDomainTools(
      agentEntry?.id || agentId,
      savedSpec.workspaceTools
    ),
    workspaceToolsCatalog: WORKSPACE_TOOLS_CATALOG,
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
            nextSpec.workspaceTools
          );
          let committedAgentsMd: string | undefined;
          if (typeof nextSpec.agentsMd === "string" || "workspaceTools" in cleanPatch) {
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
                const prevCtxBlock = `${COMPANY_CONTEXT_START_MARKER}\n<!-- CRBN_AGENT_IDENTITY: ${JSON.stringify({
                  project: projectName,
                  role: agentEntry?.id || agentId,
                  workflowId,
                  name: agentEntry?.name || agentId,
                  tools: effectiveWorkspaceTools,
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
        }
      }
  }

  return await getCompanyAgentSpec({ projectPath, projectName, agentId, modelsService });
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
