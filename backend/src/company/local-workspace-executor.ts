import * as crypto from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { getAugmentedEnv } from "../runtime-env";
import { renderPromptTemplate } from "../prompts/loader";
import {
  checkVaultWritePermission,
  ensureLocalCompanyVaultSeeded,
  getDeniedVaultWritePrefixes,
  writeOrRefreshSystemSeedFile,
} from "./company-vault";
import { DASHBOARD_DEPARTMENTS, type DashboardDepartment } from "./dashboard-schema";
import {
  buildProjectContextBundle,
  type BuildProjectContextOptions,
} from "./project-context";
import {
  BASELINE_COMPANY_AGENTS,
  buildAgentPackageFiles,
  resolveAgentMetadata,
  ROLE_ALIASES,
  type ResolvedAgentMeta,
} from "./templates";
import {
  isCompanyDomainToolName,
  isCompanyToolAllowedForRole,
  type CompanyDomainToolName,
} from "./company-tools-domain";
import {
  resolveVendoredMarketingSkillFile,
  SKILLS_ROOT,
  VENDORED_MARKETINGSKILLS_ROOT,
} from "./skills-catalog/loader";
import {
  CompanyDomainToolDispatcher,
  isPrivilegedLocalCallerRole,
  resolveCallerIdentity,
} from "./company-tools-dispatcher";
import {
  workspaceJobRegistry,
  type WorkspaceJobRegistry,
  type WorkspaceJobStatus,
} from "./workspace-job-registry";

export type WorkspaceControlToolName = "__job_poll" | "__job_cancel";

export type WorkspaceToolName =
  | "read"
  | "write"
  | "edit"
  | "grep"
  | "find"
  | "ls"
  | "bash"
  | CompanyDomainToolName
  | WorkspaceControlToolName;

export type WorkspaceToolContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface WorkspaceToolExecutionRequest {
  tool: WorkspaceToolName;
  input: Record<string, unknown>;
  actorAgentId?: string | null;
  acceptAsyncJob?: boolean;
  idempotencyKey?: string;
}

export interface WorkspaceAsyncJobEnvelope {
  jobId: string;
  status: WorkspaceJobStatus;
  elapsedMs: number;
}

export interface WorkspaceToolExecutionResult {
  ok: boolean;
  content: WorkspaceToolContentBlock[];
  details?: Record<string, unknown>;
  isError?: boolean;
  asyncJob?: WorkspaceAsyncJobEnvelope;
}
const fileMutationLocks = new Map<string, Promise<unknown>>();

async function withWorkspaceFileLock<T>(absPath: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(absPath);
  const previous = fileMutationLocks.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(fn);
  fileMutationLocks.set(key, next);
  try {
    return await next;
  } finally {
    if (fileMutationLocks.get(key) === next) {
      fileMutationLocks.delete(key);
    }
  }
}

export interface WorkspaceMutationNotice {
  projectPath: string;
  relPath: string;
  absPath: string;
  actorAgentId: string;
  dashboardDept: DashboardDepartment | null;
}

export interface LocalWorkspaceExecutorOptions {
  projectPath: string;
  projectName?: string;
  agentaProjectId?: string;
  agentaAuthHeader?: string;
  backendBaseUrl?: string;
  jobRegistry?: WorkspaceJobRegistry;
  jobFirstWaitMs?: number;
  contextOptions?: BuildProjectContextOptions;
  onFileMutated?: (notice: WorkspaceMutationNotice) => void | Promise<void>;
}

const DEFAULT_MAX_READ_LINES = 2000;
const DEFAULT_MAX_READ_BYTES = 50 * 1024;
const DEFAULT_MAX_BASH_BYTES = 50 * 1024;
const DEFAULT_LS_LIMIT = 500;
const DEFAULT_FIND_LIMIT = 1000;
const DEFAULT_GREP_LIMIT = 200;
const DEFAULT_BASH_TIMEOUT_SECONDS = 60;
const MAX_BASH_TIMEOUT_SECONDS = 180;
const CONTEXT_MATERIALIZE_TTL_MS = 2500;

const ASYNC_JOB_CAPABLE_TOOLS: Record<string, true> = {
  crbn_demo: true,
  crbn_media: true,
  crbn_research: true,
  bash: true,
};

export function resolveBashTimeoutSeconds(requestedTimeout: unknown): number {
  if (typeof requestedTimeout === "number" && requestedTimeout > 0) {
    return Math.min(Math.ceil(requestedTimeout), MAX_BASH_TIMEOUT_SECONDS);
  }
  return DEFAULT_BASH_TIMEOUT_SECONDS;
}

const ALLOWED_ENV_TEMPLATES: Record<string, true> = {
  ".env.example": true,
  ".env.sample": true,
  ".env.template": true,
};

const PROTECTED_ROOT_FILE_LIST = [
  ".80degrees_chat.json",
  ".80degrees_checkpoints.json",
  ".80degrees_branches.json",
  ".80degrees_meta.json",
  ".80degrees_company.json",
  ".80degrees_company_state.json",
  ".80degrees_sync_index.json",
] as const;

const PROTECTED_ROOT_FILES: Record<string, true> = {
  ".80degrees_chat.json": true,
  ".80degrees_checkpoints.json": true,
  ".80degrees_branches.json": true,
  ".80degrees_meta.json": true,
  ".80degrees_company.json": true,
  ".80degrees_company_state.json": true,
  ".80degrees_sync_index.json": true,
};

const GENERATED_READONLY_COMPANY_FILES: Record<string, true> = {
  "company/product_truth.json": true,
  "company/company.md": true,
  "company/codebase_map.md": true,
  "company/git_history.md": true,
};

const VAULT_PREFIXES = [
  "00-charter/",
  "01-product/",
  "02-specs/",
  "03-architecture/",
  "04-playbooks/",
  "05-legal/",
] as const;
const ALLOWED_AGENT_MARKETING_ROOT_FILES: Record<string, true> = {
  ".agents/product-marketing.md": true,
  ".agents/product-marketing-context.md": true,
  ".agents/brand.md": true,
  ".agents/design.md": true,
  ".agents/listening-sources.md": true,
  ".agents/media-list.md": true,
};

const ALLOWED_AGENT_MARKETING_DIR_PREFIXES = [
  ".agents/voice/",
  ".agents/advisors/",
  ".agents/loops/",
  ".agents/outbound/",
  ".agents/seo/",
  ".agents/teardowns/",
  ".agents/inputs/",
  ".agents/outputs/",
] as const;

function isAllowedAgentMarketingStatePath(lowerRelPath: string): boolean {
  if (
    lowerRelPath === ".agents/skills" ||
    lowerRelPath.startsWith(".agents/skills/") ||
    lowerRelPath === ".agents/plugins" ||
    lowerRelPath.startsWith(".agents/plugins/")
  ) {
    return false;
  }
  if (ALLOWED_AGENT_MARKETING_ROOT_FILES[lowerRelPath]) {
    return true;
  }
  return ALLOWED_AGENT_MARKETING_DIR_PREFIXES.some(
    (prefix) => lowerRelPath.startsWith(prefix) && lowerRelPath.length > prefix.length
  );
}

const IGNORED_SEARCH_DIRS: Record<string, true> = {
  node_modules: true,
  ".git": true,
  dist: true,
  "dist-ssr": true,
  build: true,
  release: true,
  ".vite": true,
  ".vite-temp": true,
  ".next": true,
  ".nuxt": true,
  ".output": true,
  ".svelte-kit": true,
  ".turbo": true,
  ".vercel": true,
  ".omp": true,
  ".crbn": true,
  ".cache": true,
  coverage: true,
  __pycache__: true,
  ".venv": true,
  venv: true,
  vendor: true,
  target: true,
  ".gradle": true,
  pods: true,
};

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
};

const DASHBOARD_DEPT_LOOKUP: Record<string, DashboardDepartment> = {
  hq: "hq",
  product: "product",
  growth: "growth",
  sales: "sales",
  support: "support",
  finance: "finance",
};

const DASHBOARD_OWNER_ROLE_BY_DEPT: Record<DashboardDepartment, string> = {
  hq: "ops",
  product: "product",
  growth: "growth",
  sales: "sales",
  support: "support",
  finance: "finance",
};

const SCRUBBED_HOST_ENV_KEYS = [
  "AGENTA_AUTH_KEY",
  "CRBN_GATEWAY_ADMIN_KEY",
  "CRBN_LLM_PROXY_TOKEN",
  "CRBN_LOCAL_PROXY_TOKEN",
  "CRBN_AGENTA_AUTH_HEADER",
  "GOOGLE_OAUTH_CLIENT_SECRET",
  "GITHUB_OAUTH_CLIENT_SECRET",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "OPENROUTER_API_KEY",
  "POSTGRES_URI_CORE",
  "POSTGRES_URI_TRACING",
  "POSTGRES_URI_SUPERTOKENS",
];

const contextMaterializeCache = new Map<string, number>();
const inFlightMaterializations = new Map<string, Promise<void>>();

export class SymlinkEscapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SymlinkEscapeError";
  }
}

function ensureInsideRoot(rootAbs: string, candidateAbs: string): string | null {
  if (candidateAbs === rootAbs) return candidateAbs;
  if (!candidateAbs.startsWith(rootAbs + path.sep)) return null;
  return candidateAbs;
}

/**
 * Verifies that `targetAbs` resides strictly inside `rootAbs` and traverses zero symlink
 * directory or file components beneath the workspace root. An imported project whose root
 * entry itself is a symlink is permitted, while every descendant segment is checked via `lstat`.
 */
export async function assertNoSymlinkChain(
  rootAbs: string,
  targetAbs: string
): Promise<void> {
  const resolvedRoot = path.resolve(rootAbs);
  const resolvedTarget = path.resolve(targetAbs);
  if (!ensureInsideRoot(resolvedRoot, resolvedTarget) || resolvedTarget === resolvedRoot) {
    if (resolvedTarget !== resolvedRoot) {
      throw new SymlinkEscapeError(`Path escapes workspace root: ${targetAbs}`);
    }
  }
  try {
    await fs.lstat(resolvedRoot);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
    return;
  }
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (!rel) return;
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new SymlinkEscapeError(`Path escapes workspace root: ${targetAbs}`);
  }
  const parts = rel.split(path.sep).filter(Boolean);
  let current = resolvedRoot;
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]!);
    let st: fsSync.Stats;
    try {
      st = await fs.lstat(current);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        return;
      }
      throw err;
    }
    if (st.isSymbolicLink()) {
      throw new SymlinkEscapeError(
        `Refusing file operation across symlink component: ${current}`
      );
    }
    if (i < parts.length - 1 && !st.isDirectory()) {
      throw new SymlinkEscapeError(
        `Refusing file operation through non-directory ancestor: ${current}`
      );
    }
  }
}

export function isEnvSecretFilename(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  if (Object.hasOwn(ALLOWED_ENV_TEMPLATES, lower)) return false;
  return (
    lower === ".env" ||
    lower.startsWith(".env.") ||
    lower === "secrets.env" ||
    lower.endsWith(".secrets.env")
  );
}

