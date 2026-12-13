import * as crypto from "node:crypto";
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
    label: "Web & competitor research",
    description: "Research competitors, pricing, community discussions, search rankings, and ad libraries",
  },
  {
    id: "crbn_leads",
    label: "Lead discovery & CRM",
    description: "Discover target accounts, enrich contacts, and update the sales pipeline",
  },
  {
    id: "crbn_demo",
    label: "Live app preview & demo capture",
    description: "Inspect live app routes, capture screenshots, and record walkthrough videos",
  },
  {
    id: "crbn_media",
    label: "Media & graphic generation",
    description: "Generate branded social cards, carousels, voiceovers, and video assets",
  },
  {
    id: "crbn_engineering",
    label: "Send coding tasks to Engineering",
    description: "Hand off scoped product or bug-fix tasks to the Engineering Agent",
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
  product: ["blackboard", "crbn_engineering", "crbn_research", "crbn_demo", "crbn_media"],
  growth: [
    "blackboard",
    "crbn_engineering",
    "crbn_demo",
    "crbn_media",
    "crbn_research",
    "crbn_leads",
  ],
  sales: ["blackboard", "crbn_research", "crbn_leads", "crbn_demo", "crbn_media"],
  support: ["blackboard", "crbn_engineering", "crbn_research", "crbn_demo"],
  finance: ["blackboard"],
  qa: ["blackboard", "crbn_engineering", "crbn_demo"],
  copywriter: ["blackboard", "crbn_research"],
  creative: ["blackboard", "crbn_demo", "crbn_media"],
  changelog: ["blackboard", "crbn_media"],
};

const SORTED_ROLE_ALIAS_ENTRIES = Object.entries(ROLE_ALIASES).sort(
  (a, b) => b[0].length - a[0].length
);

const BUILTIN_ROLE_KEYS = [
  ...Object.keys(ROLE_ALLOWED_DOMAIN_TOOLS),
  "founder",
  "human",
  "admin",
  "engineering",
].sort((a, b) => b.length - a.length);

