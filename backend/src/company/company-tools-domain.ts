import { ROLE_ALIASES } from "./templates";
export const CANONICAL_BLACKBOARD_ARTIFACT_TYPES = [
  "bug_reproduction",
  "live_url",
  "launch_kit",
  "research",
  "git_milestone",
  "generic",
] as const;

export type CanonicalBlackboardArtifactType =
  (typeof CANONICAL_BLACKBOARD_ARTIFACT_TYPES)[number];

export const CANONICAL_BLACKBOARD_TASK_STATUSES = [
  "backlog",
  "in_progress",
  "review",
  "done",
  "blocked",
] as const;

export type CanonicalBlackboardTaskStatus =
  (typeof CANONICAL_BLACKBOARD_TASK_STATUSES)[number];

export const ALL_COMPANY_DOMAIN_TOOLS = [
  "blackboard",
  "crbn_research",
  "crbn_leads",
  "crbn_demo",
  "crbn_media",
  "crbn_engineering",
] as const;

export type CompanyDomainToolName = (typeof ALL_COMPANY_DOMAIN_TOOLS)[number];

export interface WorkspaceToolCatalogEntry {
  id: CompanyDomainToolName;
  label: string;
  description: string;
  alwaysOn?: boolean;
}

export const WORKSPACE_TOOLS_CATALOG: readonly WorkspaceToolCatalogEntry[] = [
  {
    id: "blackboard",
    label: "Blackboard & Events",
    description: "Kanban tasks, checkouts, deliverables, Red-Gate approvals, daily spend, readiness, and event bus",
    alwaysOn: true,
  },
  {
    id: "crbn_research",
    label: "Market & Competitor Research",
    description: "21-channel competitor teardowns, [E#] evidence, Reddit/HN/YouTube/ProductHunt, ad library, and SERP",
  },
  {
    id: "crbn_leads",
    label: "Sales Pipeline & Lead Enrichment",
    description: "Deduplicated ICP lead discovery, website contact/stack enrichment, and Sales Pipeline table CRUD",
  },
  {
    id: "crbn_demo",
    label: "Live App Demo & Inspector",
    description: "Inspect live DOM routes, capture Retina screenshots, and record 16:9 / 9:16 demo videos",
  },
  {
    id: "crbn_media",
    label: "Media & Video Studio",
    description: "Branded social cards, 4:5 PNG/PDF carousels, Gemini TTS/music/visuals, and story videos",
  },
  {
    id: "crbn_engineering",
    label: "Engineering Handoff",
    description: "Dispatch scoped coding and bug-fix tasks to the local Engineering Agent",
  },
];
const STRICT_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CANONICAL_ARTIFACT_TYPE_MAP: Record<CanonicalBlackboardArtifactType, true> = {
  bug_reproduction: true,
  live_url: true,
  launch_kit: true,
  research: true,
  git_milestone: true,
  generic: true,
};

export interface NormalizedBlackboardArtifactPayload {
  type: CanonicalBlackboardArtifactType;
  title: string;
  data: Record<string, unknown>;
  agent_id?: string;
  task_id?: string;
}

export interface NormalizeArtifactInput {
  type?: unknown;
  title?: unknown;
  data?: unknown;
  agentRole?: string | null;
  agentName?: string | null;
  sessionId?: string | null;
  agentId?: unknown;
  taskId?: unknown;
}

/**
 * Value Object governing Agenta Blackboard artifact wire payloads.
 * Maps any domain-specific kind (e.g. "seo_strategy", "spec", "video", "prd")
 * into canonical wire `type: "generic"` while preserving `data.artifact_kind`.
 */
export class BlackboardArtifactSpec {
  static isCanonicalType(raw: string): raw is CanonicalBlackboardArtifactType {
    return Object.hasOwn(CANONICAL_ARTIFACT_TYPE_MAP, raw);
  }