export function isProtectedWorkspaceRelPath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
  if (!normalized) return false;
  const lower = normalized.toLowerCase();
  if (Object.hasOwn(PROTECTED_ROOT_FILES, lower)) return true;
  if (
    lower === ".git-credentials" ||
    lower === ".git/config" ||
    lower === ".git/credentials" ||
    lower === ".git/hooks" ||
    lower.startsWith(".git/hooks/") ||
    lower === "00-charter/secrets.env" ||
    lower === ".80degrees/vault/00-charter/secrets.env" ||
    lower === ".80degrees/github.json" ||
    lower === ".80degrees/blackboard-cache.json" ||
    lower.startsWith(".80degrees/mounts/") ||
    lower === ".80degrees/mounts" ||
    lower.startsWith(".80degrees/tools/") ||
    lower === ".80degrees/tools" ||
    lower.startsWith(".80degrees/auth") ||
    lower === ".80degrees/company-sessions" ||
    lower.startsWith(".80degrees/company-sessions/") ||
    lower === ".80degrees/company.sqlite" ||
    lower === ".80degrees/company.sqlite-wal" ||
    lower === ".80degrees/company.sqlite-shm"
  ) {
    return true;
  }
  const segments = normalized.split("/");
  for (const seg of segments) {
    const segLower = seg.toLowerCase();
    if (isEnvSecretFilename(segLower)) return true;
    if (Object.hasOwn(PROTECTED_ROOT_FILES, segLower)) return true;
  }
  return false;
}

/**
 * Translates relative or legacy `agent-files/...` paths into canonical workspace-relative POSIX
 * paths under `projectPath`, rejecting control characters, NUL bytes, and parent escapes.
 */
export function normalizeWorkspaceRelPath(
  projectPath: string,
  rawPath?: string | null
): { relPath: string; absPath: string } {
  const rootAbs = path.resolve(projectPath);
  const raw = typeof rawPath === "string" ? rawPath.trim() : "";
  if (!raw || raw === "." || raw === "./") {
    return { relPath: "", absPath: rootAbs };
  }
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code === 0 || code < 0x20 || code === 0x7f) {
      throw new Error("Invalid control character in path");
    }
  }

  let candidate = raw.replace(/\\/g, "/");

  // If caller passed an absolute path inside projectPath, relativize it; otherwise reject absolute paths
  if (path.isAbsolute(candidate) || candidate.startsWith("/")) {
    const resolvedCandidate = path.resolve(candidate);
    if (resolvedCandidate === rootAbs) {
      return { relPath: "", absPath: rootAbs };
    }
    if (resolvedCandidate.startsWith(rootAbs + path.sep)) {
      candidate = path.relative(rootAbs, resolvedCandidate).split(path.sep).join("/");
    } else {
      throw new SymlinkEscapeError(`Path escapes workspace root: ${raw}`);
    }
  }

  candidate = candidate.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");

  // Normalize legacy `agent-files/...` paths from older transcripts cleanly onto the single local layout
  if (/^agent-files(?:\/|$)/i.test(candidate)) {
    const rest = candidate.slice("agent-files".length).replace(/^\/+/, "");
    const restLower = rest.toLowerCase();
    if (!rest) {
      candidate = "company";
    } else if (restLower === "project") {
      candidate = "";
    } else if (restLower === "project/screenshots" || restLower.startsWith("project/screenshots/")) {
      candidate = `company/${rest.slice("project/".length)}`;
    } else if (
      restLower === "project/codebase_map.md" ||
      restLower === "project/git_history.md" ||
      restLower === "project/company.md"
    ) {
      candidate = `company/${rest.slice("project/".length)}`;
    } else if (restLower.startsWith("project/")) {
      candidate = rest.slice("project/".length);
    } else if (restLower === "00-context/readme.md") {
      candidate = "company/COMPANY.md";
    } else if (
      restLower === "product_truth.json" ||
      restLower === "company.md" ||
      restLower.startsWith("dashboards/") ||
      restLower === "dashboards" ||
      restLower.startsWith("artifacts/") ||
      restLower === "artifacts"
    ) {
      candidate = `company/${rest}`;
    } else {
      candidate = rest;
    }
  }

  // Map canonical vault prefixes (`00-charter/*` .. `05-legal/*`) onto `.80degrees/vault/*`
  const candidateLower = candidate.toLowerCase();
  const matchedVaultPrefix = VAULT_PREFIXES.find(
    (p) => candidateLower === p.slice(0, -1) || candidateLower.startsWith(p)
  );
  if (matchedVaultPrefix) {
    candidate = `.80degrees/vault/${candidate}`;
  }

  if (!candidate || candidate === ".") {
    return { relPath: "", absPath: rootAbs };
  }

  const absPath = path.resolve(rootAbs, candidate);
  if (absPath !== rootAbs && !absPath.startsWith(rootAbs + path.sep)) {
    throw new SymlinkEscapeError(`Path escapes workspace root: ${raw}`);
  }
  const relPath = path.relative(rootAbs, absPath).split(path.sep).join("/");
  return { relPath, absPath };
}

export function checkWorkspaceWriteScope(
  relPath: string,
  actorAgentId?: string | null
): { allowed: boolean; reason?: string; dashboardDept: DashboardDepartment | null } {
  const clean = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const lower = clean.toLowerCase();
  const rawActor = (actorAgentId || "ops").trim().toLowerCase() || "ops";
  const actor = ROLE_ALIASES[rawActor] || rawActor;
  if (!clean) {
    return { allowed: false, reason: "Target file path is required.", dashboardDept: null };
  }
  if (isProtectedWorkspaceRelPath(clean)) {
    return {
      allowed: false,
      reason: `Access denied: '${clean}' is a protected environment or internal state file.`,
      dashboardDept: null,
    };
  }
  if (GENERATED_READONLY_COMPANY_FILES[lower]) {
    return {
      allowed: false,
      reason: `Write denied: '${clean}' is deterministically generated by CRBN from the live workspace.`,
      dashboardDept: null,
    };
  }

  const dashboardMatch = lower.match(/^company\/dashboards\/([a-z0-9_-]+)\.json$/);
  const dashboardDept = dashboardMatch
    ? DASHBOARD_DEPT_LOOKUP[dashboardMatch[1]!] ?? null
    : null;

  // Vault zone: `.80degrees/vault/<vaultRel>` enforces role-based ACLs from company-vault.ts
  if (lower.startsWith(".80degrees/vault/")) {
    const vaultRel = clean.slice(".80degrees/vault/".length);
    const acl = checkVaultWritePermission(vaultRel, actor);
    if (!acl.allowed) {
      return {
        allowed: false,
        reason: acl.reason || `Write denied on vault path '${vaultRel}' for '${actor}'.`,
        dashboardDept: null,
      };
    }
    return { allowed: true, dashboardDept: null };
  }

  // Human founder or local engineering agent may write anywhere non-protected
  if (actor === "founder" || actor === "human" || actor === "admin" || actor === "engineering") {
    return { allowed: true, dashboardDept };
  }

  // Department dashboards (`company/dashboards/<dept>.json`) are write-locked to their owning Department Lead
  if (lower.startsWith("company/dashboards/")) {
    if (!dashboardDept) {
      return {
        allowed: false,
        reason: `Write denied: '${clean}' is not a valid department dashboard (valid: hq, product, growth, sales, support, finance).`,
        dashboardDept: null,
      };
    }
    const ownerRole = DASHBOARD_OWNER_ROLE_BY_DEPT[dashboardDept];
    if (actor !== ownerRole) {
      return {
        allowed: false,
        reason:
          `Write denied: dashboard '${clean}' is owned by '${ownerRole}' (current actor: '${actor}'). ` +
          `Save your deliverables under 'company/artifacts/' or coordinate via the 'blackboard' tool.`,
        dashboardDept: null,
      };
    }
    return { allowed: true, dashboardDept };
  }

  // System-managed vendored helper scripts (`company/.tools/*`) are read-only for company agents
  if (lower === "company/.tools" || lower.startsWith("company/.tools/")) {
    return {
      allowed: false,
      reason: `Write denied: '${clean}' is a protected CRBN system tool directory.`,
      dashboardDept: null,
    };
  }

  // Company agents write deliverables, changelogs, media, and drafts under `company/`
  if (lower.startsWith("company/")) {
    return { allowed: true, dashboardDept };
  }
  if (isAllowedAgentMarketingStatePath(lower)) {
    return { allowed: true, dashboardDept: null };
  }

  const canCallEngBridge = isCompanyToolAllowedForRole("crbn_engineering", actor);
  const handoffHint = canCallEngBridge
    ? `'crbn_engineering({ prompt })' or 'blackboard({ action: "task_create", assignee: "engineering", ... })'`
    : `'blackboard({ action: "task_create", title, description, priority: "medium", assignee: "engineering" })'`;
  return {
    allowed: false,
    reason:
      `Write denied: company agent '${actor}' cannot directly modify application source file '${clean}'. ` +
      `Save reports, PRDs, dashboards, and media under 'company/' (or '.80degrees/vault/'), ` +
      `or delegate source code edits to the Engineering Agent via ${handoffHint}.`,
    dashboardDept: null,
  };
}

async function ensureGitInfoExclude(projectPath: string): Promise<void> {
  const excludePath = path.join(projectPath, ".git", "info", "exclude");
  if (!fsSync.existsSync(path.dirname(excludePath))) return;
  try {
    const existing = fsSync.existsSync(excludePath)
      ? await fs.readFile(excludePath, "utf-8")
      : "";
    const requiredLines = [
      ".80degrees/",
      "company/",
      ".agents/product-marketing.md",
      ".agents/brand.md",
      ".agents/design.md",
      ".agents/listening-sources.md",
      ".agents/media-list.md",
      ".agents/voice/",
      ".agents/advisors/",
      ".agents/loops/",
      ".agents/outbound/",
      ".agents/seo/",
      ".agents/teardowns/",
      ".agents/inputs/",
      ".agents/outputs/",
    ];
    const missing = requiredLines.filter(
      (entry) => !existing.split(/\r?\n/).some((line) => line.trim() === entry)
    );
    if (missing.length > 0) {
      const prefix = existing && !existing.endsWith("\n") ? "\n" : "";
      await fs.writeFile(excludePath, `${existing}${prefix}${missing.join("\n")}\n`, "utf-8");
    }
  } catch {}
}

