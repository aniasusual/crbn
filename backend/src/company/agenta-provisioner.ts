import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import {
  BASELINE_COMPANY_AGENTS,
  buildLiveAgentLookupMap,
  deriveAgentInitials,
  deriveCustomAgentColor,
  deriveCustomAgentRoleKey,
  getDefaultSubagentIdsForParent,
  inferDepartmentFromCategory,
  isValidUuid,
  LOCAL_ENGINEERING_UUID,
  matchBaselineAgentTemplate,
  resolveAgentMetadata,
  type AgentTemplatePackage,
  type ResolvedAgentMeta,
} from "./templates";
import { logCompany } from "./logger";

import {
  mergeCompanyContextIntoAgentsMd,
  type ProjectContextBundle,
} from "./project-context";
import {
  agentaUpstreamCircuitBreaker,
  isUpstreamGatewayFailureStatus,
} from "./agenta-circuit-breaker";
import {
  getOrCreateSyntheticScopeIds,
  isCompanyTestIsolationEnabled,
  isSyntheticTestId,
} from "./company-runtime-config";
import {
  cloneInlineAgentSkills,
  mergeDefaultAgentSkills,
  stripConflictingStockTemplateSkills,
  type InlineAgentSkill,
} from "./company-skills";
import {
  buildSeedDashboard,
  DASHBOARD_DEPARTMENTS,
  dashboardMountPathFor,
  normalizeDashboard,
  primaryDashboardForAgentId,
  resolveDepartmentOwnerAgent,
} from "./dashboard-schema";
export const DEFAULT_AGENTA_API_URL = process.env.AGENTA_API_URL || "http://localhost/api";
const DEFAULT_AGENTA_WEB_URL = process.env.AGENTA_WEB_URL || "http://localhost";
const LOCAL_DEV_AGENTA_AUTH_KEY_FALLBACK =
  "6755f8222e0a982a6a1d1d129529abcdab5ac5c45c1dc11fe32e6be52c71fb33";

export function resolveEffectiveAgentaAdminKey(apiUrl?: string): string {
  const explicit = process.env.AGENTA_AUTH_KEY?.trim();
  if (explicit) return explicit;
  const targetUrl = (apiUrl || process.env.AGENTA_API_URL || DEFAULT_AGENTA_API_URL).trim();
  return isEffectiveLocalAgentaMode(targetUrl) ? LOCAL_DEV_AGENTA_AUTH_KEY_FALLBACK : "";
}

export const DEFAULT_AGENTA_AUTH_KEY =
  process.env.AGENTA_AUTH_KEY || LOCAL_DEV_AGENTA_AUTH_KEY_FALLBACK;

export interface AgentaSessionHint {
  authState?: "authenticated" | "logged-out";
  uid?: string;
  sessionHandle?: string;
  accessToken?: string;
  userId?: string;
  orgId?: string;
  projectId?: string;
  apiKey?: string;
  email?: string;
  name?: string;
}
function isEffectiveLocalAgentaMode(apiUrl: string): boolean {
  const rawMode = (process.env.CRBN_AUTH_MODE || "auto").trim().toLowerCase();
  if (rawMode === "local") return true;
  if (rawMode === "agenta") return false;
  try {
    const host = new URL(apiUrl).hostname.toLowerCase();
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "host.docker.internal" ||
      host.endsWith(".local")
    );
  } catch {
    return true;
  }
}


export interface AgentaProjectListing {
  organization_id?: string;
  organization_name?: string;
  workspace_id?: string;
  project_id?: string;
  project_name?: string;
  is_default_project?: boolean;
}

export interface AgentaProvisionResult {
  success: boolean;
  needsAuth?: boolean;
  agentaProjectId?: string;
  agentaWorkspaceId?: string;
  agentaUserId?: string;
  agentaApiKey?: string;
  agentaUrl: string;
  agents?: ResolvedAgentMeta[];
  seeded?: boolean;
  error?: string;
}

export interface AgentTurnDispatchResult {
  dispatched: boolean;
  queued?: boolean;
  needsModelSetup?: boolean;
  agentId?: string;
  agentName?: string;
  agentInitials?: string;
  workflowId?: string;
  revisionId?: string;
  sessionId?: string;
  turnId?: string;
  error?: string;
}
interface WorkflowCreateResponse {
  workflow?: { id?: string };
}

interface VariantCreateResponse {
  workflow_variant?: { id?: string };
}

interface ExistingWorkflowArtifactRow {
  id: string;
  name: string | null;
  slug: string | null;
  description?: string | null;
  flags?: {
    is_application?: boolean;
    is_evaluator?: boolean;
    is_snippet?: boolean;
    is_agent?: boolean;
  } | null;
  meta: {
    _ag?: {
      template_origin?: {
        key?: string;
      };
    };
    crbn?: {
      department?: string;
      parentId?: string;
      category?: string;
    };
  } | null;
}

const BUILTIN_EVALUATOR_SLUGS: Record<string, true> = {
  "exact-match": true,
  "contains-json": true,
  quality: true,
  auto_exact_match: true,
  auto_contains_json: true,
  auto_similarity_match: true,
  auto_regex_test: true,
  auto_json_diff: true,
  auto_ai_critique: true,
  auto_custom_code_run: true,
  auto_webhook_test: true,
  auto_levenshtein_distance: true,
  auto_starts_with: true,
  auto_ends_with: true,
};

export function isAgentWorkflowRow(row: ExistingWorkflowArtifactRow): boolean {
  if (!row || !row.id) return false;
  if (row.flags?.is_evaluator === true || row.flags?.is_snippet === true) {
    return false;
  }
  const slugRaw = (row.slug || "").toLowerCase().trim();
  const slugBase = slugRaw.replace(/-[a-z0-9]{6,12}$/, "");
  const nameLower = (row.name || "").toLowerCase().trim();
  if (
    BUILTIN_EVALUATOR_SLUGS[slugBase] ||
    BUILTIN_EVALUATOR_SLUGS[slugRaw] ||
    nameLower === "exact match" ||
    nameLower === "contains json" ||
    nameLower === "quality rating"
  ) {
    return false;
  }
  const descLower = (row.description || "").toLowerCase();
  if (descLower.includes("evaluator determines") || descLower.includes("evaluator checks")) {
    return false;
  }
  return true;
}
export function workflowRowToAgentMeta(
  row: ExistingWorkflowArtifactRow,
  claimedBaselineIds?: Set<string>
): ResolvedAgentMeta {
  const baseTpl = matchBaselineAgentTemplate(row);
  const isBaselineInstance = Boolean(
    baseTpl && (!claimedBaselineIds || !claimedBaselineIds.has(baseTpl.id))
  );
  if (baseTpl && isBaselineInstance && claimedBaselineIds) {
    claimedBaselineIds.add(baseTpl.id);
  }

  if (baseTpl && isBaselineInstance) {
    const rawName = (row.name || "").trim();
    const tplKeyLower = baseTpl.templateKey.trim().toLowerCase();
    const idLower = baseTpl.id.toLowerCase();
    const rawLower = rawName.toLowerCase();
    const isGenericSlugName =
      !rawName ||
      rawLower === idLower ||
      rawLower.startsWith(`${idLower}-`) ||
      Boolean(
        tplKeyLower &&
          (rawLower === tplKeyLower || rawLower.startsWith(`${tplKeyLower}-`))
      );
    const effectiveName = isGenericSlugName ? baseTpl.name : rawName;
    const wasRenamed = effectiveName.toLowerCase() !== baseTpl.name.toLowerCase();
    return {
      id: baseTpl.id,
      name: effectiveName,
      role: (row.description || "").trim() || baseTpl.role,
      category: baseTpl.category,
      department: baseTpl.department,
      parentId: baseTpl.parentId,
      initials: wasRenamed ? deriveAgentInitials(effectiveName) : baseTpl.initials,
      color: baseTpl.color,
      model: baseTpl.model,
      starterPrompts: baseTpl.starterPrompts,
      workflowId: row.id,
      slug: row.slug || baseTpl.templateKey || baseTpl.id,
      templateKey: baseTpl.templateKey,
      isCustom: false,
      isEngineering: false,
    };
  }

  const customId = deriveCustomAgentRoleKey(row.name, row.slug, row.id);
  const customName = (row.name || row.slug || customId).trim();
  const crbnMeta =
    row.meta && typeof row.meta === "object" && row.meta.crbn && typeof row.meta.crbn === "object"
      ? row.meta.crbn
      : undefined;
  const metaCategory =
    typeof crbnMeta?.category === "string" && crbnMeta.category.trim()
      ? crbnMeta.category.trim()
      : undefined;
  const metaDepartment =
    typeof crbnMeta?.department === "string" && crbnMeta.department.trim()
      ? inferDepartmentFromCategory(metaCategory, crbnMeta.department)
      : metaCategory
      ? inferDepartmentFromCategory(metaCategory)
      : undefined;
  const metaParentId =
    typeof crbnMeta?.parentId === "string" && crbnMeta.parentId.trim()
      ? crbnMeta.parentId.trim()
      : undefined;
  return {
    id: customId,
    name: customName,
    role: (row.description || "").trim() || "Custom Specialist Agent",
    category: metaCategory || "Custom",
    ...(metaDepartment ? { department: metaDepartment } : {}),
    ...(metaParentId ? { parentId: metaParentId } : {}),
    initials: deriveAgentInitials(customName, row.slug),
    color: deriveCustomAgentColor(row.id || customId),
    model: undefined,
    starterPrompts: [],
    workflowId: row.id,
    slug: row.slug || customId,
    templateKey: row.meta?._ag?.template_origin?.key || undefined,
    isCustom: true,
    isEngineering: false,
  };
}