  static normalize(input: NormalizeArtifactInput): NormalizedBlackboardArtifactPayload {
    const rawTypeStr =
      typeof input.type === "string" && input.type.trim()
        ? input.type.trim().toLowerCase()
        : "generic";

    const isCanonical = BlackboardArtifactSpec.isCanonicalType(rawTypeStr);
    const wireType: CanonicalBlackboardArtifactType = isCanonical
      ? rawTypeStr
      : "generic";

    const rawData: Record<string, unknown> =
      input.data && typeof input.data === "object" && !Array.isArray(input.data)
        ? { ...(input.data as Record<string, unknown>) }
        : input.data !== undefined && input.data !== null
        ? { content: input.data }
        : {};

    if (!isCanonical && !rawData.artifact_kind) {
      rawData.artifact_kind = rawTypeStr;
    }
    if (input.agentRole && !rawData.agent_role) {
      rawData.agent_role = input.agentRole;
    }
    if (input.agentName && !rawData.agent_name) {
      rawData.agent_name = input.agentName;
    }
    if (input.sessionId && !rawData.session_id) {
      rawData.session_id = input.sessionId;
    }

    const title =
      typeof input.title === "string" && input.title.trim()
        ? input.title.trim()
        : "Artifact";

    const agentIdStr =
      typeof input.agentId === "string" ? input.agentId.trim() : "";
    const taskIdStr =
      typeof input.taskId === "string" ? input.taskId.trim() : "";

    return {
      type: wireType,
      title,
      data: rawData,
      ...(STRICT_UUID_RE.test(agentIdStr) ? { agent_id: agentIdStr } : {}),
      ...(STRICT_UUID_RE.test(taskIdStr) ? { task_id: taskIdStr } : {}),
    };
  }
}

const TASK_STATUS_ALIASES: Record<string, CanonicalBlackboardTaskStatus> = {
  backlog: "backlog",
  todo: "backlog",
  open: "backlog",
  pending: "backlog",
  queued: "backlog",
  in_progress: "in_progress",
  active: "in_progress",
  running: "in_progress",
  doing: "in_progress",
  review: "review",
  in_review: "review",
  awaiting_approval: "review",
  done: "done",
  completed: "done",
  complete: "done",
  blocked: "blocked",
  failed: "blocked",
};

/**
 * Value Object governing Agenta Blackboard Kanban task status transitions.
 */
export class BlackboardTaskStatusSpec {
  static normalize(raw: unknown): CanonicalBlackboardTaskStatus {
    const clean =
      typeof raw === "string"
        ? raw.trim().toLowerCase().replace(/[\s-]+/g, "_")
        : "";
    if (clean && Object.hasOwn(TASK_STATUS_ALIASES, clean)) {
      return TASK_STATUS_ALIASES[clean]!;
    }
    return "backlog";
  }
}

const ROLE_ALLOWED_DOMAIN_TOOLS: Record<string, readonly CompanyDomainToolName[]> = {
  ops: ["blackboard", "crbn_engineering", "crbn_research"],
  product: ["blackboard", "crbn_engineering", "crbn_research"],
  growth: [
    "blackboard",
    "crbn_engineering",
    "crbn_demo",
    "crbn_media",
    "crbn_research",
    "crbn_leads",
  ],
  sales: ["blackboard", "crbn_research", "crbn_leads"],
  support: ["blackboard", "crbn_engineering", "crbn_research", "crbn_demo"],
  finance: ["blackboard"],
  qa: ["blackboard", "crbn_engineering", "crbn_demo"],
  copywriter: ["blackboard", "crbn_research"],
  creative: ["blackboard", "crbn_demo", "crbn_media"],
  changelog: ["blackboard"],
};

export function canonicalizeCompanyRole(rawRole?: string | null): string {
  const clean = (rawRole || "").trim().toLowerCase();
  if (!clean) return "ops";
  // Strip random Agenta slug suffix like "creative-hll1n9" or "seo-content-agent-68469400"
  const candidates = [clean, clean.replace(/-[a-z0-9]{6,12}$/, "")];
  for (const cand of candidates) {
    if (Object.hasOwn(ROLE_ALIASES, cand)) {
      return ROLE_ALIASES[cand]!;
    }
    if (Object.hasOwn(ROLE_ALLOWED_DOMAIN_TOOLS, cand)) {
      return cand;
    }
    if (
      cand === "founder" ||
      cand === "human" ||
      cand === "admin" ||
      cand === "engineering"
    ) {
      return cand;
    }
  }
  return clean;
}

export function isCompanyDomainToolName(name: string): name is CompanyDomainToolName {
  return (ALL_COMPANY_DOMAIN_TOOLS as readonly string[]).includes(name);
}

/**
 * Interface Segregation: returns strictly the company domain tools authorized for `agentRole`.
 */