export async function ensureLocalMarketingSkillsContextSeeded(params: {
  projectPath: string;
  companyName: string;
  description?: string;
  productTruth: {
    stage: string;
    product_name: string;
    tagline: string;
    founder_initial_prompt: string | null;
    target_buyer?: string | null;
    core_pain?: string | null;
    verified_features: string[];
    verified_routes: Array<{ path: string; kind: string; headline?: string | null }>;
    pricing_tiers: Array<{ name: string; price: string }>;
    brand_tokens: {
      primary_color: string | null;
      background_color: string | null;
      accent_color: string | null;
      font_sans: string | null;
      font_mono: string | null;
      logo_mount_path: string | null;
    };
  };
}): Promise<void> {
  const agentsDir = path.join(params.projectPath, ".agents");
  await fs.mkdir(agentsDir, { recursive: true });
  const today = new Date().toISOString().slice(0, 10);
  const truth = params.productTruth;

  const pmPath = path.join(agentsDir, "product-marketing.md");
  {
    const pricingLine =
      truth.pricing_tiers.length > 0
        ? truth.pricing_tiers.map((t) => `${t.name}: ${t.price}`).join(", ")
        : truth.monetization_model
        ? `${truth.monetization_model} (tier prices not yet hardcoded in code)`
        : "UNVERIFIED (no pricing tiers detected in code — ask founder if needed)";
    const baseFeaturesBlock =
      truth.verified_features.length > 0
        ? truth.verified_features.map((f) => `- ${f}`).join("\n")
        : "- Pre-code stage (`idea_only`) — ask founder or inspect workspace files before assuming features";
    const featuresBlock = truth.core_wedge
      ? `- **Founder Wedge (Why We Win):** ${truth.core_wedge}\n${baseFeaturesBlock}`
      : baseFeaturesBlock;
    const routesLine =
      truth.verified_routes.filter((r) => r.kind !== "api").map((r) => r.path).join(", ") ||
      "None detected yet";

    const whatItDoes =
      params.description ||
      truth.founder_initial_prompt ||
      truth.tagline ||
      "UNVERIFIED — ask founder for product summary";
    const brandVoiceBlock = truth.brand_voice
      ? `**Founder-selected voice:** ${truth.brand_voice}`
      : "*UNVERIFIED — Ask the founder for preferred tone/examples (or extract from existing product copy in `src/`) before publishing external copy.*";
    const goalBlock = truth.north_star_goal
      ? `**Current stage:** \`${truth.stage}\`\n**30-Day North Star:** ${truth.north_star_goal}`
      : `**Current stage:** \`${truth.stage}\` (*UNVERIFIED — Ask the founder for specific revenue, activation, or launch targets.*)`;
    const guardrailsBlock =
      truth.growth_guardrails && truth.growth_guardrails.length > 0
        ? `**Founder boundaries:** ${truth.growth_guardrails.join(" · ")}\n**Governance:** Bounded by \`.80degrees/vault/00-charter/POLICIES.md\`. Stage drafts only; never launch live ad spend or alter budgets without Founder Red-Gate approval.`
        : "**Guardrails:** Bounded by `.80degrees/vault/00-charter/POLICIES.md`. Stage drafts only; never launch live ad spend or alter budgets without Founder Red-Gate approval.";

    const pmMarkdown = `${renderPromptTemplate("seeds/marketing/product-marketing.md", {
      today,
      stage: truth.stage,
      oneLiner: truth.tagline || params.description || truth.product_name,
      whatItDoes,
      routesLine,
      pricingLine,
      targetCompanies:
        truth.target_buyer || "UNVERIFIED — ask founder to confirm target audience/buyer",
      primaryUseCase:
        truth.core_pain ||
        truth.core_wedge ||
        truth.founder_initial_prompt ||
        truth.tagline ||
        "UNVERIFIED — ask founder",
      featuresBlock,
      antiPersonaTarget:
        truth.target_buyer
          ? `Outside ${truth.target_buyer}`
          : "UNVERIFIED — confirm exclusions with founder",
      brandVoiceBlock,
      goalBlock,
      guardrailsBlock,
      companyName: params.companyName,
    })}\n`;
    await writeOrRefreshSystemSeedFile({
      projectPath: params.projectPath,
      manifestKey: ".agents/product-marketing.md",
      absTargetPath: pmPath,
      nextContent: pmMarkdown,
    });
  }

  // Materialize conversion-tracking scripts & GTM recipe assets into `company/.tools/conversion-tracking/`
  // so `python3 company/.tools/conversion-tracking/scripts/build_recipe.py` works over workspace bash.
  const ctVendorDir = path.join(VENDORED_MARKETINGSKILLS_ROOT, "conversion-tracking");
  const ctTargetDir = path.join(params.projectPath, "company", ".tools", "conversion-tracking");
  if (
    fsSync.existsSync(ctVendorDir) &&
    !fsSync.existsSync(path.join(ctTargetDir, "scripts", "build_recipe.py"))
  ) {
    for (const sub of ["scripts", "assets"] as const) {
      const srcSub = path.join(ctVendorDir, sub);
      if (fsSync.existsSync(srcSub)) {
        await fs.cp(srcSub, path.join(ctTargetDir, sub), { recursive: true, force: true });
      }
    }
  }

  const brandPath = path.join(agentsDir, "brand.md");
  {
    const bt = truth.brand_tokens;
    const unverifiedToken = "UNVERIFIED (not detected in app CSS — ask founder or extract once UI exists)";
    const brandMd = `${renderPromptTemplate("seeds/marketing/brand.md", {
      companyName: params.companyName,
      primaryColor: bt.primary_color || unverifiedToken,
      backgroundColor: bt.background_color || unverifiedToken,
      accentColor: bt.accent_color || unverifiedToken,
      fontSans: bt.font_sans || unverifiedToken,
      fontMono: bt.font_mono || unverifiedToken,
      logoPath: bt.logo_mount_path || "None detected in repository",
      brandVoice:
        truth.brand_voice ||
        "UNVERIFIED — ask founder for preferred public voice before external publishing",
    })}\n`;
    await writeOrRefreshSystemSeedFile({
      projectPath: params.projectPath,
      manifestKey: ".agents/brand.md",
      absTargetPath: brandPath,
      nextContent: brandMd,
    });
  }
}

/**
 * Materializes deterministic company context files (`company/PRODUCT_TRUTH.json`,
 * `company/COMPANY.md`), vault seeds, and hidden CLI tools (`.80degrees/tools/bin/*`)
 * directly inside `projectPath`.
 */
export async function materializeLocalWorkspaceContext(params: {
  projectPath: string;
  projectName?: string;
  agentaProjectId?: string;
  agentaAuthHeader?: string;
  contextOptions?: BuildProjectContextOptions;
  force?: boolean;
}): Promise<void> {
  const rootAbs = path.resolve(params.projectPath);
  if (!fsSync.existsSync(rootAbs)) return;

  const lastAt = contextMaterializeCache.get(rootAbs) ?? 0;
  const truthExists = fsSync.existsSync(path.join(rootAbs, "company", "PRODUCT_TRUTH.json"));
  if (!params.force && truthExists && Date.now() - lastAt < CONTEXT_MATERIALIZE_TTL_MS) {
    return;
  }
  const inflight = inFlightMaterializations.get(rootAbs);
  if (inflight && !params.force) {
    await inflight;
    return;
  }

  const task = (async () => {
    const projectName = params.projectName || path.basename(rootAbs);
    const companyDir = path.join(rootAbs, "company");
    const legacyToolsDir = path.join(rootAbs, ".80degrees", "tools");
    await Promise.all([
      fs.mkdir(companyDir, { recursive: true }),
      fs.mkdir(path.join(companyDir, "dashboards"), { recursive: true }),
      fs.mkdir(path.join(companyDir, "artifacts"), { recursive: true }),
      fs.rm(legacyToolsDir, { recursive: true, force: true }).catch(() => {}),
      ensureGitInfoExclude(rootAbs),
    ]);

    const bundle = await buildProjectContextBundle(
      rootAbs,
      projectName,
      undefined,
      undefined,
      undefined,
      params.contextOptions
    );
    await ensureLocalCompanyVaultSeeded({
      projectPath: rootAbs,
      companyName: bundle.companyName,
      description: bundle.description,
      productTruth: bundle.productTruth,
    });
    await ensureLocalMarketingSkillsContextSeeded({
      projectPath: rootAbs,
      companyName: bundle.companyName,
      description: bundle.description,
      productTruth: bundle.productTruth,
    });

    await Promise.all([
      fs.writeFile(
        path.join(companyDir, "PRODUCT_TRUTH.json"),
        JSON.stringify(bundle.productTruth, null, 2),
        "utf-8"
      ),
      fs.writeFile(path.join(companyDir, "COMPANY.md"), bundle.companyMd, "utf-8"),
      fs.unlink(path.join(companyDir, "CODEBASE_MAP.md")).catch(() => {}),
      fs.unlink(path.join(companyDir, "GIT_HISTORY.md")).catch(() => {}),
    ]);

    for (const mf of bundle.mountFiles) {
      if (mf.path.startsWith("company/screenshots/") && mf.content instanceof Uint8Array) {
        const destPath = path.join(rootAbs, mf.path);
        await fs.mkdir(path.dirname(destPath), { recursive: true });
        await fs.writeFile(destPath, mf.content);
      } else if (mf.path.startsWith("project/screenshots/") && mf.content instanceof Uint8Array) {
        const destPath = path.join(
          companyDir,
          "screenshots",
          mf.path.slice("project/screenshots/".length)
        );
        await fs.mkdir(path.dirname(destPath), { recursive: true });
        await fs.writeFile(destPath, mf.content);
      }
    }
    // Refresh any stale pre-WP1 `agent-files/` paths inside scaffolded `company/agents/*/ai.agenta/...`
    const localAgentsRoot = path.join(companyDir, "agents");
    if (fsSync.existsSync(localAgentsRoot)) {
      for (const tpl of BASELINE_COMPANY_AGENTS) {
        const localMdPath = path.join(
          localAgentsRoot,
          tpl.id,
          "ai.agenta",
          "agents",
          tpl.id,
          "AGENTS.md"
        );
        if (fsSync.existsSync(localMdPath)) {
          try {
            const currentMd = await fs.readFile(localMdPath, "utf-8");
            if (currentMd.includes("agent-files/")) {
              const pkgFiles = buildAgentPackageFiles(tpl, bundle.companyName, bundle.description);
              await fs.writeFile(localMdPath, pkgFiles["ai.agenta/agents/AGENTS.md"], "utf-8");
            }
          } catch {}
        }
      }
    }

    contextMaterializeCache.set(rootAbs, Date.now());
  })();

  inFlightMaterializations.set(rootAbs, task);
  try {
    await task;
  } finally {
    if (inFlightMaterializations.get(rootAbs) === task) {
      inFlightMaterializations.delete(rootAbs);
    }
  }
}

export function invalidateMaterializedWorkspaceCache(projectPath?: string): void {
  if (projectPath) {
    contextMaterializeCache.delete(path.resolve(projectPath));
  } else {
    contextMaterializeCache.clear();
  }
}