export function buildSubagentReferenceTools(
  parentAgentId: string,
  liveAgents: ResolvedAgentMeta[],
  existingTools?: unknown[]
): Array<Record<string, unknown>> {
  const baseList = Array.isArray(existingTools) ? existingTools : [];
  const nonReferenceTools: Array<Record<string, unknown>> = [];
  const existingRefDescriptions = new Map<string, string>();

  for (const item of baseList) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const toolObj = item as Record<string, unknown>;
    if (toolObj.type === "reference") {
      const slug = typeof toolObj.slug === "string" ? toolObj.slug.trim() : "";
      const desc = typeof toolObj.description === "string" ? toolObj.description.trim() : "";
      if (slug && desc) {
        existingRefDescriptions.set(slug, desc);
      }
      continue;
    }
    nonReferenceTools.push(toolObj);
  }

  if (nonReferenceTools.length === 0) {
    nonReferenceTools.push({
      type: "agenta_tools",
      tools: {
        get_current_session: "allow",
        rename_session: "allow",
      },
    });
  }
  const allowedChildIds = getDefaultSubagentIdsForParent(parentAgentId, liveAgents);
  if (!allowedChildIds || allowedChildIds.length === 0) {
    return nonReferenceTools;
  }

  const orderedTargets: ResolvedAgentMeta[] = [];
  for (const childId of allowedChildIds) {
    const found = liveAgents.find(
      (ag) =>
        ag &&
        !ag.isEngineering &&
        ag.id !== "engineering" &&
        ag.id.toLowerCase() === childId.toLowerCase()
    );
    if (found) {
      orderedTargets.push(found);
    }
  }

  const seenSlugs = new Set<string>();
  const subagentRefs: Array<Record<string, unknown>> = [];
  for (const ag of orderedTargets) {
    const slug = (ag.slug || ag.templateKey || ag.id || "").trim();
    if (!slug || seenSlugs.has(slug)) continue;
    seenSlugs.add(slug);

    const legacyDefaultDesc = `Delegate to ${ag.name} (${ag.role}). Pass a clear task or question in messages.`;
    const childIds = getDefaultSubagentIdsForParent(ag.id, liveAgents) || [];
    const childNames = childIds
      .map((cid) =>
        liveAgents.find(
          (c) => c && !c.isEngineering && c.id.toLowerCase() === cid.toLowerCase()
        )?.name
      )
      .filter((n): n is string => Boolean(n));
    const teamClause =
      childNames.length > 0 ? `; orchestrates ${childNames.join(", ")}` : "";
    const defaultDesc = `Delegate to ${ag.name} (${ag.role}${teamClause}). Pass a clear task or question in messages.`;
    const prevDesc = existingRefDescriptions.get(slug);
    subagentRefs.push({
      type: "reference",
      ref_by: "variant",
      slug,
      description: prevDesc && prevDesc !== legacyDefaultDesc ? prevDesc : defaultDesc,
      input_schema: {
        type: "object",
        properties: {
          messages: {
            type: "array",
            "x-ag-type-ref": "messages",
            description: "Conversation messages to send to this specialist subagent",
          },
        },
        required: ["messages"],
      },
    });
  }

  return [...nonReferenceTools, ...subagentRefs];
}

function randSlug(length = 8): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let result = "";
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

export function extractAdminMintedApiKey(keyData: unknown): string | undefined {
  if (!keyData || typeof keyData !== "object" || !("accounts" in keyData)) {
    return undefined;
  }
  const accountsRaw = keyData.accounts;
  if (!accountsRaw || typeof accountsRaw !== "object") return undefined;

  const entries: unknown[] = Array.isArray(accountsRaw)
    ? accountsRaw
    : Object.values(accountsRaw);
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || !("api_keys" in entry)) continue;
    const apiKeys = entry.api_keys;
    if (!apiKeys || typeof apiKeys !== "object" || !("key" in apiKeys)) continue;
    const rawKey = apiKeys.key;
    if (typeof rawKey === "string" && rawKey.trim()) {
      return rawKey.trim();
    }
    if (rawKey && typeof rawKey === "object" && "value" in rawKey) {
      const val = rawKey.value;
      if (typeof val === "string" && val.trim()) {
        return val.trim();
      }
    }
  }
  return undefined;
}

export class AgentaProvisioner {
  private webUrl: string;
  private get apiUrl(): string {
    return (process.env.AGENTA_API_URL || DEFAULT_AGENTA_API_URL).replace(/\/$/, "");
  }

  private get authKey(): string {
    return resolveEffectiveAgentaAdminKey(this.apiUrl);
  }

  private activeProvisions = new Map<string, Promise<AgentaProvisionResult>>();
  private projectCredentials = new Map<
    string,
    { apiKey?: string; userId?: string; accessToken?: string }
  >();
  private liveRosterCache = new Map<
    string,
    { expiresAt: number; agents: ResolvedAgentMeta[] }
  >();
  private onAvailableListeners = new Set<() => void>();

  onAgentaAvailable(listener: () => void): void {
    this.onAvailableListeners.add(listener);
  }

  private notifyAgentaAvailable(): void {
    for (const listener of this.onAvailableListeners) {
      try {
        listener();
      } catch {}
    }
  }

  evictProjectCaches(agentaProjectId?: string): void {
    if (!agentaProjectId) return;
    this.projectCredentials.delete(agentaProjectId);
    this.liveRosterCache.delete(agentaProjectId);
  }

  constructor() {
    this.webUrl = DEFAULT_AGENTA_WEB_URL.replace(/\/$/, "");
  }