export function getAllowedCompanyToolNamesForRole(
  agentRole?: string | null
): readonly CompanyDomainToolName[] {
  const canonical = canonicalizeCompanyRole(agentRole);
  if (
    canonical === "founder" ||
    canonical === "human" ||
    canonical === "admin" ||
    canonical === "engineering"
  ) {
    return ALL_COMPANY_DOMAIN_TOOLS;
  }
  if (Object.hasOwn(ROLE_ALLOWED_DOMAIN_TOOLS, canonical)) {
    return ROLE_ALLOWED_DOMAIN_TOOLS[canonical]!;
  }
  return ["blackboard"];
}

export function isCompanyToolAllowedForRole(
  toolName: CompanyDomainToolName,
  agentRole?: string | null
): boolean {
  return getAllowedCompanyToolNamesForRole(agentRole).includes(toolName);
}

/**
 * Resolves an agent's active workspace domain tools:
 * - Explicit `savedWorkspaceTools` array (from `.80degrees_company.json` `agentSpecs[id].workspaceTools`)
 *   takes precedence so any baseline or custom agent can toggle tools On/Off in Agent Settings.
 * - `"blackboard"` is always included so coordination, artifact publishing, and Red-Gate approvals work.
 */
export function resolveAgentAllowedDomainTools(
  agentRole?: string | null,
  savedWorkspaceTools?: unknown
): CompanyDomainToolName[] {
  const canonical = canonicalizeCompanyRole(agentRole);
  if (
    canonical === "founder" ||
    canonical === "human" ||
    canonical === "admin" ||
    canonical === "engineering"
  ) {
    return [...ALL_COMPANY_DOMAIN_TOOLS];
  }
  if (Array.isArray(savedWorkspaceTools)) {
    const seen = new Set<CompanyDomainToolName>(["blackboard"]);
    for (const raw of savedWorkspaceTools) {
      if (typeof raw === "string" && isCompanyDomainToolName(raw.trim())) {
        seen.add(raw.trim() as CompanyDomainToolName);
      }
    }
    return ALL_COMPANY_DOMAIN_TOOLS.filter((t) => seen.has(t));
  }
  return [...getAllowedCompanyToolNamesForRole(agentRole)];
}

export function isCompanyToolAllowedForAgent(
  toolName: CompanyDomainToolName,
  agentRole?: string | null,
  savedWorkspaceTools?: unknown
): boolean {
  return resolveAgentAllowedDomainTools(agentRole, savedWorkspaceTools).includes(toolName);
}

const READ_ONLY_BLACKBOARD_ACTIONS: Record<string, true> = {
  briefing: true,
  agents: true,
  tasks: true,
  task_list: true,
  artifacts: true,
  artifact_list: true,
  approvals: true,
  approval_list: true,
  events: true,
  event_list: true,
  readiness: true,
};

const READ_ONLY_RESEARCH_SOURCES: Record<string, true> = {
  diff: true,
  evidence: true,
  content: true,
  reddit: true,
  hn: true,
  youtube: true,
  producthunt: true,
  ad_library: true,
  "ad-library": true,
  serp: true,
};

/**
 * Classifies whether a structured CRBN domain tool call is side-effect-free (allowed under
 * `permissionPolicy === "allow_reads"`) or mutates workspace files, SQLite state, spend, or external systems.
 */
export function isReadOnlyDomainToolCall(
  toolName: CompanyDomainToolName,
  input: Record<string, unknown>
): boolean {
  switch (toolName) {
    case "blackboard": {
      const rawAction = typeof input.action === "string" ? input.action : "briefing";
      const action = rawAction.trim().toLowerCase().replace(/-/g, "_");
      return Object.hasOwn(READ_ONLY_BLACKBOARD_ACTIONS, action);
    }
    case "crbn_research": {
      const rawSource = typeof input.source === "string" ? input.source.trim().toLowerCase() : "serp";
      return Object.hasOwn(READ_ONLY_RESEARCH_SOURCES, rawSource);
    }
    case "crbn_leads": {
      const action = typeof input.action === "string" ? input.action.trim().toLowerCase() : "list";
      return action === "list";
    }
    case "crbn_demo": {
      const rawOp = typeof input.op === "string" ? input.op.trim().toLowerCase() : "screenshot";
      const op = rawOp.replace(/_/g, "-");
      return op === "check-preview" || op === "inspect";
    }
    case "crbn_media": {
      const op = typeof input.op === "string" ? input.op.trim().toLowerCase() : "";
      return op === "models";
    }
    case "crbn_engineering":
      return false;
  }
}