function truncateTextHead(
  text: string,
  maxLines = DEFAULT_MAX_READ_LINES,
  maxBytes = DEFAULT_MAX_READ_BYTES
): {
  content: string;
  truncated: boolean;
  outputLines: number;
  truncatedBy?: "lines" | "bytes";
} {
  const lines = text.split("\n");
  const out: string[] = [];
  let byteCount = 0;

  for (let i = 0; i < lines.length; i++) {
    if (i >= maxLines) {
      return {
        content: out.join("\n"),
        truncated: true,
        outputLines: out.length,
        truncatedBy: "lines",
      };
    }
    const line = lines[i]!;
    const lineBytes = Buffer.byteLength(line, "utf-8") + (i > 0 ? 1 : 0);
    if (byteCount + lineBytes > maxBytes) {
      if (out.length === 0) {
        return {
          content: Buffer.from(line, "utf-8").subarray(0, maxBytes).toString("utf-8"),
          truncated: true,
          outputLines: 1,
          truncatedBy: "bytes",
        };
      }
      return {
        content: out.join("\n"),
        truncated: true,
        outputLines: out.length,
        truncatedBy: "bytes",
      };
    }
    out.push(line);
    byteCount += lineBytes;
  }

  return {
    content: out.join("\n"),
    truncated: false,
    outputLines: out.length,
  };
}

async function walkSearchableFiles(
  rootAbs: string,
  startDirAbs: string,
  acc: string[] = [],
  maxFiles = 5000
): Promise<string[]> {
  if (acc.length >= maxFiles) return acc;
  let entries: fsSync.Dirent[] = [];
  try {
    entries = await fs.readdir(startDirAbs, { withFileTypes: true });
  } catch {
    return acc;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    if (acc.length >= maxFiles) break;
    if (entry.isSymbolicLink()) continue;
    const nameLower = entry.name.toLowerCase();
    if (isEnvSecretFilename(nameLower) || PROTECTED_ROOT_FILES[nameLower]) continue;

    const fullAbs = path.join(startDirAbs, entry.name);
    const rel = path.relative(rootAbs, fullAbs).split(path.sep).join("/");
    if (isProtectedWorkspaceRelPath(rel)) continue;

    if (entry.isDirectory()) {
      if (IGNORED_SEARCH_DIRS[nameLower]) continue;
      if (rel === ".80degrees") {
        const vaultDir = path.join(fullAbs, "vault");
        if (fsSync.existsSync(vaultDir)) {
          await walkSearchableFiles(rootAbs, vaultDir, acc, maxFiles);
        }
        continue;
      }
      await walkSearchableFiles(rootAbs, fullAbs, acc, maxFiles);
    } else if (entry.isFile()) {
      acc.push(rel);
    }
  }
  return acc;
}

function commandReferencesProtectedSecret(command: string): string | null {
  const envMatch = command.match(
    /(?:^|[\s"'`=<>|;&(])((?:[^\s"'`=<>|;&()]+\/)?(?:\.env(?:\.[A-Za-z0-9._-]+)?|[A-Za-z0-9._-]*secrets\.env))(?=$|[\s"'`<>|;&)])/i
  );
  if (envMatch) {
    const base = path.posix.basename(envMatch[1]!.replace(/\\/g, "/"));
    if (isEnvSecretFilename(base)) {
      return base;
    }
  }
  const lower = command.toLowerCase();
  if (/(?:^|[\s"'`=<>|;&(/\\])\.git\/(?:config|credentials|hooks)\b/.test(lower)) {
    return ".git/config";
  }
  if (/(?:^|[\s"'`=<>|;&(/\\])\.git-credentials\b/.test(lower)) {
    return ".git-credentials";
  }
  if (
    lower.includes(".80degrees/github.json") ||
    lower.includes(".80degrees/auth") ||
    lower.includes(".80degrees/blackboard-cache.json") ||
    lower.includes("llm_proxy_token") ||
    lower.includes("company.sqlite")
  ) {
    return lower.includes("company.sqlite")
      ? ".80degrees/company.sqlite"
      : lower.includes("llm_proxy_token")
      ? ".80degrees/llm_proxy_token"
      : ".80degrees/github.json";
  }
  for (const protectedName of PROTECTED_ROOT_FILE_LIST) {
    if (lower.includes(protectedName)) {
      return protectedName;
    }
  }
  return null;
}

const READONLY_GIT_SUBCOMMANDS: Record<string, true> = {
  status: true,
  log: true,
  show: true,
  diff: true,
  "rev-parse": true,
  "rev-list": true,
  describe: true,
  shortlog: true,
  "ls-files": true,
  "ls-tree": true,
  "cat-file": true,
  blame: true,
  "name-rev": true,
  "for-each-ref": true,
  "merge-base": true,
  version: true,
  "--version": true,
};

function tokenizeShellWords(segment: string): string[] {
  const tokens: string[] = [];
  let cur = "";
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]!;
    if (ch === "\\" && !inSingle && i + 1 < segment.length) {
      cur += segment[++i]!;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && /\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = "";
      }
      continue;
    }
    cur += ch;
  }
  if (cur) tokens.push(cur);
  return tokens;
}

function splitUnquotedShellSegments(command: string): string[] {
  const segments: string[] = [];
  let cur = "";
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (ch === "\\" && !inSingle && i + 1 < command.length) {
      cur += ch + command[++i]!;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      cur += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      cur += ch;
      continue;
    }
    if (!inSingle && !inDouble && (ch === ";" || ch === "|" || ch === "&" || ch === "\n" || ch === "(" || ch === ")" || ch === "`")) {
      if (cur.trim()) segments.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}


export function validateGitCommandForRole(
  rawCommand: string,
  actorRole?: string | null
): { allowed: boolean; reason?: string } {
  const role = (actorRole || "ops").trim().toLowerCase();
  if (role === "founder" || role === "human" || role === "admin" || role === "engineering") {
    return { allowed: true };
  }

  const segments = splitUnquotedShellSegments(rawCommand);
  for (const seg of segments) {
    const words = tokenizeShellWords(seg);
    if (words.length === 0) continue;

    // Skip leading env assignments (FOO=bar)
    let idx = 0;
    while (idx < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[idx]!)) {
      idx++;
    }
    if (idx >= words.length) continue;

    const binBase = path.posix.basename(words[idx]!.replace(/\\/g, "/")).toLowerCase();

    // Unwrap `sh -c "..."` / `bash -c "..."`
    if ((binBase === "sh" || binBase === "bash" || binBase === "zsh") && idx + 2 < words.length) {
      const flag = words[idx + 1]!;
      if (flag === "-c" || flag === "-lc") {
        const nested = validateGitCommandForRole(words[idx + 2]!, role);
        if (!nested.allowed) return nested;
      }
      continue;
    }

    if (binBase !== "git") continue;

    let gIdx = idx + 1;
    while (gIdx < words.length) {
      const tok = words[gIdx]!;
      if (tok === "--no-pager" || tok === "--paginate" || tok === "-p" || tok === "--no-optional-locks") {
        gIdx++;
        continue;
      }
      if (tok === "-C" || tok.startsWith("-C")) {
        return {
          allowed: false,
          reason: `Git command refused: directory override '${tok}' is not permitted for role '${role}'.`,
        };
      }
      if (tok === "-c" || (tok.startsWith("-c") && tok.length > 2)) {
        const rawCfg = tok === "-c" ? words[gIdx + 1] || "" : tok.slice(2);
        const isSafeFormattingOverride =
          /^(?:color(?:\.[a-z0-9._-]+)?|core\.quotepath)=[a-z0-9._-]+$/i.test(rawCfg);
        if (!isSafeFormattingOverride) {
          return {
            allowed: false,
            reason: `Git command refused: unsafe config override '-c ${rawCfg}' is not permitted for role '${role}'.`,
          };
        }
        gIdx += tok === "-c" ? 2 : 1;
        continue;
      }
      if (
        tok.startsWith("--git-dir") ||
        tok.startsWith("--work-tree") ||
        tok.startsWith("--exec-path") ||
        tok.startsWith("--upload-pack") ||
        tok.startsWith("--receive-pack") ||
        tok.startsWith("--namespace") ||
        tok === "--no-index" ||
        tok === "--textconv" ||
        tok === "--ext-diff"
      ) {
        return {
          allowed: false,
          reason: `Git command refused: flag '${tok}' is not permitted for role '${role}'.`,
        };
      }
      if (tok.startsWith("-") && tok !== "--version") {
        gIdx++;
        continue;
      }
      break;
    }

    const subcmd = (words[gIdx] || "status").toLowerCase();
    const subArgs = words.slice(gIdx + 1);

    // Block any `--output=...` or `--ext-diff` flags that write arbitrary files or execute helpers
    for (const a of subArgs) {
      const al = a.toLowerCase();
      if (
        al === "--output" ||
        al.startsWith("--output=") ||
        al === "--ext-diff" ||
        al === "--no-index" ||
        al === "--textconv" ||
        al === "--exec" ||
        al.startsWith("--exec=") ||
        al.startsWith("--git-dir") ||
        al.startsWith("--work-tree")
      ) {
        return {
          allowed: false,
          reason: `Git command refused: flag '${a}' is not permitted for read-only company agent '${role}'.`,
        };
      }
    }

    if (subcmd === "tag") {
      const hasMutatingTagFlag = subArgs.some((a) =>
        /^-(?:d|a|s|u|f|m|F)$|^--(?:delete|annotate|sign|force|file|message)/.test(a)
      );
      const isListingTag =
        subArgs.length === 0 ||
        subArgs.some((a) =>
          a === "-l" ||
          a === "--list" ||
          a.startsWith("--sort") ||
          a === "--contains" ||
          a.startsWith("--points-at") ||
          a === "--merged" ||
          a === "--no-merged"
        );
      if (hasMutatingTagFlag || !isListingTag) {
        return {
          allowed: false,
          reason: `Git command refused: company agent '${role}' has read-only Git access ('git tag -l' is allowed; creating or deleting tags requires Engineering or a 'publish_release' approval).`,
        };
      }
      continue;
    }

    if (subcmd === "branch") {
      const hasMutatingBranchFlag = subArgs.some((a) =>
        /^-(?:d|D|m|M|c|C|f|u)$|^--(?:delete|move|copy|force|set-upstream-to|unset-upstream|edit-description)/.test(a)
      );
      const hasPositionalBranchCreate = subArgs.some((a) => !a.startsWith("-")) &&
        !subArgs.some((a) => a === "-l" || a === "--list" || a === "--contains" || a === "--merged" || a === "--no-merged");
      if (hasMutatingBranchFlag || hasPositionalBranchCreate) {
        return {
          allowed: false,
          reason: `Git command refused: company agent '${role}' has read-only Git access ('git branch -a' / '--show-current' is allowed; mutating branches requires the Engineering Agent).`,
        };
      }
      continue;
    }

    if (!READONLY_GIT_SUBCOMMANDS[subcmd]) {
      return {
        allowed: false,
        reason: `Git command refused: 'git ${subcmd}' is not permitted for company agent '${role}'. Allowed read-only Git commands: status, log, show, diff, tag -l, branch --list, rev-parse, describe, shortlog, ls-files, blame. Delegate repository mutations to the Engineering Agent via 'blackboard({ action: "task_create", assignee: "engineering", ... })'.`,
      };
    }
  }

  return { allowed: true };
}