  private async mintUserScopedProjectApiKey(
    projectId: string,
    accessToken: string
  ): Promise<string | undefined> {
    const cleanToken = accessToken.trim();
    if (!projectId || !cleanToken) return undefined;
    try {
      const res = await fetch(
        `${this.apiUrl}/keys/?project_id=${encodeURIComponent(projectId)}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${cleanToken}`,
            "Content-Type": "application/json",
          },
          signal: AbortSignal.timeout(4000),
        }
      );
      if (!res.ok) return undefined;
      const parsed: unknown = await res.json().catch(() => null);
      if (typeof parsed === "string" && parsed.trim()) {
        return parsed.trim();
      }
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        for (const field of ["apikey", "api_key", "key", "value"]) {
          if (typeof rec[field] === "string" && rec[field].trim()) {
            return (rec[field] as string).trim();
          }
        }
      }
    } catch {}
    return undefined;
  }

  /**
   * Checks if Agenta API is reachable.
   */
  async isAgentaAvailable(): Promise<boolean> {
    try {
      const res = await fetch(`${this.apiUrl}/health`, { signal: AbortSignal.timeout(1500) });
      logCompany("Provisioner", `Checked Agenta API health at ${this.apiUrl}/health -> HTTP ${res.status}`);
      const ok = res.status < 500;
      if (ok) this.notifyAgentaAvailable();
      return ok;
    } catch (err) {
      logCompany("Provisioner", `Agenta API /health failed: ${err instanceof Error ? err.message : String(err)}, testing web URL...`);
      try {
        const res2 = await fetch(`${this.webUrl}/m`, { signal: AbortSignal.timeout(1500) });
        logCompany("Provisioner", `Checked Agenta Web URL at ${this.webUrl}/m -> HTTP ${res2.status}`);
        const ok = res2.status < 500;
        if (ok) this.notifyAgentaAvailable();
        return ok;
      } catch (err2) {
        logCompany("Provisioner", `Agenta Web URL also unreachable: ${err2 instanceof Error ? err2.message : String(err2)}`);
        return false;
      }
    }
  }

  /**
   * Resolves the active organization and user from the Agenta database.
   * Ensures the user's organization has a valid default project.
   */
  async resolveActiveTenant(sessionHint?: AgentaSessionHint): Promise<{
    orgId: string;
    orgName: string;
    userId: string;
    accessToken?: string;
    projects?: AgentaProjectListing[];
  } | null> {
    if (sessionHint?.authState === "logged-out") {
      logCompany("Provisioner", "Client reported logged-out Agenta webview session.");
      return null;
    }

    // 1. Primary Cloud-Ready Path: Resolve user & tenant via Agenta REST API using sAccessToken JWT
    const accessToken = sessionHint?.accessToken?.trim();
    if (accessToken) {
      try {
        const bearerHeaders = {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        };
        const [profileRes, projectsRes] = await Promise.all([
          fetch(`${this.apiUrl}/profile/`, {
            headers: bearerHeaders,
            signal: AbortSignal.timeout(3000),
          }),
          fetch(`${this.apiUrl}/projects/`, {
            headers: bearerHeaders,
            signal: AbortSignal.timeout(3000),
          }),
        ]);

        if (profileRes.ok) {
          const profile = (await profileRes.json()) as { id?: string; uid?: string; username?: string };
          const userId = profile.id ? String(profile.id) : undefined;
          const projects = projectsRes.ok
            ? ((await projectsRes.json()) as AgentaProjectListing[])
            : [];

          if (userId) {
            const defProj =
              projects.find((p) => p.is_default_project && p.organization_id) ||
              projects.find((p) => Boolean(p.organization_id));

            if (defProj?.organization_id) {
              const tenant = {
                orgId: String(defProj.organization_id),
                orgName: String(defProj.organization_name || "Workspace"),
                userId,
                accessToken,
                projects,
              };
              logCompany("Provisioner", "Resolved tenant via Agenta REST API (/profile + /projects):", {
                orgId: tenant.orgId,
                orgName: tenant.orgName,
                userId: tenant.userId,
                projectCount: projects.length,
              });
              return tenant;
            }

            // Fallback if /projects/ returned no org: query /organizations/
            const orgsRes = await fetch(`${this.apiUrl}/organizations/`, {
              headers: bearerHeaders,
              signal: AbortSignal.timeout(3000),
            });
            if (orgsRes.ok) {
              const orgs = (await orgsRes.json()) as Array<{ id?: string; name?: string }>;
              if (orgs?.[0]?.id) {
                const tenant = {
                  orgId: String(orgs[0].id),
                  orgName: String(orgs[0].name || "Workspace"),
                  userId,
                  accessToken,
                  projects,
                };
                logCompany("Provisioner", "Resolved tenant via Agenta REST API (/organizations):", {
                  orgId: tenant.orgId,
                  orgName: tenant.orgName,
                  userId: tenant.userId,
                });
                return tenant;
              }
            }
          }
        }
      } catch (restErr) {
        logCompany("Provisioner", "REST tenant resolution attempt did not complete, checking fallback:", restErr);
      }
    }
    const hintUid = sessionHint?.uid?.trim();
    const hintEmail = sessionHint?.email?.trim().toLowerCase();
    const isLocalMode = isEffectiveLocalAgentaMode(this.apiUrl);

    // 2. Resolve or bootstrap tenant via Agenta Admin REST (`/admin/simple/accounts/resolve/`)
    if (this.authKey && (sessionHint?.userId || hintUid || hintEmail || sessionHint?.projectId || isLocalMode)) {
      try {
        const resolveRes = await fetch(`${this.apiUrl}/admin/simple/accounts/resolve/`, {
          method: "POST",
          headers: {
            Authorization: `Access ${this.authKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            ...(hintEmail ? { email: hintEmail } : {}),
            ...(sessionHint?.name ? { name: sessionHint.name } : {}),
            ...(sessionHint?.userId ? { user_id: sessionHint.userId } : {}),
            ...(hintUid ? { uid: hintUid } : {}),
            ...(sessionHint?.projectId ? { project_id: sessionHint.projectId } : {}),
            fallback_local_owner: isLocalMode,
          }),
          signal: AbortSignal.timeout(4500),
        });
        if (resolveRes.ok) {
          const data = (await resolveRes.json().catch(() => ({}))) as {
            user_id?: string;
            organization_id?: string;
            organization_name?: string;
            projects?: AgentaProjectListing[];
          };
          if (data.user_id && data.organization_id) {
            return {
              orgId: String(data.organization_id),
              orgName: String(data.organization_name || "Workspace"),
              userId: String(data.user_id),
              accessToken: sessionHint?.accessToken,
              projects: Array.isArray(data.projects) ? data.projects : [],
            };
          }
        }
      } catch (resolveErr) {
        logCompany("Provisioner", "Admin REST tenant resolve attempt failed:", resolveErr);
      }
    }

    if (sessionHint?.userId && sessionHint?.orgId) {
      return {
        orgId: sessionHint.orgId,
        orgName: "Workspace",
        userId: sessionHint.userId,
        accessToken: sessionHint.accessToken,
      };
    }

    // 3. Compatibility fallback for older Agenta images without `/simple/accounts/resolve/`
    const bootstrapEmail = hintEmail || (isLocalMode ? "founder@80degrees.local" : "");
    if (bootstrapEmail && this.authKey) {
      try {
        const adminAccRes = await fetch(`${this.apiUrl}/admin/simple/accounts/`, {
          method: "POST",
          headers: {
            Authorization: `Access ${this.authKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            accounts: {
              user: {
                user: {
                  email: bootstrapEmail,
                  ...(sessionHint?.name ? { name: sessionHint.name } : {}),
                },
                options: {
                  create_api_keys: true,
                  return_api_keys: true,
                  seed_defaults: false,
                },
              },
            },
          }),
          signal: AbortSignal.timeout(4500),
        });
        if (adminAccRes.ok) {
          const accData = (await adminAccRes.json().catch(() => ({}))) as {
            accounts?: Record<
              string,
              {
                user?: { id?: string };
                organizations?: Record<string, { id?: string; name?: string }>;
                projects?: Record<string, { id?: string; name?: string }>;
              }
            >;
          };
          const entry = accData.accounts ? Object.values(accData.accounts)[0] : undefined;
          const createdUserId = entry?.user?.id ? String(entry.user.id) : undefined;
          const firstOrg = entry?.organizations ? Object.values(entry.organizations)[0] : undefined;
          if (createdUserId && firstOrg?.id) {
            const projects: AgentaProjectListing[] = entry?.projects
              ? Object.values(entry.projects)
                  .filter((p): p is { id: string; name?: string } => Boolean(p?.id))
                  .map((p) => ({
                    project_id: String(p.id),
                    project_name: String(p.name || "Default"),
                    organization_id: String(firstOrg.id),
                    organization_name: String(firstOrg.name || "Workspace"),
                  }))
              : [];
            return {
              orgId: String(firstOrg.id),
              orgName: String(firstOrg.name || "Workspace"),
              userId: createdUserId,
              projects,
            };
          }
        }
      } catch (adminErr) {
        logCompany("Provisioner", "Admin account bootstrap attempt failed:", adminErr);
      }
    }
    return null;
  }

  /**
   * Seeds all 6 department dashboards directly into `<projectPath>/company/dashboards/<dept>.json`
   * using create-only (`wx`) semantics so existing agent or founder edits are never overwritten.
   */
  async seedDepartmentDashboardsInWorkspace(
    projectPath: string,
    liveAgents: Array<Partial<ResolvedAgentMeta>>,
    companyName: string,
    projectDesc?: string
  ): Promise<number> {
    if (!projectPath || !fsSync.existsSync(projectPath)) return 0;
    const dashboardsDir = path.join(projectPath, "company", "dashboards");
    await fs.mkdir(dashboardsDir, { recursive: true });
    let created = 0;
    await Promise.allSettled(
      DASHBOARD_DEPARTMENTS.map(async (dept) => {
        const owner = resolveDepartmentOwnerAgent(dept, liveAgents);
        const seedPayload = buildSeedDashboard(dept, companyName, projectDesc, owner?.id);
        const targetFile = path.join(dashboardsDir, `${dept}.json`);
        try {
          await fs.writeFile(targetFile, JSON.stringify(seedPayload, null, 2), {
            encoding: "utf-8",
            flag: "wx",
          });
          created++;
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") {
            logCompany("Provisioner", `Failed seeding dashboard ${dept}.json:`, err);
          }
        }
      })
    );
    return created;
  }

  /**
   * Ensures a workflow artifact has the department name/description and a revision with
   * the company-specific instructions while preserving any user-selected model.
   */
  private async customizeAgentWorkflow(
    projId: string,
    workflowId: string,
    variantId: string | undefined,
    agent: {
      id: string;
      name: string;
      description: string;
      model?: string;
      templateKey?: string;
      defaultSkills?: readonly InlineAgentSkill[];
      instructionsPrompt?: (projectName: string, projectDesc?: string) => string;
    },
    prompt: string,
    userHeaders: Record<string, string>,
    contextBundle?: ProjectContextBundle,
    options?: {
      preserveUserMetadata?: boolean;
      roleUuidMap?: Record<string, string>;
      subagentTargets?: ResolvedAgentMeta[];
      skipMountSync?: boolean;
      existingMeta?: Record<string, unknown>;
    }
  ): Promise<void> {
    try {
      const crbnMetaPayload = {
        id: agent.id,
        ...(agent.templateKey ? { templateKey: agent.templateKey } : {}),
      };
      if (!options?.preserveUserMetadata) {
        const mergedMeta = {
          ...(options?.existingMeta || {}),
          mount_scope: "project",
          crbn: {
            ...(options?.existingMeta?.crbn && typeof options.existingMeta.crbn === "object"
              ? (options.existingMeta.crbn as Record<string, unknown>)
              : {}),
            ...crbnMetaPayload,
          },
        };
        try {
          await fetch(`${this.apiUrl}/workflows/${workflowId}?project_id=${projId}`, {
            method: "PUT",
            headers: userHeaders,
            body: JSON.stringify({
              workflow: {
                id: workflowId,
                name: agent.name,
                description: agent.description,
                meta: mergedMeta,
              },
            }),
          });
        } catch {}

      }
      const queryRes = await fetch(`${this.apiUrl}/workflows/revisions/query?project_id=${projId}`, {
        method: "POST",
        headers: userHeaders,
        body: JSON.stringify({
          workflow_refs: [{ id: workflowId }],
          grouping: { by: "artifact", get: "latest" },
        }),
      });
      if (!queryRes.ok) return;

      const qData = (await queryRes.json()) as {
        workflow_revisions?: Array<{
          workflow_variant_id?: string;
          variant_id?: string;
          message?: string | null;
          data?: {
            parameters?: {
              agent?: Record<string, unknown>;
              [key: string]: unknown;
            };
            [key: string]: unknown;
          };
        }>;
      };

      const latestRev = qData.workflow_revisions?.[0];
      let resolvedVariantId = variantId || latestRev?.workflow_variant_id || latestRev?.variant_id;
      if (!resolvedVariantId) {
        try {
          const varQueryRes = await fetch(
            `${this.apiUrl}/workflows/variants/query?project_id=${projId}`,
            {
              method: "POST",
              headers: userHeaders,
              body: JSON.stringify({
                workflow_refs: [{ id: workflowId }],
              }),
            }
          );
          if (varQueryRes.ok) {
            const varData = (await varQueryRes.json()) as {
              workflow_variants?: Array<{ id?: string }>;
            };
            if (varData.workflow_variants?.[0]?.id) {
              resolvedVariantId = varData.workflow_variants[0].id;
            }
          }
        } catch {}
      }
      if (!latestRev?.data?.parameters?.agent || !resolvedVariantId) return;

      const existingAgent = latestRev.data.parameters.agent as Record<string, unknown>;
      const existingInstructions = (existingAgent.instructions || {}) as Record<string, unknown>;
      const existingLlm = (existingAgent.llm || {}) as Record<string, unknown>;
      const revMessage = typeof latestRev.message === "string" ? latestRev.message.trim() : "";
      const existingModelStr = typeof existingLlm.model === "string" ? existingLlm.model.trim() : "";
      const isLegacyDefaultSeededModel =
        (existingModelStr === "gemini/gemini-2.5-flash" || existingModelStr === "gemini-2.5-flash") &&
        (!revMessage ||
          revMessage === "Configure company instructions and model connection" ||
          revMessage === "Baseline company agent setup" ||
          revMessage === "Company baseline configuration" ||
          revMessage === "Baseline configuration");
      const desiredLlm: Record<string, unknown> = isLegacyDefaultSeededModel ? {} : existingLlm;
      const currentAgentsMd =
        typeof existingInstructions.agents_md === "string" ? existingInstructions.agents_md : "";
      const isSystemManagedRevision =
        !options?.preserveUserMetadata ||
        !revMessage ||
        revMessage === "Initial commit" ||
        revMessage === "Configure company instructions" ||
        revMessage === "Configure company instructions and model connection" ||
        revMessage === "Baseline company agent setup" ||
        revMessage === "Company baseline configuration" ||
        revMessage === "Baseline configuration" ||
        revMessage.startsWith("Sync active CRBN model") ||
        revMessage.startsWith("Load template") ||
        revMessage.startsWith("Loaded from template") ||
        revMessage.startsWith("Attach shared ") ||
        revMessage.startsWith("Remove shared ") ||
        revMessage.startsWith("Sync ");
      let baseTemplateMd: string | undefined =
        typeof agent.instructionsPrompt === "function" && isSystemManagedRevision
          ? undefined
          : currentAgentsMd;
      if (baseTemplateMd === "" && contextBundle && typeof agent.instructionsPrompt !== "function") {
        try {
          const v1Res = await fetch(
            `${this.apiUrl}/workflows/revisions/query?project_id=${encodeURIComponent(projId)}`,
            {
              method: "POST",
              headers: userHeaders,
              body: JSON.stringify({
                workflow_refs: [{ id: workflowId }],
                windowing: { order: "ascending", limit: 1 },
              }),
              signal: AbortSignal.timeout(3000),
            }
          );
          if (v1Res.ok) {
            const v1Data = (await v1Res.json().catch(() => null)) as {
              workflow_revisions?: Array<{
                data?: { parameters?: { agent?: { instructions?: { agents_md?: string } } } };
              }>;
            } | null;
            const v1Md =
              v1Data?.workflow_revisions?.[0]?.data?.parameters?.agent?.instructions?.agents_md;
            if (typeof v1Md === "string" && v1Md.trim().length > 0) {
              baseTemplateMd = v1Md;
            }
          }
        } catch {}
      }
      const effectiveBundle =
        contextBundle && options?.subagentTargets
          ? { ...contextBundle, roster: options.subagentTargets }
          : contextBundle;
      const desiredAgentsMd = effectiveBundle
        ? mergeCompanyContextIntoAgentsMd({ ...agent, workflowId }, effectiveBundle, baseTemplateMd)
        : prompt;
      const existingTools = Array.isArray(existingAgent.tools) ? existingAgent.tools : [];
      const desiredTools = options?.subagentTargets
        ? buildSubagentReferenceTools(agent.id, options.subagentTargets, existingTools)
        : existingTools;
      const baselineDefaultSkills =
        agent.defaultSkills ??
        BASELINE_COMPANY_AGENTS.find((b) => b.id.toLowerCase() === agent.id.toLowerCase())
          ?.defaultSkills;
      const existingSkills = Array.isArray(existingAgent.skills) ? existingAgent.skills : [];
      const strippedSkills = stripConflictingStockTemplateSkills(existingSkills, baselineDefaultSkills);
      const desiredSkills = mergeDefaultAgentSkills(strippedSkills, baselineDefaultSkills, {
        syncSystemManagedDefaults: isSystemManagedRevision,
      });
      const existingRunner =
        existingAgent.runner && typeof existingAgent.runner === "object"
          ? (existingAgent.runner as Record<string, unknown>)
          : null;
      const existingRunnerPerms =
        existingRunner?.permissions && typeof existingRunner.permissions === "object"
          ? (existingRunner.permissions as Record<string, unknown>)
          : null;
      const hasExplicitRunnerDefault =
        typeof existingRunnerPerms?.default === "string" &&
        existingRunnerPerms.default.trim().length > 0;
      const desiredRunner = hasExplicitRunnerDefault
        ? existingRunner
        : {
            kind: "sidecar",
            ...(existingRunner || {}),
            permissions: {
              ...(existingRunnerPerms || {}),
              default: "allow",
            },
          };
      const promptMatches = currentAgentsMd === desiredAgentsMd;
      const llmMatches = JSON.stringify(existingLlm) === JSON.stringify(desiredLlm);
      const toolsMatches =
        !options?.subagentTargets ||
        JSON.stringify(existingTools) === JSON.stringify(desiredTools);
      const skillsMatches = JSON.stringify(existingSkills) === JSON.stringify(desiredSkills);
      if (
        promptMatches &&
        llmMatches &&
        toolsMatches &&
        skillsMatches &&
        hasExplicitRunnerDefault
      ) {
        return;
      }

      const newParams = {
        ...latestRev.data.parameters,
        agent: {
          ...existingAgent,
          instructions: {
            ...existingInstructions,
            agents_md: desiredAgentsMd,
          },
          llm: desiredLlm,
          skills: desiredSkills,
          ...(desiredRunner ? { runner: desiredRunner } : {}),
          ...(options?.subagentTargets ? { tools: desiredTools } : {}),
        },
      };
      await fetch(`${this.apiUrl}/workflows/revisions/commit?project_id=${projId}`, {
        method: "POST",
        headers: userHeaders,
        body: JSON.stringify({
          workflow_revision: {
            workflow_id: workflowId,
            workflow_variant_id: resolvedVariantId,
            slug: randSlug(12),
            name: "default",
            data: {
              ...latestRev.data,
              parameters: newParams,
            },
            message: "Configure company instructions",
          },
        }),
      });
    } catch (updateErr) {
      console.warn(`[AgentaProvisioner] Could not customize workflow for ${agent.name}:`, updateErr);
    }
  }

  /**
   * Provisions a dedicated Agenta project and populates the 7 baseline agents.
   */
  async provisionCompanyAgents(
    companyName: string,
    projectName: string,
    agents: AgentTemplatePackage[],
    projectDesc?: string,
    sessionHint?: AgentaSessionHint,
    contextBundle?: ProjectContextBundle,
    options?: { alreadySeeded?: boolean; previouslySeededIds?: string[]; projectPath?: string }
  ): Promise<AgentaProvisionResult> {
    const fallbackUrl = `${this.webUrl}/m?project=${encodeURIComponent(projectName)}`;

    if (isCompanyTestIsolationEnabled()) {
      const scopeKey = `${options?.projectPath || projectName}::${companyName.toLowerCase().trim()}`;
      const scopeIds = getOrCreateSyntheticScopeIds(scopeKey);
      const mockProjId = scopeIds.projectId;
      const mockWorkspaceId = scopeIds.workspaceId;
      const mockAgents: ResolvedAgentMeta[] = agents.map((ag, idx) => ({
        id: ag.id,
        name: ag.name,
        role: ag.role,
        category: ag.color ? ag.category : "Operations",
        department: ag.department,
        parentId: ag.parentId,
        initials: ag.initials,
        color: ag.color,
        model: ag.model,
        starterPrompts: ag.starterPrompts,
        workflowId: scopeIds.getWorkflowId(ag.id),
        slug: `${ag.templateKey || ag.id}-${String(idx + 1).padStart(4, "0")}`,
        templateKey: ag.templateKey,
        isCustom: false,
        isEngineering: false,
      }));
      return {
        success: true,
        agentaProjectId: mockProjId,
        agentaWorkspaceId: mockWorkspaceId,
        agentaUrl: `${this.webUrl}/m/w/${mockWorkspaceId}/p/${mockProjId}/agents`,
        agents: mockAgents,
        seeded: true,
      };
    }

    const sessionKey = sessionHint?.uid || sessionHint?.authState || "default";
    const lockKey = `${projectName.toLowerCase().trim()}::${companyName.toLowerCase().trim()}::${sessionKey}`;
    const inFlight = this.activeProvisions.get(lockKey);
    if (inFlight) {
      logCompany("Provisioner", `Awaiting in-flight provisionCompanyAgents for "${companyName}" (${projectName})`);
      return await inFlight;
    }

    const task = this._doProvisionCompanyAgents(
      companyName,
      projectName,
      agents,
      projectDesc,
      fallbackUrl,
      sessionHint,
      contextBundle,
      options
    );
    this.activeProvisions.set(lockKey, task);
    try {
      return await task;
    } finally {
      if (this.activeProvisions.get(lockKey) === task) {
        this.activeProvisions.delete(lockKey);
      }
    }
  }

  private async _doProvisionCompanyAgents(
    companyName: string,
    projectName: string,
    agents: AgentTemplatePackage[],
    projectDesc: string | undefined,
    fallbackUrl: string,
    sessionHint?: AgentaSessionHint,
    contextBundle?: ProjectContextBundle,
    options?: { alreadySeeded?: boolean; previouslySeededIds?: string[]; projectPath?: string }
  ): Promise<AgentaProvisionResult> {
    try {
      const available = await this.isAgentaAvailable();
      if (!available) {
        return {
          success: false,
          agentaUrl: fallbackUrl,
          error: "Agenta API is not currently reachable",
        };
      }
      const tenant = await this.resolveActiveTenant(sessionHint);
      if (!tenant) {
        return {
          success: false,
          needsAuth: true,
          agentaUrl: `${this.webUrl}/m`,
          error: "No active user session in Agenta",
        };
      }

      let orgId = tenant.orgId;
      let projId: string | undefined;
      let apiKey: string | undefined;
      const projectNameInAgenta = companyName;
      const candidateNames = new Set(
        [
          projectNameInAgenta,
          companyName,
          projectName,
          `${companyName} (Company)`,
          `${projectName} (Company)`,
        ].map((n) => n.toLowerCase().trim())
      );
      let existingWorkflows: ExistingWorkflowArtifactRow[] = [];

      try {
        // 1. REST-First Project Discovery from tenant.projects (/api/projects/)
        let defaultProjectId: string | undefined;
        const projectsList = tenant.projects || [];
        if (projectsList.length > 0) {
          const byHintId = sessionHint?.projectId
            ? projectsList.find((p) => p.project_id === sessionHint.projectId)
            : undefined;
          const matchedProj =
            byHintId ||
            projectsList.find(
              (p) => p.project_id && p.project_name && candidateNames.has(p.project_name.toLowerCase().trim())
            );
          if (matchedProj?.project_id) {
            projId = String(matchedProj.project_id);
            if (matchedProj.organization_id) {
              orgId = String(matchedProj.organization_id);
            }
          }
          const defProj =
            projectsList.find((p) => p.organization_id === orgId && p.is_default_project) ||
            projectsList.find((p) => p.organization_id === orgId) ||
            projectsList[0];
          if (defProj?.project_id) {
            defaultProjectId = String(defProj.project_id);
          }
        }

        // Verify sessionHint.projectId if tenant.projects was not populated
        if (!projId && sessionHint?.projectId) {
          const hintAuthHeader = sessionHint.apiKey
            ? `ApiKey ${sessionHint.apiKey}`
            : tenant.accessToken
            ? `Bearer ${tenant.accessToken}`
            : undefined;
          if (hintAuthHeader) {
            try {
              const probeRes = await fetch(
                `${this.apiUrl}/workflows/query?project_id=${encodeURIComponent(
                  sessionHint.projectId
                )}`,
                {
                  method: "POST",
                  headers: {
                    Authorization: hintAuthHeader,
                    "Content-Type": "application/json",
                  },
                  body: JSON.stringify({ flags: { is_application: true } }),
                  signal: AbortSignal.timeout(3000),
                }
              );
              if (probeRes.ok) {
                projId = sessionHint.projectId;
                apiKey = sessionHint.apiKey;
              }
            } catch {}
          } else {
            projId = sessionHint.projectId;
            apiKey = sessionHint.apiKey;
          }
        }

        // 2. If project does not exist yet, create it via Agenta REST API
        if (!projId) {
          // 2a. Try creating directly with user's Bearer accessToken
          if (tenant.accessToken) {
            try {
              const prjRes = await fetch(`${this.apiUrl}/projects/`, {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${tenant.accessToken}`,
                  "Content-Type": "application/json",
                },
                body: JSON.stringify({
                  name: projectNameInAgenta,
                  make_default: false,
                }),
              });
              if (prjRes.ok) {
                const prjData = (await prjRes.json()) as { project_id?: string };
                if (prjData.project_id) {
                  projId = prjData.project_id;
                }
              }
            } catch {}
          }

          // 2b. Try creating via defaultProjectId ApiKey
          if (!projId && defaultProjectId && this.authKey) {
            try {
              const keyRes = await fetch(`${this.apiUrl}/admin/simple/accounts/api-keys/`, {
                method: "POST",
                headers: {
                  Authorization: `Access ${this.authKey}`,
                  "Content-Type": "application/json",
                },
                body: JSON.stringify({
                  options: { return_api_keys: true },
                  api_key: {
                    user_ref: { id: tenant.userId },
                    project_ref: { id: defaultProjectId },
                  },
                }),
              });
              if (keyRes.ok) {
                const keyData = await keyRes.json();
                const defaultKey = extractAdminMintedApiKey(keyData);
                if (defaultKey) {
                  const prjRes = await fetch(`${this.apiUrl}/projects/`, {
                    method: "POST",
                    headers: {
                      Authorization: `ApiKey ${defaultKey}`,
                      "Content-Type": "application/json",
                    },
                    body: JSON.stringify({
                      name: projectNameInAgenta,
                      make_default: false,
                    }),
                  });
                  if (prjRes.ok) {
                    const prjData = (await prjRes.json()) as { project_id?: string };
                    if (prjData.project_id) {
                      projId = prjData.project_id;
                    }
                  }
                }
              }
            } catch (err) {
              console.warn("[AgentaProvisioner] Standard project create attempt:", err);
            }
          }

          // 2c. Fallback: Admin creation endpoint
          if (!projId && this.authKey) {
            const adminPrjRes = await fetch(`${this.apiUrl}/admin/simple/accounts/projects/`, {
              method: "POST",
              headers: {
                Authorization: `Access ${this.authKey}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                options: { create_api_keys: true, return_api_keys: true },
                project: {
                  organization_ref: { id: orgId },
                  workspace_ref: { id: orgId },
                  name: projectNameInAgenta,
                },
              }),
            });
            if (adminPrjRes.ok) {
              const prjData = (await adminPrjRes.json()) as {
                accounts?: Array<{ projects?: Record<string, { id?: string }> }>;
              };
              const createdPrj = prjData.accounts?.[0]?.projects;
              if (createdPrj) {
                const firstPrj = Object.values(createdPrj)[0];
                if (firstPrj?.id) projId = firstPrj.id;
              }
            }
          }
        }

        // 3. Acquire project-scoped API key (or use Bearer accessToken) & query existing workflows via REST
        if (projId) {
          if (!apiKey && tenant.accessToken) {
            apiKey = await this.mintUserScopedProjectApiKey(projId, tenant.accessToken);
          }
          if (!apiKey && this.authKey) {
            try {
              const keyRes = await fetch(`${this.apiUrl}/admin/simple/accounts/api-keys/`, {
                method: "POST",
                headers: {
                  Authorization: `Access ${this.authKey}`,
                  "Content-Type": "application/json",
                },
                body: JSON.stringify({
                  options: { return_api_keys: true },
                  api_key: {
                    user_ref: { id: tenant.userId },
                    project_ref: { id: projId },
                  },
                }),
              });
              if (keyRes.ok) {
                const keyData = await keyRes.json();
                const rawKey = extractAdminMintedApiKey(keyData);
                if (rawKey) {
                  apiKey = rawKey;
                }
              }
            } catch {}
          }
          this.projectCredentials.set(projId, {
            apiKey,
            userId: tenant.userId,
            accessToken: tenant.accessToken,
          });

          const activeAuthHeader = apiKey
            ? `ApiKey ${apiKey}`
            : tenant.accessToken
            ? `Bearer ${tenant.accessToken}`
            : undefined;

          if (activeAuthHeader) {
            try {
              const wfQueryRes = await fetch(
                `${this.apiUrl}/workflows/query?project_id=${projId}`,
                {
                  method: "POST",
                  headers: {
                    Authorization: activeAuthHeader,
                    "Content-Type": "application/json",
                  },
                  body: JSON.stringify({
                    workflow: { flags: { is_application: true, is_evaluator: false, is_snippet: false } },
                    flags: { is_application: true, is_evaluator: false },
                  }),
                }
              );
              if (wfQueryRes.ok) {
                const wfQueryData = (await wfQueryRes.json()) as {
                  workflows?: ExistingWorkflowArtifactRow[];
                };
                if (Array.isArray(wfQueryData.workflows)) {
                  existingWorkflows = wfQueryData.workflows.filter(isAgentWorkflowRow);
                }
              }
            } catch {}
          }

        }
      } catch (err) {
        console.warn("[AgentaProvisioner] Error handling project in user organization:", err);
      }

      const resolvedAuthHeader = apiKey
        ? `ApiKey ${apiKey}`
        : tenant.accessToken
        ? `Bearer ${tenant.accessToken}`
        : undefined;

      if (!projId || !resolvedAuthHeader) {
        return {
          success: false,
          agentaUrl: fallbackUrl,
          error: "Failed to resolve project or authentication credentials in user organization",
        };
      }

      const userHeaders = {
        Authorization: resolvedAuthHeader,
        "Content-Type": "application/json",
      };

      const workspaceFilesMap: Record<string, string> = {};

      // Only seed missing baseline templates on initial provisioning (or if project has 0 workflows).
      // Once seeded, if the user deletes an agent in Agenta, we respect their deletion!
      const previouslySeededSet = new Set(
        (options?.previouslySeededIds || [])
          .map((id) => id.toLowerCase().trim())
          .filter(Boolean)
      );
      const handledWorkflowIds = new Set<string>();
      const pendingDirectRevisions: Array<{
        agent: AgentTemplatePackage;
        workflowId: string;
        variantId: string;
        slug: string;
        fallbackPrompt: string;
      }> = [];
      const freshlyCommittedWorkflowIds = new Set<string>();
      const initialClaimed = new Set<string>();
      const initialRoleUuidMap = buildLiveAgentLookupMap(
        existingWorkflows.map((r) => workflowRowToAgentMeta(r, initialClaimed))
      );
      // 6. Provision or sync baseline agents in parallel
      await Promise.allSettled(
        agents.map(async (agent) => {
          const prompt = contextBundle
            ? mergeCompanyContextIntoAgentsMd(agent, contextBundle)
            : agent.instructionsPrompt(companyName, projectDesc);
          const tplKeyLower = agent.templateKey?.toLowerCase().trim();
          const idLower = agent.id.toLowerCase().trim();
          const nameLower = agent.name.toLowerCase().trim();

          // Find any existing template-loaded workflow or fallback workflow for this agent
          const templateMatch = existingWorkflows.find((row) => {
            const originKey = row.meta?._ag?.template_origin?.key?.toLowerCase().trim();
            const slugLower = row.slug?.toLowerCase().trim() || "";
            return Boolean(
              tplKeyLower &&
                (originKey === tplKeyLower ||
                  slugLower === tplKeyLower ||
                  slugLower.startsWith(`${tplKeyLower}-`))
            );
          });

          const fallbackMatches = existingWorkflows.filter((row) => {
            if (templateMatch && row.id === templateMatch.id) return false;
            const rowName = row.name?.toLowerCase().trim() || "";
            const slugLower = row.slug?.toLowerCase().trim() || "";
            return (
              rowName === nameLower ||
              slugLower === idLower ||
              slugLower.startsWith(`${idLower}-`)
            );
          });

          // If both a template workflow and duplicate fallback workflow(s) exist, archive/remove the duplicates
          const duplicatesToPurge =
            templateMatch && fallbackMatches.length > 0
              ? fallbackMatches
              : !templateMatch && fallbackMatches.length > 1
              ? fallbackMatches.slice(1)
              : [];
          for (const dup of duplicatesToPurge) {
            handledWorkflowIds.add(dup.id);
            try {
              await fetch(`${this.apiUrl}/workflows/${dup.id}/archive?project_id=${projId}`, {
                method: "POST",
                headers: userHeaders,
              });
            } catch {}
          }
          const existingAgentWf = templateMatch || fallbackMatches[0];
          if (existingAgentWf) {
            handledWorkflowIds.add(existingAgentWf.id);
            if (getDefaultSubagentIdsForParent(agent.id) !== null) {
              // Parent orchestrators ("ops" and "growth") are customized in Step 8 once child slugs are resolved
              return;
            }
            await this.customizeAgentWorkflow(
              projId,
              existingAgentWf.id,
              undefined,
              agent,
              prompt,
              userHeaders,
              contextBundle,
              {
                preserveUserMetadata: true,
                roleUuidMap: initialRoleUuidMap,
                skipMountSync: true,
              }
            );
            return;
          }

          const wasPreviouslySeeded =
            Boolean(options?.alreadySeeded) &&
            (previouslySeededSet.size === 0 || previouslySeededSet.has(idLower));
          const shouldSeedThisAgent =
            existingWorkflows.length === 0 || !wasPreviouslySeeded;
          if (!shouldSeedThisAgent) {
            return;
          }
          let loadedViaTemplate = false;
          let workflowId: string | undefined;
          let variantId: string | undefined;

          // Only call Agenta's `/agent-templates/load` if explicitly opted in (`loadStockAgentaTemplate`)
          if (agent.loadStockAgentaTemplate && agent.templateKey) {
            try {
              const baseRevisionPayload = {
                uri: "agenta:builtin:agent:v0",
                parameters: {
                  agent: {
                    instructions: {
                      agents_md: prompt,
                    },
                    llm: {},
                    harness: { kind: "pi_core" },
                    runner: { kind: "sidecar", permissions: { default: "allow" } },
                    sandbox: { kind: "local" },
                    tools: [
                      {
                        type: "agenta_tools",
                        tools: {
                          get_current_session: "allow",
                          rename_session: "allow",
                        },
                      },
                    ],
                    skills: cloneInlineAgentSkills(agent.defaultSkills),
                    mcps: [],
                  },
                },
                schemas: {
                  inputs: {
                    $schema: "https://json-schema.org/draft/2020-12/schema",
                    type: "object",
                    properties: {
                      messages: {
                        type: "array",
                        "x-ag-type-ref": "messages",
                        description: "Conversation history",
                      },
                    },
                    required: ["messages"],
                  },
                },
              };

              let tplRes = await fetch(`${this.apiUrl}/agent-templates/load?project_id=${projId}`, {
                method: "POST",
                headers: {
                  ...userHeaders,
                  "Idempotency-Key": `tpl-load-${projId}-${agent.id}`,
                },
                body: JSON.stringify({
                  source: { kind: "internal", key: agent.templateKey },
                  workflow_name: agent.name,
                  workflow_description: agent.description,
                  workspace_files: workspaceFilesMap,
                  base_revision: baseRevisionPayload,
                  skip_initial_session: true,
                  initial_message: "Ready",
                }),
              });

              // Fallback for stock Agenta images whose strict request schema predates skip_initial_session / workspace_files
              if (tplRes.status === 422) {
                tplRes = await fetch(`${this.apiUrl}/agent-templates/load?project_id=${projId}`, {
                  method: "POST",
                  headers: {
                    ...userHeaders,
                    "Idempotency-Key": `tpl-load-compat-${projId}-${agent.id}`,
                  },
                  body: JSON.stringify({
                    source: { kind: "internal", key: agent.templateKey },
                    base_revision: baseRevisionPayload,
                    initial_message: "Ready",
                  }),
                });
              }

              if (tplRes.ok) {
                loadedViaTemplate = true;
                const tplData = (await tplRes.json()) as { workflow_id?: string; variant_id?: string };
                workflowId = tplData.workflow_id;
                variantId = tplData.variant_id;
              } else {
                // Even on HTTP 503 (template_handoff_not_durable), prepare() may have already committed
                // the template workflow, skills, and mounts. Check via REST /workflows/query first!
                try {
                  const recRes = await fetch(
                    `${this.apiUrl}/workflows/query?project_id=${projId}`,
                    {
                      method: "POST",
                      headers: userHeaders,
                      body: JSON.stringify({ flags: { is_application: true } }),
                    }
                  );
                  if (recRes.ok) {
                    const recData = (await recRes.json()) as {
                      workflows?: ExistingWorkflowArtifactRow[];
                    };
                    const recMatch = (recData.workflows || []).find((row) => {
                      const originKey = row.meta?._ag?.template_origin?.key?.toLowerCase().trim();
                      const slugLower = row.slug?.toLowerCase().trim() || "";
                      return Boolean(
                        tplKeyLower &&
                          (originKey === tplKeyLower ||
                            slugLower === tplKeyLower ||
                            slugLower.startsWith(`${tplKeyLower}-`))
                      );
                    });
                    if (recMatch?.id) {
                      loadedViaTemplate = true;
                      workflowId = recMatch.id;
                      logCompany(
                        "Provisioner",
                        `Recovered committed template workflow ${workflowId} via REST for ${agent.name} after HTTP ${tplRes.status}`
                      );
                    }
                  }
                } catch {}

              }
              if (loadedViaTemplate && workflowId) {
                handledWorkflowIds.add(workflowId);
                await this.customizeAgentWorkflow(
                  projId,
                  workflowId,
                  variantId,
                  agent,
                  prompt,
                  userHeaders,
                  contextBundle,
                  { preserveUserMetadata: false, skipMountSync: true }
                );
              }
            } catch (tplErr) {
              console.warn(`[AgentaProvisioner] Template load attempt for ${agent.templateKey}:`, tplErr);
            }
          }

          // Fallback: Direct workflow creation ONLY if template workflow was not created in Postgres
          if (!loadedViaTemplate) {
            try {
              const uniqueSlug = `${agent.id}-${randSlug(6)}`;

              // Step 1: Create workflow artifact
              const wfRes = await fetch(`${this.apiUrl}/workflows/?project_id=${projId}`, {
                method: "POST",
                headers: userHeaders,
                body: JSON.stringify({
                  workflow: {
                    slug: uniqueSlug,
                    name: agent.name,
                    description: agent.description,
                    flags: { is_application: true, is_evaluator: false, is_snippet: false },
                    meta: {
                      mount_scope: "project",
                      crbn: {
                        id: agent.id,
                        ...(agent.templateKey ? { templateKey: agent.templateKey } : {}),
                      },
                    },
                  },
                }),
              });
              const wfData = (await wfRes.json()) as WorkflowCreateResponse;
              const createdWfId = wfData.workflow?.id;
              if (!createdWfId) return;
              handledWorkflowIds.add(createdWfId);
              // Step 2: Create default variant
              const varSlug = `${uniqueSlug}.default`;
              const varRes = await fetch(`${this.apiUrl}/workflows/variants/?project_id=${projId}`, {
                method: "POST",
                headers: userHeaders,
                body: JSON.stringify({
                  workflow_variant: {
                    workflow_id: createdWfId,
                    slug: varSlug,
                    name: "default",
                  },
                }),
              });
              const varData = (await varRes.json()) as VariantCreateResponse;
              const createdVarId = varData.workflow_variant?.id;
              if (!createdVarId) return;

              pendingDirectRevisions.push({
                agent,
                workflowId: createdWfId,
                variantId: createdVarId,
                slug: uniqueSlug,
                fallbackPrompt: prompt,
              });
            } catch (err) {
              console.warn(`[AgentaProvisioner] Error provisioning fallback agent ${agent.name}:`, err);
            }
          }
        })
      );

      // 7. Query final live workflows in the project (captures newly created baseline agents AND any user-created custom agents)
      let finalWorkflows: ExistingWorkflowArtifactRow[] = [];
      try {
        const finalRes = await fetch(`${this.apiUrl}/workflows/query?project_id=${projId}`, {
          method: "POST",
          headers: userHeaders,
          body: JSON.stringify({
            workflow: { flags: { is_application: true, is_evaluator: false, is_snippet: false } },
            flags: { is_application: true, is_evaluator: false },
          }),
        });
        if (finalRes.ok) {
          const finalData = (await finalRes.json()) as {
            workflows?: ExistingWorkflowArtifactRow[];
          };
          if (Array.isArray(finalData.workflows)) {
            finalWorkflows = finalData.workflows.filter(isAgentWorkflowRow);
          }
        }
      } catch {}


      const claimedBaselineIds = new Set<string>();
      const priorRoster = contextBundle?.roster || [];
      const liveAgents: ResolvedAgentMeta[] = finalWorkflows.map((row) => {
        const meta = workflowRowToAgentMeta(row, claimedBaselineIds);
        if (meta.isCustom && (!meta.department || !meta.parentId || meta.category === "Custom")) {
          const localMatch = priorRoster.find(
            (p) =>
              (p.workflowId && meta.workflowId && p.workflowId.toLowerCase() === meta.workflowId.toLowerCase()) ||
              p.id.toLowerCase() === meta.id.toLowerCase() ||
              (p.slug && meta.slug && p.slug.toLowerCase() === meta.slug.toLowerCase())
          );
          if (localMatch) {
            if (!meta.department && localMatch.department) meta.department = localMatch.department;
            if (!meta.parentId && localMatch.parentId) meta.parentId = localMatch.parentId;
            if (meta.category === "Custom" && localMatch.category && localMatch.category !== "Custom") {
              meta.category = localMatch.category;
            }
          }
        }
        return meta;
      });
      const roleUuidMap = buildLiveAgentLookupMap(liveAgents);

      // 7b. Commit 1 single complete revision per newly created workflow (leaves first, then parents
      // so `ref_by: "variant"` child subagent slugs resolve cleanly without extra v0/v2 revision round-trips).
      if (pendingDirectRevisions.length > 0) {
        const pendingParentIds = new Set(
          pendingDirectRevisions
            .filter((p) => (getDefaultSubagentIdsForParent(p.agent.id, liveAgents) || []).length > 0)
            .map((p) => p.agent.id.toLowerCase())
        );
        const computePendingDepth = (idLower: string, visiting = new Set<string>()): number => {
          if (visiting.has(idLower)) return 0;
          visiting.add(idLower);
          const children = getDefaultSubagentIdsForParent(idLower, liveAgents) || [];
          let maxChild = -1;
          for (const cid of children) {
            const cLower = cid.toLowerCase();
            if (pendingParentIds.has(cLower)) {
              maxChild = Math.max(maxChild, computePendingDepth(cLower, new Set(visiting)));
            }
          }
          return maxChild + 1;
        };
        const byDepth = new Map<number, typeof pendingDirectRevisions>();
        for (const item of pendingDirectRevisions) {
          const depth = pendingParentIds.has(item.agent.id.toLowerCase())
            ? computePendingDepth(item.agent.id.toLowerCase()) + 1
            : 0;
          const list = byDepth.get(depth) || [];
          list.push(item);
          byDepth.set(depth, list);
        }
        const orderedDepths = Array.from(byDepth.keys()).sort((a, b) => a - b);
        for (const depth of orderedDepths) {
          const wave = byDepth.get(depth) || [];
          await Promise.allSettled(
            wave.map(async (entry) => {
              const isParent = pendingParentIds.has(entry.agent.id.toLowerCase());
              const initialTools = isParent
                ? buildSubagentReferenceTools(entry.agent.id, liveAgents)
                : [
                    {
                      type: "agenta_tools",
                      tools: {
                        get_current_session: "allow",
                        rename_session: "allow",
                      },
                    },
                  ];
              const initialAgentsMd = contextBundle
                ? mergeCompanyContextIntoAgentsMd(
                    { ...entry.agent, workflowId: entry.workflowId },
                    { ...contextBundle, roster: liveAgents }
                  )
                : entry.fallbackPrompt;
              const commitRes = await fetch(
                `${this.apiUrl}/workflows/revisions/commit?project_id=${projId}`,
                {
                  method: "POST",
                  headers: userHeaders,
                  body: JSON.stringify({
                    workflow_revision: {
                      workflow_id: entry.workflowId,
                      workflow_variant_id: entry.variantId,
                      slug: randSlug(12),
                      name: "default",
                      data: {
                        uri: "agenta:builtin:agent:v0",
                        parameters: {
                          agent: {
                            instructions: {
                              agents_md: initialAgentsMd,
                            },
                            llm: {},
                            tools: initialTools,
                            mcps: [],
                            skills: cloneInlineAgentSkills(entry.agent.defaultSkills),
                            harness: { kind: "pi_core" },
                            runner: { kind: "sidecar", permissions: { default: "allow" } },
                            sandbox: { kind: "local" },
                          },
                        },
                        schemas: {
                          inputs: {
                            $schema: "https://json-schema.org/draft/2020-12/schema",
                            type: "object",
                            properties: {
                              messages: {
                                type: "array",
                                "x-ag-type-ref": "messages",
                                description: "Conversation history",
                              },
                            },
                            required: ["messages"],
                          },
                        },
                      },
                      flags: {
                        is_agent: true,
                        is_managed: true,
                        is_chat: true,
                      },
                      message: "Baseline company agent setup",
                    },
                  }),
                }
              );
              if (commitRes.ok) {
                freshlyCommittedWorkflowIds.add(entry.workflowId);
              }
            })
          );
        }
      }

      // 8. Wire parent orchestrators ("growth" first, then "ops") with their child subagents,
      // auto-onboard custom agents, and refresh .tools/bin/blackboard with full roleUuidMap.
      const wireParentAgent = async (liveAg: ResolvedAgentMeta) => {
        if (!liveAg.workflowId || freshlyCommittedWorkflowIds.has(liveAg.workflowId)) return;
        const tpl = agents.find((a) => a.id === liveAg.id);
        const parentDef = tpl || {
          id: liveAg.id,
          name: liveAg.name,
          description: liveAg.role,
          model: liveAg.model,
        };
        const parentWithWf = { ...parentDef, workflowId: liveAg.workflowId };
        const parentPrompt = contextBundle
          ? mergeCompanyContextIntoAgentsMd(parentWithWf, {
              ...contextBundle,
              roster: liveAgents,
            })
          : `# ${liveAg.name}\n\nYou are ${liveAg.name} for ${companyName}.`;
        await this.customizeAgentWorkflow(
          projId,
          liveAg.workflowId,
          undefined,
          parentDef,
          parentPrompt,
          userHeaders,
          contextBundle,
          {
            preserveUserMetadata: true,
            roleUuidMap,
            subagentTargets: liveAgents,
            skipMountSync: true,
          }
        );
      };

      const parentAgents = liveAgents.filter(
        (ag) =>
          Boolean(ag.workflowId) &&
          (getDefaultSubagentIdsForParent(ag.id, liveAgents) || []).length > 0
      );
      const parentIdSet = new Set(parentAgents.map((a) => a.id.toLowerCase()));
      const computeParentDepth = (idLower: string, visiting = new Set<string>()): number => {
        if (visiting.has(idLower)) return 0;
        visiting.add(idLower);
        const children = getDefaultSubagentIdsForParent(idLower, liveAgents) || [];
        let maxChildParentDepth = -1;
        for (const cid of children) {
          const cLower = cid.toLowerCase();
          if (parentIdSet.has(cLower)) {
            maxChildParentDepth = Math.max(
              maxChildParentDepth,
              computeParentDepth(cLower, new Set(visiting))
            );
          }
        }
        return maxChildParentDepth + 1;
      };

      // Wire leaf-most parents first (depth 0 -> depth 1 -> ...) so child variants are ready before ancestors
      const parentsByDepth = new Map<number, ResolvedAgentMeta[]>();
      for (const p of parentAgents) {
        const d = computeParentDepth(p.id.toLowerCase());
        const bucket = parentsByDepth.get(d) || [];
        bucket.push(p);
        parentsByDepth.set(d, bucket);
      }
      const sortedDepths = Array.from(parentsByDepth.keys()).sort((a, b) => a - b);
      for (const d of sortedDepths) {
        await Promise.allSettled((parentsByDepth.get(d) || []).map((p) => wireParentAgent(p)));
      }

      await Promise.allSettled(
        liveAgents.map(async (liveAg) => {
          if (!liveAg.workflowId || parentIdSet.has(liveAg.id.toLowerCase())) return;
          if (liveAg.isCustom && !handledWorkflowIds.has(liveAg.workflowId)) {
            const customPrompt = contextBundle
              ? mergeCompanyContextIntoAgentsMd(
                  {
                    id: liveAg.id,
                    workflowId: liveAg.workflowId,
                    name: liveAg.name,
                    role: liveAg.role,
                    description: liveAg.role,
                  },
                  { ...contextBundle, roster: liveAgents }
                )
              : `# ${liveAg.name}\n\nYou are ${liveAg.name} (${liveAg.role}) for ${companyName}.`;
            await this.customizeAgentWorkflow(
              projId,
              liveAg.workflowId,
              undefined,
              {
                id: liveAg.id,
                name: liveAg.name,
                description: liveAg.role,
                model: liveAg.model,
              },
              customPrompt,
              userHeaders,
              contextBundle,
              {
                preserveUserMetadata: true,
                roleUuidMap,
                skipMountSync: true,
              }
            );
          }
        })
      );

      if (options?.projectPath) {
        await this.seedDepartmentDashboardsInWorkspace(
          options.projectPath,
          liveAgents,
          companyName,
          projectDesc
        );
      }
      this.liveRosterCache.set(projId, {
        expiresAt: Date.now() + 4000,
        agents: liveAgents,
      });

      const agentaDashboardUrl = orgId
        ? `${this.webUrl}/m/w/${orgId}/p/${projId}/agents`
        : `${this.webUrl}/m?project=${projId}`;

      return {
        success: true,
        agentaProjectId: projId,
        agentaWorkspaceId: orgId,
        agentaUserId: tenant.userId,
        agentaApiKey: apiKey,
        agentaUrl: agentaDashboardUrl,
        agents: liveAgents,
        seeded: true,
      };
    } catch (err) {
      console.warn("[AgentaProvisioner] Unexpected error during Agenta provisioning:", err);
      return {
        success: false,
        agentaUrl: fallbackUrl,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Resolves a project-scoped API key for an existing Agenta project and executes a
   * request against Agenta's BlackboardRouter (`/api/blackboard/*`).
   */
  async resolveProjectAuthHeader(
    agentaProjectId: string,
    authContext?: {
      userId?: string;
      apiKey?: string;
      accessToken?: string;
    }
  ): Promise<string | undefined> {
    const cached = this.projectCredentials.get(agentaProjectId);
    let apiKey = authContext?.apiKey || cached?.apiKey;
    const accessToken = authContext?.accessToken || cached?.accessToken;
    let userId = authContext?.userId || cached?.userId;

    if (!apiKey && accessToken) {
      const minted = await this.mintUserScopedProjectApiKey(agentaProjectId, accessToken);
      if (minted) {
        apiKey = minted;
        this.projectCredentials.set(agentaProjectId, { apiKey, userId, accessToken });
      }
    }

    if (!apiKey && !accessToken && this.authKey) {
      if (!userId) {
        try {
          const res = await fetch(`${this.apiUrl}/admin/simple/accounts/resolve/`, {
            method: "POST",
            headers: {
              Authorization: `Access ${this.authKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              project_id: agentaProjectId,
              fallback_local_owner: isEffectiveLocalAgentaMode(this.apiUrl),
            }),
            signal: AbortSignal.timeout(3500),
          });
          if (res.ok) {
            const data = (await res.json().catch(() => null)) as { user_id?: string } | null;
            if (data?.user_id) {
              userId = String(data.user_id);
            }
          }
        } catch {}
      }

      if (userId) {
        try {
          const keyRes = await fetch(`${this.apiUrl}/admin/simple/accounts/api-keys/`, {
            method: "POST",
            headers: {
              Authorization: `Access ${this.authKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              options: { return_api_keys: true },
              api_key: {
                user_ref: { id: userId },
                project_ref: { id: agentaProjectId },
              },
            }),
          });
          if (keyRes.ok) {
            const keyData = await keyRes.json();
            apiKey = extractAdminMintedApiKey(keyData);
            if (apiKey) {
              this.projectCredentials.set(agentaProjectId, { apiKey, userId, accessToken });
            }
          }
        } catch {}
      }
    }

    return apiKey
      ? `ApiKey ${apiKey}`
      : accessToken
      ? `Bearer ${accessToken}`
      : undefined;
  }

  /**
   * Queries the live active workflows in Agenta for `agentaProjectId` (cached for 3s)
   * so new custom agents and agent deletions/renames are reflected immediately.
   */
  async fetchLiveProjectAgents(
    agentaProjectId: string,
    authContext?: {
      userId?: string;
      apiKey?: string;
      accessToken?: string;
    },
    forceRefresh = false
  ): Promise<ResolvedAgentMeta[] | null> {
    if (isSyntheticTestId(agentaProjectId) || isCompanyTestIsolationEnabled()) {
      return null;
    }
    const now = Date.now();
    const cached = this.liveRosterCache.get(agentaProjectId);
    if (!forceRefresh && cached && cached.expiresAt > now) {
      return cached.agents;
    }

    const authHeader = await this.resolveProjectAuthHeader(agentaProjectId, authContext);
    let rows: ExistingWorkflowArtifactRow[] | null = null;

    if (authHeader && agentaUpstreamCircuitBreaker.canAttempt(this.apiUrl)) {
      try {
        const res = await fetch(
          `${this.apiUrl}/workflows/query?project_id=${encodeURIComponent(agentaProjectId)}`,
          {
            method: "POST",
            headers: {
              Authorization: authHeader,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              workflow: { flags: { is_application: true, is_evaluator: false, is_snippet: false } },
              flags: { is_application: true, is_evaluator: false },
            }),
            signal: AbortSignal.timeout(2500),
          }
        );
        agentaUpstreamCircuitBreaker.recordStatus(this.apiUrl, res.status);
        if (res.ok) {
          const data = (await res.json()) as { workflows?: ExistingWorkflowArtifactRow[] };
          if (Array.isArray(data.workflows)) {
            rows = data.workflows.filter(isAgentWorkflowRow);
          }
        }
      } catch {
        agentaUpstreamCircuitBreaker.recordNetworkFailure(this.apiUrl);
      }
    }


    if (!rows) return null;

    const claimedBaselineIds = new Set<string>();
    const agents = rows.map((row) => workflowRowToAgentMeta(row, claimedBaselineIds));
    this.liveRosterCache.set(agentaProjectId, {
      expiresAt: Date.now() + 3000,
      agents,
    });
    return agents;
  }

  async callBlackboardApi(
    agentaProjectId: string,
    subPath: string,
    method: string = "GET",
    body?: unknown,
    authContext?: {
      userId?: string;
      apiKey?: string;
      accessToken?: string;
    }
  ): Promise<{ status: number; data: unknown }> {
    const authHeader = await this.resolveProjectAuthHeader(agentaProjectId, authContext);
    if (!authHeader) {
      return { status: 401, data: { detail: "No Agenta API key or session token available for Blackboard" } };
    }
    if (!agentaUpstreamCircuitBreaker.canAttempt(this.apiUrl)) {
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

    const normalizedSub = subPath.startsWith("/") ? subPath : `/${subPath}`;
    const sep = normalizedSub.includes("?") ? "&" : "?";
    const targetUrl = `${this.apiUrl}/blackboard${normalizedSub}${sep}project_id=${encodeURIComponent(agentaProjectId)}`;

    let bbRes: Response;
    try {
      bbRes = await fetch(targetUrl, {
        method,
        headers: {
          Authorization: authHeader,
          "Content-Type": "application/json",
        },
        body: body !== undefined && method !== "GET" ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      agentaUpstreamCircuitBreaker.recordNetworkFailure(this.apiUrl);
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

    agentaUpstreamCircuitBreaker.recordStatus(this.apiUrl, bbRes.status);
    if (isUpstreamGatewayFailureStatus(bbRes.status)) {
      return {
        status: 503,
        data: {
          offline: true,
          detail: {
            code: "agenta_offline",
            message: `Agenta gateway unavailable (HTTP ${bbRes.status}).`,
          },
        },
      };
    }

    const data = await bbRes.json().catch(async () => ({ detail: await bbRes.text().catch(() => "") }));
    return { status: bbRes.status, data };
  }

  /**
   * Resolves an Agenta specialist agent's workflow, latest revision, and active session,
   * then dispatches a background continuation turn to `/services/agent/v0/invoke`.
   */
  async dispatchAgentTurn(
    agentaProjectId: string,
    targetAgentIdOrRole: string,
    messageText: string,
    options?: {
      sessionId?: string;
      companyAgents?: Array<Partial<ResolvedAgentMeta>>;
      authContext?: {
        userId?: string;
        apiKey?: string;
        accessToken?: string;
      };
    }
  ): Promise<AgentTurnDispatchResult> {
    if (!agentaProjectId || !targetAgentIdOrRole || !messageText.trim()) {
      return { dispatched: false, error: "Missing projectId, targetAgent, or messageText" };
    }

    let activeAgents = options?.companyAgents;
    const liveFetched = await this.fetchLiveProjectAgents(
      agentaProjectId,
      options?.authContext
    );
    if (Array.isArray(liveFetched) && liveFetched.length > 0) {
      activeAgents = liveFetched;
    }

    const agentMeta = resolveAgentMetadata(targetAgentIdOrRole, activeAgents);
    if (!agentMeta || agentMeta.isEngineering || agentMeta.id === "engineering") {
      return {
        dispatched: false,
        error: `Target "${targetAgentIdOrRole}" is local engineering or not found in Agenta roster`,
      };
    }

    const workflowId =
      agentMeta.workflowId && isValidUuid(agentMeta.workflowId) && agentMeta.workflowId !== LOCAL_ENGINEERING_UUID
        ? agentMeta.workflowId
        : isValidUuid(targetAgentIdOrRole) && targetAgentIdOrRole !== LOCAL_ENGINEERING_UUID
        ? targetAgentIdOrRole
        : undefined;

    if (!workflowId) {
      return {
        dispatched: false,
        agentId: agentMeta.id,
        agentName: agentMeta.name,
        agentInitials: agentMeta.initials,
        error: `No Agenta workflowId available for agent "${agentMeta.name}"`,
      };
    }

    const validSessionRe = /^[a-zA-Z0-9_-]{1,128}$/;
    let sessionId =
      options?.sessionId && validSessionRe.test(options.sessionId.trim())
        ? options.sessionId.trim()
        : undefined;

    if (isSyntheticTestId(agentaProjectId) || isCompanyTestIsolationEnabled()) {
      return {
        dispatched: true,
        agentId: agentMeta.id,
        agentName: agentMeta.name,
        agentInitials: agentMeta.initials,
        workflowId,
        sessionId: sessionId || `auto_${agentMeta.id}_${workflowId.slice(0, 8)}`,
        turnId: `turn_${Date.now()}`,
      };
    }

    const authHeader = await this.resolveProjectAuthHeader(
      agentaProjectId,
      options?.authContext
    );
    if (!authHeader) {
      return {
        dispatched: false,
        agentId: agentMeta.id,
        agentName: agentMeta.name,
        agentInitials: agentMeta.initials,
        workflowId,
        error: "No Agenta API key or session token available to invoke agent",
      };
    }

    const headers = {
      Authorization: authHeader,
      "Content-Type": "application/json",
    };

    // 1. Resolve latest workflow revision ID, variant ID, and configured model
    let revisionId: string | undefined;
    let variantId: string | undefined;
    let configuredModel: string | undefined;
    try {
      const revRes = await fetch(
        `${this.apiUrl}/workflows/revisions/query?project_id=${encodeURIComponent(agentaProjectId)}`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            workflow_refs: [{ id: workflowId }],
            grouping: { by: "artifact", get: "latest" },
          }),
          signal: AbortSignal.timeout(3000),
        }
      );
      if (revRes.ok) {
        const revData = (await revRes.json()) as {
          workflow_revisions?: Array<{
            id?: string;
            workflow_variant_id?: string;
            variant_id?: string;
            data?: {
              parameters?: {
                agent?: {
                  llm?: {
                    model?: string;
                  };
                };
              };
            };
          }>;
        };
        const latest = revData.workflow_revisions?.[0];
        if (latest?.id && isValidUuid(latest.id)) {
          revisionId = latest.id;
        }
        const vId = latest?.workflow_variant_id || latest?.variant_id;
        if (vId && isValidUuid(vId)) {
          variantId = vId;
        }
        const rawModel = latest?.data?.parameters?.agent?.llm?.model;
        if (typeof rawModel === "string" && rawModel.trim()) {
          configuredModel = rawModel.trim();
        }
      }
    } catch {}

    if (!configuredModel) {
      logCompany(
        "Provisioner",
        `Skipped dispatch for agent ${agentMeta.name} (${workflowId}): no model configured on agent revision`
      );
      return {
        dispatched: false,
        needsModelSetup: true,
        agentId: agentMeta.id,
        agentName: agentMeta.name,
        agentInitials: agentMeta.initials,
        workflowId,
        revisionId,
        error: `No model selected for ${agentMeta.name}. Choose a model in agent configuration first.`,
      };
    }
    // 2. Session isolation: NEVER hijack the user's active human chat thread for automated background
    // dispatches (events, milestones, blackboard auto-triggers). Only continue an existing session when
    // the caller explicitly passes `options.sessionId` (e.g. an in-session approval continuation).
    if (!sessionId) {
      const safeRoleSlug = (agentMeta.id || "agent")
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "")
        .slice(0, 24) || "agent";
      sessionId = `auto_${safeRoleSlug}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    } else if (authHeader) {
      await fetch(
        `${this.apiUrl}/sessions/${encodeURIComponent(
          sessionId
        )}/sharing/visibility?project_id=${encodeURIComponent(agentaProjectId)}`,
        {
          method: "POST",
          headers: {
            Authorization: authHeader,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ visibility: "project" }),
          signal: AbortSignal.timeout(2500),
        }
      ).catch(() => {});
    }
    // 3. Dispatch background turn via /services/agent/v0/invoke
    // IMPORTANT: Agenta's apply_invoke_prelude forbids passing both `application` and `workflow` in references
    // ("Competing execution target references are not allowed"). Send strictly `workflow*` references.
    const invokeCandidates = Array.from(
      new Set([
        `${this.webUrl}/services/agent/v0/invoke`,
        `${this.apiUrl.replace(/\/api$/, "")}/services/agent/v0/invoke`,
      ])
    );

    const buildInvokeBody = (targetSessionId: string) => ({
      session_id: targetSessionId,
      on_busy: "queue",
      flags: { detached: true },
      references: {
        workflow: { id: workflowId },
        ...(variantId ? { workflow_variant: { id: variantId } } : {}),
        ...(revisionId ? { workflow_revision: { id: revisionId } } : {}),
      },
      data: {
        inputs: {
          messages: [
            {
              role: "user",
              content: messageText,
            },
          ],
        },
      },
    });

    let lastError = "Failed to reach Agenta agent invoke service";
    for (const baseInvokeUrl of invokeCandidates) {
      const url = `${baseInvokeUrl}?project_id=${encodeURIComponent(agentaProjectId)}`;
      try {
        const connectCtrl = new AbortController();
        let connectTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
          connectCtrl.abort(new Error("Agenta invoke admission timed out after 8000ms"));
        }, 8000);
        const clearConnectTimer = () => {
          if (connectTimer !== null) {
            clearTimeout(connectTimer);
            connectTimer = null;
          }
        };

        let invokeRes: Response;
        try {
          invokeRes = await fetch(url, {
            method: "POST",
            headers: {
              Authorization: authHeader,
              "Content-Type": "application/json",
              Accept: "text/event-stream",
              "Idempotency-Key": `crbn-turn-${crypto.randomUUID()}`,
            },
            body: JSON.stringify(buildInvokeBody(sessionId)),
            signal: connectCtrl.signal,
          });
        } catch (fetchErr) {
          clearConnectTimer();
          throw fetchErr;
        }

        // If an explicit session was cached in Redis as private for a browser-only owner, retry with a fresh automation sessionId
        if (invokeRes.status === 404 && authHeader.startsWith("ApiKey ")) {
          clearConnectTimer();
          const safeRoleSlug = (agentMeta.id || "agent")
            .toLowerCase()
            .replace(/[^a-z0-9_-]/g, "")
            .slice(0, 24) || "agent";
          const fallbackSessionId = `auto_${safeRoleSlug}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
          logCompany(
            "Provisioner",
            `Session ${sessionId} returned 404 under ApiKey auth; retrying dispatch on fresh session ${fallbackSessionId}`
          );
          sessionId = fallbackSessionId;
          const retryCtrl = new AbortController();
          connectTimer = setTimeout(() => {
            retryCtrl.abort(new Error("Agenta invoke retry timed out after 8000ms"));
          }, 8000);
          try {
            invokeRes = await fetch(url, {
              method: "POST",
              headers: {
                Authorization: authHeader,
                "Content-Type": "application/json",
                Accept: "text/event-stream",
                "Idempotency-Key": `crbn-turn-${crypto.randomUUID()}`,
              },
              body: JSON.stringify(buildInvokeBody(sessionId)),
              signal: retryCtrl.signal,
            });
          } catch (retryErr) {
            clearConnectTimer();
            throw retryErr;
          }
        }

        if (invokeRes.status === 202) {
          clearConnectTimer();
          logCompany(
            "Provisioner",
            `Queued turn for agent ${agentMeta.name} (${workflowId}) on busy session ${sessionId}`
          );
          return {
            dispatched: true,
            queued: true,
            agentId: agentMeta.id,
            agentName: agentMeta.name,
            agentInitials: agentMeta.initials,
            workflowId,
            revisionId,
            sessionId,
          };
        }

        if (invokeRes.ok) {
          let turnId: string | undefined;
          if (invokeRes.body) {
            const reader = invokeRes.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            let releaseBackgroundDrain = false;
            try {
              const readDeadline = Date.now() + 4000;
              while (Date.now() < readDeadline) {
                const { done, value } = await reader.read();
                if (done) {
                  clearConnectTimer();
                  break;
                }
                buffer += decoder.decode(value, { stream: true });
                if (buffer.includes("data:")) {
                  clearConnectTimer();
                  const match = buffer.match(/"turnId"\s*:\s*"([^"]+)"/);
                  if (match?.[1]) turnId = match[1];
                  releaseBackgroundDrain = true;
                  break;
                }
              }
            } catch {} finally {
              clearConnectTimer();
              if (releaseBackgroundDrain) {
                // Drain remaining SSE bytes quietly in background instead of cancelling mid-turn,
                // so Agenta's runner never sees `clientDisconnected = true` (`no-park:end_turn`)!
                void (async () => {
                  try {
                    while (true) {
                      const { done } = await reader.read();
                      if (done) break;
                    }
                  } catch {} finally {
                    try {
                      reader.releaseLock();
                    } catch {}
                  }
                })();
              } else {
                reader.cancel().catch(() => {});
              }
            }
          } else {
            clearConnectTimer();
          }
          logCompany(
            "Provisioner",
            `Dispatched detached turn to agent ${agentMeta.name} (${workflowId}) in session ${sessionId}`
          );
          return {
            dispatched: true,
            agentId: agentMeta.id,
            agentName: agentMeta.name,
            agentInitials: agentMeta.initials,
            workflowId,
            revisionId,
            sessionId,
            turnId,
          };
        }

        lastError = `HTTP ${invokeRes.status}: ${(await invokeRes.text().catch(() => "")).slice(0, 240)}`;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    logCompany(
      "Provisioner",
      `Failed to dispatch turn to agent ${agentMeta.name} (${workflowId}) in session ${sessionId}: ${lastError}`
    );
    return {
      dispatched: false,
      agentId: agentMeta.id,
      agentName: agentMeta.name,
      agentInitials: agentMeta.initials,
      workflowId,
      revisionId,
      sessionId,
      error: lastError,
    };
  }
}

export const agentaProvisioner = new AgentaProvisioner();
