import { ROLE_ALIASES } from "./templates";
import { readPromptAsset } from "../prompts/loader";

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
  "crbn_release",
  "crbn_engineering",
  "crbn_demo",
  "crbn_media",
  "crbn_research",
  "crbn_leads",
] as const;

export type CompanyDomainToolName = (typeof ALL_COMPANY_DOMAIN_TOOLS)[number];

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
  ops: ["blackboard", "crbn_release", "crbn_engineering", "crbn_research"],
  product: ["blackboard", "crbn_engineering", "crbn_research"],
  growth: [
    "blackboard",
    "crbn_release",
    "crbn_engineering",
    "crbn_demo",
    "crbn_media",
    "crbn_research",
    "crbn_leads",
  ],
  sales: ["blackboard", "crbn_research", "crbn_leads"],
  support: ["blackboard", "crbn_engineering"],
  finance: ["blackboard"],
  qa: ["blackboard", "crbn_engineering", "crbn_demo"],
  copywriter: ["blackboard"],
  creative: ["blackboard", "crbn_demo", "crbn_media"],
  changelog: ["blackboard", "crbn_release"],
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

const KNOWN_CLI_DOC_NAMES: Record<string, true> = {
  blackboard: true,
  "crbn-demo": true,
  "crbn-media": true,
  "crbn-research": true,
  "crbn-leads": true,
  "crbn-release": true,
  "crbn-engineering": true,
};

export function getCliReferenceDoc(cliName: string): string | undefined {
  if (!Object.hasOwn(KNOWN_CLI_DOC_NAMES, cliName)) return undefined;
  return readPromptAsset(`cli-docs/${cliName}.md`).trimEnd();
}