const activeFileProducersByRoot = new Map<string, Set<Promise<unknown>>>();

const FILE_PRODUCING_WORKSPACE_TOOLS: ReadonlySet<string> = new Set([
  "write",
  "edit",
  "bash",
  "crbn_media",
  "crbn_demo",
  "crbn_research",
]);

export async function awaitInFlightWorkspaceFileProducers(
  projectPath: string,
  maxWaitMs = 15_000
): Promise<void> {
  const rootKey = path.resolve(projectPath);
  const activeSet = activeFileProducersByRoot.get(rootKey);
  const directPromises = activeSet && activeSet.size > 0 ? Array.from(activeSet) : [];
  await Promise.all([
    workspaceJobRegistry.awaitRunningJobs(maxWaitMs, "blackboard"),
    directPromises.length > 0
      ? Promise.race([
          Promise.allSettled(directPromises),
          new Promise<void>((resolve) => {
            const t = setTimeout(resolve, maxWaitMs);
            if (typeof t.unref === "function") t.unref();
          }),
        ])
      : Promise.resolve(),
  ]);
}

export class LocalWorkspaceExecutor {
  private readonly rootAbs: string;
  private readonly projectName: string;

  constructor(private readonly options: LocalWorkspaceExecutorOptions) {
    this.rootAbs = path.resolve(options.projectPath);
    this.projectName = options.projectName || path.basename(this.rootAbs);
  }

  async execute(req: WorkspaceToolExecutionRequest): Promise<WorkspaceToolExecutionResult> {
    try {
      const registry = this.options.jobRegistry ?? workspaceJobRegistry;
      const input = req.input && typeof req.input === "object" ? req.input : {};

      if (req.tool === "__job_poll") {
        const jobId = typeof input.jobId === "string" ? input.jobId.trim() : "";
        if (!jobId) return this.fail("__job_poll requires 'jobId'.");
        const waitMs =
          typeof input.waitMs === "number" && input.waitMs >= 0
            ? Math.min(Math.floor(input.waitMs), 10_000)
            : 2_500;
        const snap = await registry.poll(jobId, waitMs);
        if (!snap) {
          return this.fail(`Workspace job '${jobId}' not found or expired.`);
        }
        if (snap.status === "running") {
          return {
            ok: true,
            content: [{ type: "text", text: "running" }],
            asyncJob: {
              jobId: snap.jobId,
              status: snap.status,
              elapsedMs: snap.elapsedMs,
            },
          };
        }
        return (
          snap.result ?? {
            ok: false,
            isError: true,
            content: [{ type: "text", text: `Job '${jobId}' ended without result.` }],
          }
        );
      }

      if (req.tool === "__job_cancel") {
        const jobId = typeof input.jobId === "string" ? input.jobId.trim() : "";
        const idemKey =
          typeof input.idempotencyKey === "string" ? input.idempotencyKey.trim() : "";
        const target = jobId || idemKey;
        if (!target) {
          return this.fail("__job_cancel requires 'jobId' or 'idempotencyKey'.");
        }
        const cancelled = registry.cancel(target);
        return this.okText(JSON.stringify({ cancelled, jobId: jobId || undefined, idempotencyKey: idemKey || undefined }));
      }

      await materializeLocalWorkspaceContext({
        projectPath: this.rootAbs,
        projectName: this.projectName,
        agentaProjectId: this.options.agentaProjectId,
        agentaAuthHeader: this.options.agentaAuthHeader,
        contextOptions: this.options.contextOptions,
      });

      const actor = (req.actorAgentId || "ops").trim() || "ops";

      if (req.acceptAsyncJob && Object.hasOwn(ASYNC_JOB_CAPABLE_TOOLS, req.tool)) {
        const snap = await registry.startOrAttach({
          projectName: this.projectName,
          tool: req.tool,
          idempotencyKey: req.idempotencyKey,
          waitMs: this.options.jobFirstWaitMs ?? 2_500,
          run: (signal) => this.runDirectTool(req.tool, input, actor, signal),
        });
        if (snap.status === "running") {
          return {
            ok: true,
            content: [{ type: "text", text: "running" }],
            asyncJob: {
              jobId: snap.jobId,
              status: snap.status,
              elapsedMs: snap.elapsedMs,
            },
          };
        }
        return (
          snap.result ??
          this.fail(`Workspace job '${snap.jobId}' finished with no output.`)
        );
      }

      return await this.runDirectTool(req.tool, input, actor);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return this.fail(msg);
    }
  }

  private async runDirectTool(
    tool: WorkspaceToolName,
    input: Record<string, unknown>,
    actor: string,
    signal?: AbortSignal
  ): Promise<WorkspaceToolExecutionResult> {
    if (FILE_PRODUCING_WORKSPACE_TOOLS.has(tool)) {
      const rootKey = this.rootAbs;
      let set = activeFileProducersByRoot.get(rootKey);
      if (!set) {
        set = new Set();
        activeFileProducersByRoot.set(rootKey, set);
      }
      const opPromise = this.runDirectToolInner(tool, input, actor, signal);
      set.add(opPromise);
      try {
        return await opPromise;
      } finally {
        set.delete(opPromise);
        if (set.size === 0) {
          activeFileProducersByRoot.delete(rootKey);
        }
      }
    }
    return await this.runDirectToolInner(tool, input, actor, signal);
  }

  private async runDirectToolInner(
    tool: WorkspaceToolName,
    input: Record<string, unknown>,
    actor: string,
    signal?: AbortSignal
  ): Promise<WorkspaceToolExecutionResult> {
    if (isCompanyDomainToolName(tool)) {
      const activePort = Number(process.env.BACKEND_PORT || process.env.PORT || 8000);
      const backendBaseUrl =
        this.options.backendBaseUrl || `http://127.0.0.1:${activePort}`;
      const dispatcher = new CompanyDomainToolDispatcher({
        rootAbs: this.rootAbs,
        projectName: this.projectName,
        actorAgentId: actor,
        backendBaseUrl,
        checkWriteFileAllowed: async (relTarget, actorRole) => {
          const { relPath: normRel, absPath: normAbs } = normalizeWorkspaceRelPath(
            this.rootAbs,
            relTarget
          );
          const scope = checkWorkspaceWriteScope(normRel, actorRole);
          if (!scope.allowed) {
            return { allowed: false, absPath: normAbs, reason: scope.reason };
          }
          await assertNoSymlinkChain(this.rootAbs, normAbs);
          return { allowed: true, absPath: normAbs };
        },
      });
      return await dispatcher.dispatch(tool, input, signal);
    }

    const caller = await resolveCallerIdentity(this.rootAbs, actor);
    if (!isPrivilegedLocalCallerRole(caller.canonicalRole)) {
      if (caller.permissionPolicy === "deny") {
        return this.fail(
          `Permission denied: agent permissions policy is set to 'Deny'; '${tool}' is blocked.`
        );
      }
      if (tool === "bash" && typeof input.command === "string") {
        const forbiddenTarget = commandReferencesProtectedSecret(input.command);
        if (forbiddenTarget) {
          return this.fail(
            `Command refused: direct shell access to protected file '${forbiddenTarget}' is not allowed.`
          );
        }
      }
      if (
        caller.permissionPolicy === "allow_reads" &&
        (tool === "write" || tool === "edit" || tool === "bash")
      ) {
        return this.fail(
          `Permission denied: agent permissions policy is set to 'Allow reads' (read-only); mutating tool '${tool}' is blocked.`
        );
      }
    }

    switch (tool) {
      case "read":
        return await this.execRead(input);
      case "write":
        return await this.execWrite(input, actor);
      case "edit":
        return await this.execEdit(input, actor);
      case "ls":
        return await this.execLs(input, actor);
      case "find":
        return await this.execFind(input);
      case "grep":
        return await this.execGrep(input);
      case "bash":
        return await this.execBash(input, actor, signal);
      default:
        return this.fail(`Unsupported workspace tool '${String(tool)}'`);
    }
  }

  private okText(text: string, details?: Record<string, unknown>): WorkspaceToolExecutionResult {
    return {
      ok: true,
      content: [{ type: "text", text }],
      ...(details ? { details } : {}),
    };
  }

  private fail(message: string): WorkspaceToolExecutionResult {
    return {
      ok: false,
      isError: true,
      content: [{ type: "text", text: message }],
    };
  }

  private async execRead(input: Record<string, unknown>): Promise<WorkspaceToolExecutionResult> {
    const rawPath = typeof input.path === "string" ? input.path : "";
    if (!rawPath.trim()) {
      return this.fail("Missing required parameter: path");
    }
    if (/^(?:\.\.\/)+[a-z0-9-]+(?:\/|$)/i.test(rawPath.trim())) {
      const crossSkill = resolveVendoredMarketingSkillFile(rawPath);
      if (crossSkill) {
        return this.okText(crossSkill.content, {
          path: crossSkill.canonicalPath,
          kind: "vendored_marketing_skill",
        });
      }
    }
    const { relPath, absPath } = normalizeWorkspaceRelPath(this.rootAbs, rawPath);
    if (!relPath) {
      return this.fail("Path points to workspace root directory; use ls to list directory contents.");
    }
    if (isProtectedWorkspaceRelPath(relPath)) {
      return this.fail(`Access denied: '${relPath}' is a protected secret or state file.`);
    }
    await assertNoSymlinkChain(this.rootAbs, absPath);

    let st: fsSync.Stats;
    try {
      st = await fs.stat(absPath);
    } catch {
      const crossSkill = resolveVendoredMarketingSkillFile(relPath);
      if (crossSkill) {
        return this.okText(crossSkill.content, {
          path: crossSkill.canonicalPath,
          kind: "vendored_marketing_skill",
        });
      }
      return this.fail(`ENOENT: File not found: ${relPath}`);
    }
    if (st.isDirectory()) {
      return this.fail(`EISDIR: '${relPath}' is a directory; use ls to inspect directories.`);
    }

    const ext = path.extname(absPath).toLowerCase();
    const imageMime = IMAGE_MIME_BY_EXT[ext];
    if (imageMime) {
      const buf = await fs.readFile(absPath);
      return {
        ok: true,
        content: [
          { type: "text", text: `Read image file [${imageMime}] (${buf.byteLength} bytes)` },
          { type: "image", data: buf.toString("base64"), mimeType: imageMime },
        ],
      };
    }

    const buf = await fs.readFile(absPath);
    if (buf.includes(0)) {
      return this.fail(
        `Binary file '${relPath}' (${buf.byteLength} bytes) cannot be decoded as UTF-8 text.`
      );
    }

    const text = buf.toString("utf-8");
    const allLines = text.split("\n");
    const offsetRaw = typeof input.offset === "number" ? Math.floor(input.offset) : undefined;
    const limitRaw = typeof input.limit === "number" ? Math.floor(input.limit) : undefined;

    const startIdx = offsetRaw && offsetRaw > 1 ? offsetRaw - 1 : 0;
    if (startIdx >= allLines.length && allLines.length > 0) {
      return this.fail(
        `Offset ${offsetRaw} is beyond end of file (${allLines.length} lines total).`
      );
    }

    const slicedLines =
      limitRaw && limitRaw > 0
        ? allLines.slice(startIdx, startIdx + limitRaw)
        : allLines.slice(startIdx);
    const truncated = truncateTextHead(slicedLines.join("\n"));

    let output = truncated.content;
    if (truncated.truncated) {
      const startLineDisplay = startIdx + 1;
      const endLineDisplay = startLineDisplay + truncated.outputLines - 1;
      const nextOffset = endLineDisplay + 1;
      output += `\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${allLines.length}. Use offset=${nextOffset} to continue.]`;
    } else if (
      limitRaw &&
      limitRaw > 0 &&
      startIdx + slicedLines.length < allLines.length
    ) {
      const startLineDisplay = startIdx + 1;
      const endLineDisplay = startIdx + slicedLines.length;
      output += `\n\n[Showing lines ${startLineDisplay}-${endLineDisplay} of ${allLines.length}. Use offset=${endLineDisplay + 1} to continue.]`;
    }

    return this.okText(output, { path: relPath, totalLines: allLines.length });
  }