export function canonicalizeCompanyRole(rawRole?: string | null): string {
  const clean = (rawRole || "").trim().toLowerCase();
  if (!clean) return "ops";
  if (Object.hasOwn(ROLE_ALIASES, clean)) return ROLE_ALIASES[clean]!;
  if (BUILTIN_ROLE_KEYS.includes(clean)) return clean;

  for (const [alias, target] of SORTED_ROLE_ALIAS_ENTRIES) {
    if (clean.startsWith(`${alias}-`)) return target;
  }
  for (const builtin of BUILTIN_ROLE_KEYS) {
    if (clean.startsWith(`${builtin}-`)) return builtin;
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
const SKILL_KEYWORD_TOOL_RULES: ReadonlyArray<{
  pattern: RegExp;
  tools: readonly CompanyDomainToolName[];
}> = [
  {
    pattern: /\b(lead|leads|outbound|prospect|prospecting|cold[-_ ]?email|sales|deal|proposal)\b/i,
    tools: ["crbn_leads", "crbn_research"],
  },
  {
    pattern: /\b(research|competitor|teardown|seo|ai[-_ ]?seo|serp|reddit|market|pricing|copywriting|social[-_ ]?content|launch[-_ ]?strategy|content[-_ ]?strategy)\b/i,
    tools: ["crbn_research"],
  },
  {
    pattern: /\b(creative|carousel|media|story[-_ ]?video|ad[-_ ]?creative|paid[-_ ]?ads|social[-_ ]?card)\b/i,
    tools: ["crbn_media", "crbn_demo"],
  },
  {
    pattern: /\b(demo|screenshot|walkthrough|cro|page[-_ ]?cro|signup|onboarding[-_ ]?cro|paywall|qa|e2e)\b/i,
    tools: ["crbn_demo"],
  },
  {
    pattern: /\b(engineering|conversion[-_ ]?tracking|schema[-_ ]?markup|bug[-_ ]?triage)\b/i,
    tools: ["crbn_engineering"],
  },
];

export function inferDomainToolsFromSkills(
  attachedSkills?: unknown
): CompanyDomainToolName[] {
  if (!Array.isArray(attachedSkills) || attachedSkills.length === 0) {
    return [];
  }
  const inferred = new Set<CompanyDomainToolName>();
  for (const item of attachedSkills) {
    let haystack = "";
    if (typeof item === "string") {
      haystack = item;
    } else if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      haystack = [rec.slug, rec.name, rec.description]
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .join(" ");
    }
    if (!haystack) continue;
    for (const rule of SKILL_KEYWORD_TOOL_RULES) {
      if (rule.pattern.test(haystack)) {
        for (const t of rule.tools) inferred.add(t);
      }
    }
  }
  return ALL_COMPANY_DOMAIN_TOOLS.filter((t) => inferred.has(t));
}

export function resolveAgentAllowedDomainTools(
  agentRole?: string | null,
  savedWorkspaceTools?: unknown,
  attachedSkills?: unknown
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
  const combined = new Set<CompanyDomainToolName>([
    ...getAllowedCompanyToolNamesForRole(agentRole),
    ...inferDomainToolsFromSkills(attachedSkills),
  ]);
  return ALL_COMPANY_DOMAIN_TOOLS.filter((t) => combined.has(t));
}

export function isCompanyToolAllowedForAgent(
  toolName: CompanyDomainToolName,
  agentRole?: string | null,
  savedWorkspaceTools?: unknown,
  attachedSkills?: unknown
): boolean {
  return resolveAgentAllowedDomainTools(
    agentRole,
    savedWorkspaceTools,
    attachedSkills
  ).includes(toolName);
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
  diff_runs: true,
  evidence: true,
  list_runs: true,
  load_run: true,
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

export interface DynamicWorkspaceToolReadOnlyRule {
  field: string;
  values: readonly string[];
  defaultValue?: string;
}

export interface DynamicWorkspaceToolSpec {
  name: string;
  description: string;
  snippet: string;
  guidelines: readonly string[];
  parameters: Record<string, unknown>;
  asyncJob?: boolean;
  readOnly?: DynamicWorkspaceToolReadOnlyRule;
}

export const COMPANY_DOMAIN_TOOL_SPECS: readonly DynamicWorkspaceToolSpec[] = [
  {
    name: "blackboard",
    description:
      "Interact with the company Blackboard: read situational briefing/agents/events/readiness, manage Kanban tasks & checkouts, publish deliverables/artifacts, queue founder approvals, and emit company events.",
    snippet: "Manage Blackboard tasks, checkouts, artifacts, approvals, readiness & events",
    guidelines: [
      "Canonical artifact types are bug_reproduction, live_url, launch_kit, research, git_milestone, generic (any custom kind is stored as generic with data.artifact_kind).",
    ],
    asyncJob: false,
    readOnly: {
      field: "action",
      defaultValue: "briefing",
      values: [
        "briefing",
        "agents",
        "tasks",
        "task_list",
        "artifacts",
        "artifact_list",
        "approvals",
        "approval_list",
        "events",
        "readiness",
      ],
    },
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "briefing",
            "agents",
            "tasks",
            "task_create",
            "task_update",
            "task_checkout",
            "task_release",
            "artifacts",
            "artifact_create",
            "approvals",
            "approval_request",
            "events",
            "event_emit",
            "readiness",
          ],
          description: "Blackboard operation to execute",
        },
        title: { type: "string", description: "Task, artifact, or approval title" },
        description: { type: "string", description: "Task description or acceptance criteria" },
        priority: {
          type: "string",
          enum: ["low", "medium", "high", "urgent"],
          description: "Task priority (for task_create)",
        },
        status: {
          type: "string",
          enum: ["backlog", "in_progress", "review", "done", "blocked", "pending", "approved", "rejected"],
          description: "Task or filter status",
        },
        taskId: {
          type: "string",
          description:
            "Target task UUID (for task_update, task_checkout, task_release, artifact_create, approval_request)",
        },
        runId: {
          type: "string",
          description: "Execution run identifier (for task_checkout / task_release)",
        },
        ttlMs: {
          type: "number",
          description: "Optional checkout lease TTL in milliseconds (for task_checkout)",
        },
        assignee: { type: "string", description: "Agent role, initials, or workflow UUID" },
        dependencies: {
          type: "array",
          items: { type: "string" },
          description: "Task dependency UUIDs (for task_create)",
        },
        commitHash: { type: "string", description: "Git commit SHA (optional for task_update)" },
        type: {
          type: "string",
          description:
            "Artifact type (bug_reproduction, live_url, launch_kit, research, git_milestone, generic, or semantic kind like demo_video / seo_strategy)",
        },
        data: {
          type: "object",
          additionalProperties: true,
          description: "Structured artifact metadata object (for artifact_create)",
        },
        actionType: {
          type: "string",
          description: "Red-gate approval action type (publish_post, send_campaign, launch_ad_campaign, send_proposal, publish_release, refund)",
        },
        topic: { type: "string", description: "Event topic filter (for events) or topic to emit (for event_emit)" },
        limit: { type: "number", description: "Max recent events to return (for events)" },
        hopCount: { type: "number", description: "Optional event hop count (for event_emit)" },
        correlationId: { type: "string", description: "Optional event correlation ID (for event_emit)" },
        payload: {
          type: "object",
          additionalProperties: true,
          description: "Structured payload object (for approval_request or event_emit)",
        },
      },
      required: ["action"],
    },
  },
  {
    name: "crbn_demo",
    description:
      "Inspect the live application DOM, capture Retina screenshots, or record interactive 16:9 / 9:16 product walkthrough .mp4 videos.",
    snippet: "Inspect live UI, capture screenshots & record demo videos",
    guidelines: [],
    asyncJob: true,
    readOnly: {
      field: "op",
      defaultValue: "screenshot",
      values: ["check_preview", "check-preview", "inspect"],
    },
    parameters: {
      type: "object",
      properties: {
        op: {
          type: "string",
          enum: ["inspect", "screenshot", "record", "check_preview"],
          description: "Demo studio operation",
        },
        route: { type: "string", description: "Application route path (e.g. '/')" },
        baseUrl: {
          type: "string",
          description: "Optional local dev server URL (e.g. 'http://127.0.0.1:3000') when preview/live_url is not set",
        },
        aspect: { type: "string", enum: ["16:9", "9:16"], description: "Viewport aspect ratio" },
        hook: { type: "string", description: "Optional opening hook caption" },
        cta: { type: "string", description: "Optional closing CTA caption" },
        steps: {
          type: "array",
          items: { type: "object", additionalProperties: true },
          description: "Playwright interaction steps (click, fill, scroll, wait, navigate)",
        },
        captions: {
          type: "array",
          items: { type: "object", additionalProperties: true },
          description: "Timed caption segments [{startSec, endSec, text}]",
        },
        voiceover: { type: "string", description: "Optional relative path to voiceover .mp3" },
        out: { type: "string", description: "Output workspace path under company/artifacts/growth/" },
      },
      required: ["op"],
    },
  },
  {
    name: "crbn_media",
    description:
      "Produce branded cards, 4:5 PNG/PDF carousels, AI images/edits, TTS voiceover, Lyria instrumental music, Veo 3.1 AI B-roll clips, background stills, or multi-scene story videos via the Platform Gemini Media Engine.",
    snippet: "Render branded cards, carousels, AI images, audio & story videos",
    guidelines: [
      "Never ask AI image/video models to draw product UI, screens, logos, or text.",
    ],
    asyncJob: true,
    readOnly: {
      field: "op",
      values: ["models"],
    },
    parameters: {
      type: "object",
      properties: {
        op: {
          type: "string",
          enum: ["models", "image", "bg_image", "ai_clip", "compose", "tts", "music", "card", "carousel"],
          description: "Media studio operation",
        },
        spec: {
          type: "object",
          additionalProperties: true,
          description: "Structured CardSpec, CarouselSpec, StoryVideoSpec, or TTS spec",
        },
        prompt: { type: "string", description: "Visual or musical prompt (for image, bg_image, ai_clip, music)" },
        text: { type: "string", description: "Spoken script text (for tts)" },
        progression: { type: "string", description: "Camera/scene progression (for ai_clip)" },
        image: { type: "string", description: "Optional primary reference image relative path (for image, bg_image, ai_clip)" },
        images: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of up to 14 reference image relative paths for multi-reference image generation or editing",
        },
        last_frame_image: {
          type: "string",
          description: "Optional ending frame image relative path for Veo 3.1 first-to-last frame interpolation (for ai_clip)",
        },
        aspect: { type: "string", description: "Aspect ratio (16:9, 9:16, 4:5, 1:1, 3:2, 2:3, 4:3, 3:4)" },
        duration: { type: "number", description: "Veo 3.1 clip duration in seconds (4, 6, or 8)" },
        quality: { type: "string", enum: ["auto", "fast", "flash", "pro"], description: "Quality tier (fast/flash default, pro for hero assets)" },
        voice: { type: "string", description: "Voice name (Kore, Puck, Charon, Fenrir, Aoede)" },
        model: { type: "string", description: "Optional Gemini/Veo/Lyria model selector" },
        out: { type: "string", description: "Output workspace path under company/artifacts/<department>/" },
      },
      required: ["op"],
    },
  },
  {
    name: "crbn_research",
    description:
      "Run deterministic 21-channel competitor marketing teardowns (GTM pixels, sitemaps, Wayback, Apple EU Ads, Meta/Google/LinkedIn ads, social, Reddit), diff runs over time, inspect [E#] evidence, or run Reddit/HN/YouTube/ProductHunt/SERP research.",
    snippet: "Competitor marketing teardowns, diffs, ad libraries & cited research",
    guidelines: [
      "For competitor research, call source='teardown' with url='<domain>', then cite returned [E#] IDs and call source='evidence' or source='content' for details.",
    ],
    asyncJob: true,
    readOnly: {
      field: "source",
      defaultValue: "serp",
      values: [
        "diff",
        "evidence",
        "content",
        "reddit",
        "hn",
        "youtube",
        "producthunt",
        "ad_library",
        "serp",
      ],
    },
    parameters: {
      type: "object",
      properties: {
        source: {
          type: "string",
          enum: [
            "teardown",
            "diff",
            "evidence",
            "content",
            "reddit",
            "hn",
            "youtube",
            "producthunt",
            "ad_library",
            "serp",
          ],
          description: "Research mode or channel",
        },
        url: { type: "string", description: "Target domain, URL, or App Store URL (for teardown or diff)" },
        query: { type: "string", description: "Search query, domain, or runId" },
        runId: { type: "string", description: "Saved teardown runId (for evidence or content)" },
        runA: { type: "string", description: "Older runId (optional for diff)" },
        runB: { type: "string", description: "Newer runId (optional for diff)" },
        ids: {
          type: "array",
          items: { type: "string" },
          description: "Evidence IDs such as ['E1', 'E4'] (for evidence)",
        },
        platform: {
          type: "string",
          description: "Optional platform filter such as meta_ads, tiktok, reddit (for content)",
        },
        sort: {
          type: "string",
          enum: ["top", "newest", "longest_running"],
          description: "Sort order for content items",
        },
        areas: {
          type: "array",
          items: { type: "string" },
          description: "Optional subset of teardown areas (seo, history, apps, paid, social, founders, community)",
        },
        handles: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "Optional known social handles override ({ x, instagram, tiktok, youtube, linkedin })",
        },
        maxCredits: {
          type: "number",
          description: "Max ScrapeCreators credits for teardown (default 50)",
        },
        limit: { type: "number", description: "Max results to return (default 10)" },
        minDaysActive: { type: "number", description: "Minimum days active filter for ad_library" },
      },
      required: ["source"],
    },
  },
  {
    name: "crbn_leads",
    description:
      "Discover, enrich, list, upsert, and suppress deduplicated ICP prospect accounts in the Sales Pipeline.",
    snippet: "Manage deduplicated ICP leads & enrichment",
    guidelines: [],
    asyncJob: false,
    readOnly: {
      field: "action",
      defaultValue: "list",
      values: ["list"],
    },
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "discover", "enrich", "upsert", "suppress"],
          description: "Leads pipeline operation",
        },
        query: { type: "string", description: "ICP discovery or search query (for discover or list)" },
        target: { type: "string", description: "Company domain to enrich or suppress" },
        domain: { type: "string", description: "Company domain (for suppress or enrich)" },
        email: { type: "string", description: "Contact email address (for suppress)" },
        reason: {
          type: "string",
          description: "Suppression reason: bounced, unsubscribed, or do_not_contact (for suppress)",
        },
        stage: { type: "string", description: "Optional stage filter (for list)" },
        minScore: { type: "number", description: "Optional minimum ICP score filter (for list)" },
        limit: { type: "number", description: "Maximum leads to discover (for discover)" },
        lead: { type: "object", additionalProperties: true, description: "Single lead object (for upsert)" },
        leads: {
          type: "array",
          items: { type: "object", additionalProperties: true },
          description: "Batch of lead objects (for upsert)",
        },
      },
      required: ["action"],
    },
  },
  {
    name: "crbn_engineering",
    description:
      "Dispatch a scoped coding task to the local 80degrees Engineering Agent.",
    snippet: "Dispatch coding work to Engineering Agent",
    guidelines: [],
    asyncJob: false,
    parameters: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Clear implementation instructions and acceptance criteria" },
        taskId: { type: "string", description: "Optional linked Blackboard task UUID" },
      },
      required: ["prompt"],
    },
  },
];

export const COMPANY_DOMAIN_TOOL_SPECS_DIGEST = crypto
  .createHash("sha256")
  .update(JSON.stringify(COMPANY_DOMAIN_TOOL_SPECS))
  .digest("hex")
  .slice(0, 16);