  private async execWrite(
    input: Record<string, unknown>,
    actorAgentId: string
  ): Promise<WorkspaceToolExecutionResult> {
    const rawPath = typeof input.path === "string" ? input.path : "";
    const content = typeof input.content === "string" ? input.content : undefined;
    if (!rawPath.trim() || content === undefined) {
      return this.fail("write requires string parameters 'path' and 'content'.");
    }

    const { relPath, absPath } = normalizeWorkspaceRelPath(this.rootAbs, rawPath);
    const scope = checkWorkspaceWriteScope(relPath, actorAgentId);
    if (!scope.allowed) {
      return this.fail(scope.reason || `Write denied on '${relPath}'.`);
    }
    await assertNoSymlinkChain(this.rootAbs, absPath);

    await withWorkspaceFileLock(absPath, async () => {
      await fs.mkdir(path.dirname(absPath), { recursive: true });
      await assertNoSymlinkChain(this.rootAbs, absPath);
      const tmpPath = `${absPath}.crbn-tmp-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
      await fs.writeFile(tmpPath, content, "utf-8");
      await fs.rename(tmpPath, absPath);
    });
    const bytes = Buffer.byteLength(content, "utf-8");
    await this.options.onFileMutated?.({
      projectPath: this.rootAbs,
      relPath,
      absPath,
      actorAgentId,
      dashboardDept: scope.dashboardDept,
    });

    return this.okText(`Successfully wrote ${bytes} bytes to ${relPath}`, {
      path: relPath,
      bytes,
    });
  }

  private async execEdit(
    input: Record<string, unknown>,
    actorAgentId: string
  ): Promise<WorkspaceToolExecutionResult> {
    const rawPath = typeof input.path === "string" ? input.path : "";
    if (!rawPath.trim()) {
      return this.fail("edit requires string parameter 'path'.");
    }

    const rawEdits = Array.isArray(input.edits)
      ? input.edits
      : typeof input.oldText === "string" && typeof input.newText === "string"
      ? [{ oldText: input.oldText, newText: input.newText }]
      : [];

    if (rawEdits.length === 0) {
      return this.fail("edit requires a non-empty 'edits' array of { oldText, newText }.");
    }

    const { relPath, absPath } = normalizeWorkspaceRelPath(this.rootAbs, rawPath);
    const scope = checkWorkspaceWriteScope(relPath, actorAgentId);
    if (!scope.allowed) {
      return this.fail(scope.reason || `Edit denied on '${relPath}'.`);
    }
    await assertNoSymlinkChain(this.rootAbs, absPath);

    return await withWorkspaceFileLock(absPath, async () => {
      let original: string;
      try {
        original = await fs.readFile(absPath, "utf-8");
      } catch {
        return this.fail(`ENOENT: File not found: ${relPath}`);
      }

      interface MatchedSpan {
        start: number;
        end: number;
        newText: string;
      }
      const spans: MatchedSpan[] = [];
      for (let i = 0; i < rawEdits.length; i++) {
        const item = rawEdits[i] as Record<string, unknown> | null;
        const oldText = typeof item?.oldText === "string" ? item.oldText : "";
        const newText = typeof item?.newText === "string" ? item.newText : undefined;
        if (!oldText || newText === undefined) {
          return this.fail(`edits[${i}] must include non-empty 'oldText' and string 'newText'.`);
        }
        const firstIdx = original.indexOf(oldText);
        if (firstIdx === -1) {
          return this.fail(`Could not find exact oldText match for edits[${i}] in ${relPath}.`);
        }
        const secondIdx = original.indexOf(oldText, firstIdx + 1);
        if (secondIdx !== -1) {
          return this.fail(
            `Found multiple occurrences of edits[${i}].oldText in ${relPath}; include more surrounding lines to make oldText unique.`
          );
        }
        spans.push({ start: firstIdx, end: firstIdx + oldText.length, newText });
      }

      spans.sort((a, b) => a.start - b.start);
      for (let i = 1; i < spans.length; i++) {
        if (spans[i]!.start < spans[i - 1]!.end) {
          return this.fail(`Overlapping edits detected in ${relPath}; merge nearby edits.`);
        }
      }

      let updated = original;
      for (let i = spans.length - 1; i >= 0; i--) {
        const sp = spans[i]!;
        updated = updated.slice(0, sp.start) + sp.newText + updated.slice(sp.end);
      }

      const tmpPath = `${absPath}.crbn-tmp-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
      await fs.writeFile(tmpPath, updated, "utf-8");
      await fs.rename(tmpPath, absPath);

      const firstChangedLine = original.slice(0, spans[0]!.start).split("\n").length;
      await this.options.onFileMutated?.({
        projectPath: this.rootAbs,
        relPath,
        absPath,
        actorAgentId,
        dashboardDept: scope.dashboardDept,
      });

      return this.okText(
        `Successfully applied ${spans.length} edit(s) to ${relPath} (first change at line ${firstChangedLine}).`,
        { path: relPath, firstChangedLine }
      );
    });
  }

  private async execLs(
    input: Record<string, unknown>,
    actorAgentId = "ops"
  ): Promise<WorkspaceToolExecutionResult> {
    const rawPath = typeof input.path === "string" ? input.path : ".";
    const limit =
      typeof input.limit === "number" && input.limit > 0
        ? Math.min(Math.floor(input.limit), 2000)
        : DEFAULT_LS_LIMIT;

    const { relPath, absPath } = normalizeWorkspaceRelPath(this.rootAbs, rawPath);
    if (relPath && isProtectedWorkspaceRelPath(relPath)) {
      return this.fail(`Access denied: '${relPath}' is protected.`);
    }
    await assertNoSymlinkChain(this.rootAbs, absPath);
    let st: fsSync.Stats;
    try {
      st = await fs.stat(absPath);
    } catch {
      return this.fail(`ENOENT: Directory not found: ${relPath || "."}`);
    }
    if (!st.isDirectory()) {
      return this.okText(relPath);
    }

    const dirents = await fs.readdir(absPath, { withFileTypes: true });
    const visible: string[] = [];
    for (const d of dirents) {
      if (d.isSymbolicLink()) continue;
      const childRel = relPath ? `${relPath}/${d.name}` : d.name;
      if (isProtectedWorkspaceRelPath(childRel)) continue;
      visible.push(d.isDirectory() ? `${d.name}/` : d.name);
    }
    visible.sort((a, b) => a.localeCompare(b));

    const sliced = visible.slice(0, limit);
    let text = sliced.length > 0 ? sliced.join("\n") : "(empty directory)";
    if (visible.length > limit) {
      text += `\n\n[Showing ${limit} of ${visible.length} entries.]`;
    }
    return this.okText(text, { entryCount: visible.length });
  }

  private async execFind(input: Record<string, unknown>): Promise<WorkspaceToolExecutionResult> {
    const pattern = typeof input.pattern === "string" ? input.pattern.trim() : "";
    if (!pattern) {
      return this.fail("find requires non-empty string parameter 'pattern'.");
    }
    const rawPath = typeof input.path === "string" ? input.path : ".";
    const limit =
      typeof input.limit === "number" && input.limit > 0
        ? Math.min(Math.floor(input.limit), 5000)
        : DEFAULT_FIND_LIMIT;

    const { relPath, absPath } = normalizeWorkspaceRelPath(this.rootAbs, rawPath);
    if (relPath && isProtectedWorkspaceRelPath(relPath)) {
      return this.fail(`Access denied: '${relPath}' is protected.`);
    }
    await assertNoSymlinkChain(this.rootAbs, absPath);
    if (!fsSync.existsSync(absPath)) {
      return this.fail(`ENOENT: Search path not found: ${relPath || "."}`);
    }

    const allFiles = await walkSearchableFiles(this.rootAbs, absPath);
    const hasSlash = pattern.includes("/");
    const primaryGlob = new Bun.Glob(pattern);
    const deepGlob = !hasSlash ? new Bun.Glob(`**/${pattern}`) : null;

    const matches: string[] = [];
    for (const wsRel of allFiles) {
      const relToSearchRoot = relPath
        ? wsRel === relPath
          ? path.posix.basename(wsRel)
          : wsRel.startsWith(`${relPath}/`)
          ? wsRel.slice(relPath.length + 1)
          : wsRel
        : wsRel;
      if (
        primaryGlob.match(relToSearchRoot) ||
        (deepGlob ? deepGlob.match(relToSearchRoot) : false)
      ) {
        matches.push(wsRel);
        if (matches.length >= limit) break;
      }
    }

    if (matches.length === 0) {
      return this.okText("No matching files found.");
    }
    let output = matches.join("\n");
    if (matches.length >= limit) {
      output += `\n\n[Result limit (${limit}) reached; narrow pattern or path.]`;
    }
    return this.okText(output, { matchCount: matches.length });
  }

  private async execGrep(input: Record<string, unknown>): Promise<WorkspaceToolExecutionResult> {
    const pattern = typeof input.pattern === "string" ? input.pattern : "";
    if (!pattern) {
      return this.fail("grep requires non-empty string parameter 'pattern'.");
    }
    const rawPath = typeof input.path === "string" ? input.path : ".";
    const fileGlob = typeof input.glob === "string" && input.glob.trim() ? input.glob.trim() : null;
    const ignoreCase = Boolean(input.ignoreCase);
    const literal = Boolean(input.literal);
    const contextLines =
      typeof input.context === "number" && input.context > 0
        ? Math.min(Math.floor(input.context), 10)
        : 0;
    const limit =
      typeof input.limit === "number" && input.limit > 0
        ? Math.min(Math.floor(input.limit), 1000)
        : DEFAULT_GREP_LIMIT;

    const { relPath, absPath } = normalizeWorkspaceRelPath(this.rootAbs, rawPath);
    if (relPath && isProtectedWorkspaceRelPath(relPath)) {
      return this.fail(`Access denied: '${relPath}' is protected.`);
    }
    await assertNoSymlinkChain(this.rootAbs, absPath);

    let st: fsSync.Stats;
    try {
      st = await fs.stat(absPath);
    } catch {
      return this.fail(`ENOENT: Search path not found: ${relPath || "."}`);
    }

    const candidateFiles = st.isFile()
      ? [relPath]
      : await walkSearchableFiles(this.rootAbs, absPath);

    const globMatcher = fileGlob
      ? {
          direct: new Bun.Glob(fileGlob),
          deep: fileGlob.includes("/") ? null : new Bun.Glob(`**/${fileGlob}`),
        }
      : null;

    let regex: RegExp;
    try {
      const escaped = literal ? pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : pattern;
      regex = new RegExp(escaped, ignoreCase ? "i" : "");
    } catch (err) {
      return this.fail(
        `Invalid regular expression '${pattern}': ${err instanceof Error ? err.message : String(err)}`
      );
    }

    const outLines: string[] = [];
    let matchCount = 0;

    for (const fileRel of candidateFiles) {
      if (matchCount >= limit) break;
      if (isProtectedWorkspaceRelPath(fileRel)) continue;
      if (globMatcher) {
        if (
          !globMatcher.direct.match(fileRel) &&
          !(globMatcher.deep && globMatcher.deep.match(fileRel))
        ) {
          continue;
        }
      }

      const fileAbs = path.join(this.rootAbs, fileRel);
      let buf: Buffer;
      try {
        await assertNoSymlinkChain(this.rootAbs, fileAbs);
        buf = await fs.readFile(fileAbs);
      } catch {
        continue;
      }
      if (buf.byteLength > 2 * 1024 * 1024 || buf.includes(0)) continue;

      const lines = buf.toString("utf-8").split("\n");
      for (let idx = 0; idx < lines.length; idx++) {
        if (regex.test(lines[idx]!)) {
          matchCount++;
          const startCtx = Math.max(0, idx - contextLines);
          const endCtx = Math.min(lines.length - 1, idx + contextLines);
          for (let c = startCtx; c <= endCtx; c++) {
            const sep = c === idx ? ":" : "-";
            const snippet = lines[c]!.slice(0, 500);
            outLines.push(`${fileRel}${sep}${c + 1}${sep}${snippet}`);
          }
          if (contextLines > 0) outLines.push("--");
          if (matchCount >= limit) break;
        }
      }
    }

    if (matchCount === 0) {
      return this.okText("No matches found.");
    }
    const truncated = truncateTextHead(outLines.join("\n"));
    let output = truncated.content;
    if (matchCount >= limit) {
      output += `\n\n[Match limit (${limit}) reached; narrow pattern or path.]`;
    }
    return this.okText(output, { matchCount });
  }

  private async execBash(
    input: Record<string, unknown>,
    actorAgentId: string,
    signal?: AbortSignal
  ): Promise<WorkspaceToolExecutionResult> {
    const rawCommand = typeof input.command === "string" ? input.command : "";
    if (!rawCommand.trim()) {
      return this.fail("bash requires non-empty string parameter 'command'.");
    }

    const forbiddenTarget = commandReferencesProtectedSecret(rawCommand);
    if (forbiddenTarget) {
      return this.fail(
        `Command refused: direct shell access to protected file '${forbiddenTarget}' is not allowed.`
      );
    }
    if (
      /\b(?:CRBN_(?:AGENT_(?:ROLE|WORKFLOW_ID|NAME)|LOCAL_PROXY_TOKEN|LLM_PROXY_TOKEN|AGENTA_AUTH_HEADER)|DYLD_[A-Z0-9_]*|LD_PRELOAD|LD_LIBRARY_PATH|GIT_DIR|GIT_WORK_TREE|GIT_EXEC_PATH|GIT_SSH_COMMAND)\s*=/.test(
        rawCommand
      )
    ) {
      return this.fail(
        "Command refused: overriding protected identity, linker, or Git repository environment variables in shell commands is not allowed."
      );
    }
    const requestedTimeout = resolveBashTimeoutSeconds(input.timeout);
    const activePort = String(process.env.BACKEND_PORT || process.env.PORT || 8000);

    let companyAgents: Array<Partial<ResolvedAgentMeta>> | undefined;
    const companySidecarPath = path.join(this.rootAbs, ".80degrees_company.json");
    if (fsSync.existsSync(companySidecarPath)) {
      try {
        const parsed = JSON.parse(await fs.readFile(companySidecarPath, "utf-8")) as {
          agents?: Array<Partial<ResolvedAgentMeta>>;
        };
        if (Array.isArray(parsed.agents)) companyAgents = parsed.agents;
      } catch {}
    }
    const callerIdentity = await resolveCallerIdentity(this.rootAbs, actorAgentId);
    const resolvedActorMeta = resolveAgentMetadata(actorAgentId, companyAgents);
    const canonicalRole = callerIdentity.canonicalRole;

    const gitCheck = validateGitCommandForRole(rawCommand, canonicalRole);
    if (!gitCheck.allowed) {
      return this.fail(gitCheck.reason || `Git command denied for role '${canonicalRole}'.`);
    }

    const baseEnv = getAugmentedEnv({
      CRBN_PROJECT_ROOT: this.rootAbs,
      CRBN_PROJECT_NAME: this.projectName,
      CRBN_COMPANY_DIR: path.join(this.rootAbs, "company"),
      CRBN_AGENT_ROLE: canonicalRole,
      ...(resolvedActorMeta?.workflowId
        ? { CRBN_AGENT_WORKFLOW_ID: resolvedActorMeta.workflowId }
        : {}),
      ...(resolvedActorMeta?.name
        ? { CRBN_AGENT_NAME: resolvedActorMeta.name }
        : {}),
      CRBN_BACKEND_PORT: activePort,
      GIT_TERMINAL_PROMPT: "0",
      GIT_PAGER: "cat",
      GIT_OPTIONAL_LOCKS: "0",
    });
    for (const secretKey of SCRUBBED_HOST_ENV_KEYS) {
      delete baseEnv[secretKey];
    }
    if (!isPrivilegedLocalCallerRole(canonicalRole)) {
      return await this.execKernelSandboxedBash(
        rawCommand,
        canonicalRole,
        baseEnv,
        requestedTimeout,
        signal
      );
    }

    const shellCmd =
      process.platform === "win32"
        ? ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", rawCommand]
        : ["/bin/bash", "-c", rawCommand];

    return await this.spawnWithTimeoutAndCap(shellCmd, baseEnv, requestedTimeout, signal);
  }

  private sbQuote(p: string): string {
    return p.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  }

  private sbRegexEscape(p: string): string {
    return p.replace(/[\\".*+?(){}|$^[\]]/g, (ch) => {
      if (ch === "\\") return "\\\\";
      if (ch === '"') return '\\"';
      if (ch === "^" || ch === "[" || ch === "]") return `\\${ch}`;
      return `[${ch}]`;
    });
  }

  private resolveRealPathOrFallback(targetAbs: string): string {
    let cur = path.resolve(targetAbs);
    const tail: string[] = [];
    while (true) {
      if (fsSync.existsSync(cur)) {
        try {
          return path.join(fsSync.realpathSync(cur), ...tail.reverse());
        } catch {
          return path.resolve(targetAbs);
        }
      }
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(targetAbs);
      tail.push(path.basename(cur));
      cur = parent;
    }
  }

  private toCaseInsensitiveSbRegex(relPath: string): string {
    return relPath
      .split("")
      .map((ch) =>
        /[a-z]/i.test(ch) ? `[${ch.toUpperCase()}${ch.toLowerCase()}]` : this.sbRegexEscape(ch)
      )
      .join("");
  }

  private buildDarwinSeatbeltProfile(
    realRoot: string,
    realScratchTmp: string,
    canonicalRole: string
  ): string {
    const realHome = this.resolveRealPathOrFallback(os.homedir());
    const realSysTmp = this.resolveRealPathOrFallback(os.tmpdir());
    const realSkillsRoot = this.resolveRealPathOrFallback(SKILLS_ROOT);
    const vaultBase = path.join(realRoot, ".80degrees", "vault");
    const deniedVault = getDeniedVaultWritePrefixes(canonicalRole);

    const writableSubpaths = [
      realScratchTmp,
      path.join(realRoot, "company"),
      vaultBase,
      ...ALLOWED_AGENT_MARKETING_DIR_PREFIXES.map((p) =>
        path.join(realRoot, p.replace(/\/+$/, ""))
      ),
    ];
    const writableLiterals = [
      "/dev/null",
      "/dev/zero",
      "/dev/tty",
      "/dev/dtracehelper",
      ...Object.keys(ALLOWED_AGENT_MARKETING_ROOT_FILES).map((rel) => path.join(realRoot, rel)),
    ];

    const ownedDashboards = DASHBOARD_DEPARTMENTS.filter(
      (dept) => checkWorkspaceWriteScope(`company/dashboards/${dept}.json`, canonicalRole).allowed
    ).map((dept) => path.join(realRoot, "company", "dashboards", `${dept}.json`));

    const generatedReadonlyRegexParts = Object.keys(GENERATED_READONLY_COMPANY_FILES).map((rel) =>
      this.toCaseInsensitiveSbRegex(rel)
    );
    const deniedVaultFileRegexParts = deniedVault.deniedFiles.map((rel) =>
      this.toCaseInsensitiveSbRegex(`.80degrees/vault/${rel}`)
    );
    const deniedWriteRegexParts = [...generatedReadonlyRegexParts, ...deniedVaultFileRegexParts];

    const allowedEnvTemplateExts = Object.keys(ALLOWED_ENV_TEMPLATES)
      .map((name) => name.replace(/^\.env\./i, ""))
      .map((ext) => this.sbRegexEscape(ext))
      .join("|");

    const lines: string[] = [
      "(version 1)",
      "(allow default)",
      "",
      "; 1. Default-deny all filesystem mutations; open strictly checkWorkspaceWriteScope & VAULT_ACL_RULES zones",
      "(deny file-write*)",
      "(allow file-write*",
      ...writableLiterals.map((p) => `  (literal "${this.sbQuote(p)}")`),
      ...writableSubpaths.map((p) => `  (subpath "${this.sbQuote(p)}")`),
      ")",
      "(deny file-write*",
      `  (subpath "${this.sbQuote(path.join(realRoot, "company", ".tools"))}")`,
      `  (subpath "${this.sbQuote(path.join(realRoot, "company", "dashboards"))}")`,
      ...deniedVault.deniedDirs.map(
        (relDir) => `  (subpath "${this.sbQuote(path.join(vaultBase, relDir))}")`
      ),
      ...deniedWriteRegexParts.map(
        (part) => `  (regex #"^${this.sbRegexEscape(realRoot)}/${part}$")`
      ),
      ")",
    ];

    if (ownedDashboards.length > 0) {
      lines.push(
        "(allow file-write*",
        ...ownedDashboards.map((p) => `  (literal "${this.sbQuote(p)}")`),
        ")"
      );
    }

    const hostDeniedSubpaths = [
      realSysTmp,
      path.join(realHome, ".80degrees"),
      path.join(realHome, ".ssh"),
      path.join(realHome, ".aws"),
      path.join(realHome, ".gnupg"),
      path.join(realHome, ".config", "gh"),
      path.join(realHome, ".config", "gcloud"),
      path.join(realHome, ".kube"),
      path.join(realHome, "Library", "Keychains"),
      path.join(realHome, "Library", "Cookies"),
    ];
    const hostDeniedLiterals = [
      path.join(realHome, ".git-credentials"),
      path.join(realHome, ".netrc"),
      path.join(realHome, ".npmrc"),
      path.join(realHome, ".pypirc"),
    ];

    lines.push(
      "",
      "; 2. Deny reading host credentials, other temp workspaces, internal SQLite/sidecars, and .env secrets",
      "(deny file-read-data",
      ...hostDeniedSubpaths.map((p) => `  (subpath "${this.sbQuote(p)}")`),
      ...hostDeniedLiterals.map((p) => `  (literal "${this.sbQuote(p)}")`),
      ")",
      "(allow file-read-data",
      `  (subpath "${this.sbQuote(realScratchTmp)}")`,
      `  (subpath "${this.sbQuote(realRoot)}")`,
      `  (subpath "${this.sbQuote(realSkillsRoot)}")`,
      ")",
      "(deny file-read-data",
      `  (subpath "${this.sbQuote(path.join(realRoot, ".80degrees"))}")`,
      `  (literal "${this.sbQuote(path.join(realRoot, ".git", "credentials"))}")`,
      `  (subpath "${this.sbQuote(path.join(realRoot, ".git", "hooks"))}")`,
      ...PROTECTED_ROOT_FILE_LIST.map(
        (name) => `  (literal "${this.sbQuote(path.join(realRoot, name))}")`
      ),
      ")",
      "(allow file-read-data",
      `  (subpath "${this.sbQuote(path.join(realRoot, ".80degrees", "vault"))}")`,
      ")",
      "(deny file-read-data",
      `  (regex #"/([.][Ee][Nn][Vv]([.][^/]+)?|[^/]*[Ss][Ee][Cc][Rr][Ee][Tt][Ss][.][Ee][Nn][Vv]|[.]80degrees_[^/]+|company[.]sqlite(-wal|-shm)?|llm_proxy_token|[.]git-credentials)$")`,
      ")"
    );

    if (allowedEnvTemplateExts) {
      lines.push(
        "(allow file-read-data",
        `  (regex #"/[.][Ee][Nn][Vv][.](${allowedEnvTemplateExts})$")`,
        ")"
      );
    }

    return lines.join("\n");
  }

  private async buildLinuxBubblewrapArgv(
    bwrapBin: string,
    realRoot: string,
    realScratchTmp: string,
    rawCommand: string,
    canonicalRole: string
  ): Promise<string[]> {
    const realHome = this.resolveRealPathOrFallback(os.homedir());
    const realSysTmp = this.resolveRealPathOrFallback(os.tmpdir());
    const deniedVault = getDeniedVaultWritePrefixes(canonicalRole);
    const argv: string[] = [
      bwrapBin,
      "--die-with-parent",
      "--ro-bind",
      "/",
      "/",
      "--dev",
      "/dev",
      "--proc",
      "/proc",
      "--tmpfs",
      realSysTmp,
      "--bind",
      realScratchTmp,
      realScratchTmp,
      "--ro-bind",
      realRoot,
      realRoot,
    ];

    const companyDir = path.join(realRoot, "company");
    if (fsSync.existsSync(companyDir)) {
      argv.push("--bind", companyDir, companyDir);
      const toolsDir = path.join(companyDir, ".tools");
      if (fsSync.existsSync(toolsDir)) {
        argv.push("--ro-bind", toolsDir, toolsDir);
      }
      const dashDir = path.join(companyDir, "dashboards");
      if (fsSync.existsSync(dashDir)) {
        argv.push("--ro-bind", dashDir, dashDir);
        for (const dept of DASHBOARD_DEPARTMENTS) {
          const dashFile = path.join(dashDir, `${dept}.json`);
          if (
            fsSync.existsSync(dashFile) &&
            checkWorkspaceWriteScope(`company/dashboards/${dept}.json`, canonicalRole).allowed
          ) {
            argv.push("--bind", dashFile, dashFile);
          }
        }
      }
    }

    for (const hostSecretDir of [
      path.join(realHome, ".80degrees"),
      path.join(realHome, ".ssh"),
      path.join(realHome, ".aws"),
      path.join(realHome, ".gnupg"),
    ]) {
      if (fsSync.existsSync(hostSecretDir)) {
        argv.push("--tmpfs", hostSecretDir);
      }
    }

    const wsInternal = path.join(realRoot, ".80degrees");
    const wsVault = path.join(wsInternal, "vault");
    if (fsSync.existsSync(wsInternal)) {
      argv.push("--tmpfs", wsInternal);
      if (fsSync.existsSync(wsVault)) {
        argv.push("--bind", wsVault, wsVault);
        for (const relDir of deniedVault.deniedDirs) {
          const absDir = path.join(wsVault, relDir);
          if (fsSync.existsSync(absDir)) {
            argv.push("--ro-bind", absDir, absDir);
          }
        }
        for (const relFile of deniedVault.deniedFiles) {
          for (const cand of [
            path.join(wsVault, relFile),
            path.join(wsVault, path.dirname(relFile), path.basename(relFile).toUpperCase()),
          ]) {
            if (fsSync.existsSync(cand)) {
              argv.push("--ro-bind", cand, cand);
            }
          }
        }
        for (const secretsName of ["SECRETS.env", "secrets.env"]) {
          const secretsEnv = path.join(wsVault, "00-charter", secretsName);
          if (fsSync.existsSync(secretsEnv)) {
            argv.push("--ro-bind", "/dev/null", secretsEnv);
          }
        }
      }
    }

    for (const rootSecret of PROTECTED_ROOT_FILE_LIST) {
      const p = path.join(realRoot, rootSecret);
      if (fsSync.existsSync(p)) {
        argv.push("--ro-bind", "/dev/null", p);
      }
    }
    const rootEntries = await fs.readdir(realRoot, { withFileTypes: true }).catch(() => []);
    for (const d of rootEntries) {
      if (d.isFile() && isEnvSecretFilename(d.name)) {
        const p = path.join(realRoot, d.name);
        argv.push("--ro-bind", "/dev/null", p);
      }
    }

    argv.push("--chdir", realRoot, "/bin/bash", "-c", rawCommand);
    return argv;
  }

  private async execKernelSandboxedBash(
    rawCommand: string,
    canonicalRole: string,
    baseEnv: Record<string, string | undefined>,
    requestedTimeout: number,
    signal?: AbortSignal
  ): Promise<WorkspaceToolExecutionResult> {
    const scratchTmp = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-sbx-"));
    const realScratchTmp = this.resolveRealPathOrFallback(scratchTmp);
    const realRoot = this.resolveRealPathOrFallback(this.rootAbs);
    const sandboxedEnv: Record<string, string | undefined> = {
      ...baseEnv,
      TMPDIR: realScratchTmp,
      TMP: realScratchTmp,
      TEMP: realScratchTmp,
    };

    try {
      if (process.platform === "darwin" && fsSync.existsSync("/usr/bin/sandbox-exec")) {
        const profile = this.buildDarwinSeatbeltProfile(realRoot, realScratchTmp, canonicalRole);
        return await this.spawnWithTimeoutAndCap(
          ["/usr/bin/sandbox-exec", "-p", profile, "/bin/bash", "-c", rawCommand],
          sandboxedEnv,
          requestedTimeout,
          signal
        );
      }

      if (process.platform === "linux") {
        const bwrapBin = Bun.which("bwrap");
        if (bwrapBin) {
          const bwrapArgv = await this.buildLinuxBubblewrapArgv(
            bwrapBin,
            realRoot,
            realScratchTmp,
            rawCommand,
            canonicalRole
          );
          return await this.spawnWithTimeoutAndCap(
            bwrapArgv,
            sandboxedEnv,
            requestedTimeout,
            signal
          );
        }
      }

      const fallbackCmd =
        process.platform === "win32"
          ? ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", rawCommand]
          : ["/bin/bash", "-c", rawCommand];
      return await this.spawnWithTimeoutAndCap(fallbackCmd, sandboxedEnv, requestedTimeout, signal);
    } finally {
      await fs.rm(scratchTmp, { recursive: true, force: true }).catch(() => {});
    }
  }

  private async spawnWithTimeoutAndCap(
    argv: string[],
    envMap: Record<string, string | undefined>,
    requestedTimeout: number,
    signal?: AbortSignal
  ): Promise<WorkspaceToolExecutionResult> {
    const proc = Bun.spawn(argv, {
      cwd: this.rootAbs,
      env: envMap,
      stdout: "pipe",
      stderr: "pipe",
    });

    let timedOut = false;
    let cancelledByCaller = false;
    const onAbort = () => {
      cancelledByCaller = true;
      try {
        proc.kill();
      } catch {}
    };
    if (signal?.aborted) {
      onAbort();
    } else if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill();
      } catch {}
    }, requestedTimeout * 1000);

    let stdoutText = "";
    let stderrText = "";
    let exitCode = 1;
    try {
      [stdoutText, stderrText, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
    if (cancelledByCaller) {
      return this.fail("Command cancelled.");
    }

    const combined = [stdoutText, stderrText].filter(Boolean).join(
      stdoutText && !stdoutText.endsWith("\n") ? "\n" : ""
    );
    const capped =
      Buffer.byteLength(combined, "utf-8") > DEFAULT_MAX_BASH_BYTES
        ? Buffer.from(combined, "utf-8")
            .subarray(0, DEFAULT_MAX_BASH_BYTES)
            .toString("utf-8") +
          `\n\n[Output truncated at ${Math.round(DEFAULT_MAX_BASH_BYTES / 1024)} KB]`
        : combined;

    if (timedOut) {
      return {
        ok: false,
        isError: true,
        content: [
          {
            type: "text",
            text: `${capped ? `${capped}\n\n` : ""}Command timed out after ${requestedTimeout}s.`,
          },
        ],
        details: { exitCode: -1, timedOut: true },
      };
    }

    if (exitCode !== 0) {
      return {
        ok: false,
        isError: true,
        content: [
          {
            type: "text",
            text: `${capped || "(no output)"}\n\nCommand exited with code ${exitCode}`,
          },
        ],
        details: { exitCode },
      };
    }

    return this.okText(capped || "(no output)", { exitCode: 0 });
  }
}
