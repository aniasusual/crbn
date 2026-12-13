import {
  CHANGELOG_AGENT_SKILLS,
  COPYWRITER_AGENT_SKILLS,
  CREATIVE_AGENT_SKILLS,
  FINANCE_AGENT_SKILLS,
  GROWTH_AGENT_SKILLS,
  OPS_AGENT_SKILLS,
  PRODUCT_AGENT_SKILLS,
  QA_AGENT_SKILLS,
  SALES_AGENT_SKILLS,
  SUPPORT_AGENT_SKILLS,
  type InlineAgentSkill,
} from "./company-skills";
import {
  readAgentSetupGuide,
  renderAgentInstructions,
} from "../prompts/loader";

export interface AgentTemplatePackage {
  id: string;
  /**
   * Legacy Agenta template slug/alias preserved for backward-compatible workflow matching
   * across existing projects (`seo-content-agent-*`, `weekly-report-*`).
   */
  templateKey: string;
  /**
   * When false/omitted (default for all CRBN baseline agents), provisions a clean
   * `agenta:builtin:agent:v0` workflow directly without calling `/agent-templates/load`
   * on stock Agenta packages that seed conflicting `00-context/` or `seo-workspace` files.
   */
  loadStockAgentaTemplate?: boolean;
  name: string;
  category:
    | "Operations"
    | "Product"
    | "Engineering"
    | "Marketing"
    | "Sales"
    | "Support"
    | "Finance"
    | "Knowledge";
  department: "hq" | "product" | "engineering" | "growth" | "sales" | "support" | "finance";
  parentId: string;
  subagentIds?: readonly string[];
  role: string;
  description: string;
  initials: string;
  color: string;
  model?: string;
  starterPrompts: string[];
  defaultSkills?: readonly InlineAgentSkill[];
  connections: Array<{
    key: string;
    required: boolean;
    purpose: string;
    options: Array<{
      kind: "gateway" | "mcp" | "internal";
      provider: string;
      integration?: string;
    }>;
    setup_notes?: string;
  }>;
  instructionsPrompt: (projectName: string, projectDesc?: string) => string;
  setupGuide: string;
}

export const BASELINE_COMPANY_AGENTS: AgentTemplatePackage[] = [
  {
    id: "ops",
    templateKey: "weekly-report",
    name: "Chief of Staff",
    category: "Operations",
    department: "hq",
    parentId: "founder",
    subagentIds: ["product", "growth", "sales", "support", "finance", "qa"],
    role: "Executive & Company Coordinator",
    description: "Tracks company OKRs, orchestrates all 6 department leads, and compiles high-signal executive briefings.",
    initials: "COS",
    color: "#1E3A8A",
    starterPrompts: [
      "Give me a simple update on where things stand and what to do next",
      "What should we focus on this week to get our first users?",
      "Coordinate our next steps across product, growth, and engineering"
    ],
    defaultSkills: OPS_AGENT_SKILLS,
    connections: [
      {
        key: "workspace-repo-access",
        required: true,
        purpose: "Inspect project workspace and file changes",
        options: [{ kind: "internal", provider: "80degrees" }],
        setup_notes: "Connected to project workspace files"
      },
      {
        key: "publish-executive-report",
        required: false,
        purpose: "Publish weekly digests and operational briefs",
        options: [
          { kind: "gateway", provider: "composio", integration: "slack" },
          { kind: "gateway", provider: "composio", integration: "notion" }
        ],
        setup_notes: "Post company reports to Slack or Notion"
      }
    ],
    instructionsPrompt: (projectName: string, projectDesc?: string) =>
      renderAgentInstructions("ops", projectName, projectDesc),
    setupGuide: readAgentSetupGuide("ops"),
  },
  {
    id: "product",
    templateKey: "",
    name: "Product, Research & PRD Lead",
    category: "Product",
    department: "product",
    parentId: "ops",
    role: "Product Strategy, Market Research & PRD Lead",
    description: "Synthesizes market/competitor feature gaps, maintains ICP & brand guidelines, and writes implementation-ready PRDs.",
    initials: "PRD",
    color: "#9333EA",
    starterPrompts: [
      "Check competitors and suggest the single best improvement to build next",
      "Who is our ideal customer and what makes our app better for them?",
      "Check our signup and first-time user flow for anything confusing"
    ],
    defaultSkills: PRODUCT_AGENT_SKILLS,
    connections: [
      {
        key: "product-codebase-and-research",
        required: true,
        purpose: "Inspect live project code, routes, and market research sources",
        options: [
          { kind: "internal", provider: "80degrees" },
          { kind: "gateway", provider: "composio", integration: "composio_search" }
        ],
        setup_notes: "Bound to project codebase and market search"
      }
    ],
    instructionsPrompt: (projectName: string, projectDesc?: string) =>
      renderAgentInstructions("product", projectName, projectDesc),
    setupGuide: readAgentSetupGuide("product"),
  },
  {
    id: "changelog",
    templateKey: "changelog-writer",
    name: "Release Manager",
    category: "Engineering",
    department: "engineering",
    parentId: "growth",
    role: "Docs & Release Specialist",
    description: "Transforms git commits into customer-facing release notes and keeps documentation synchronized with shipped code.",
    initials: "RM",
    color: "#0F766E",
    starterPrompts: [
      "Write simple release notes for what we shipped recently",
      "Summarize our latest updates in plain language for users",
      "Check if our README matches what the app actually does today"
    ],
    defaultSkills: CHANGELOG_AGENT_SKILLS,
    connections: [
      {
        key: "git-commits-and-diffs",
        required: true,
        purpose: "Read repository git history and commit diffs",
        options: [
          { kind: "gateway", provider: "composio", integration: "github" },
          { kind: "internal", provider: "80degrees" }
        ],
        setup_notes: "Read commits, pull requests, and releases"
      }
    ],
    instructionsPrompt: (projectName: string) =>
      renderAgentInstructions("changelog", projectName),
    setupGuide: readAgentSetupGuide("changelog"),
  },
  {
    id: "qa",
    templateKey: "pr-reviewer",
    name: "QA, E2E & Security Reviewer",
    category: "Engineering",
    department: "engineering",
    parentId: "ops",
    role: "Code Quality, Preview E2E & Security Specialist",
    description: "Audits diffs and live previews in one pass for regressions, broken access control, secrets leaks, OWASP flaws, and missing tests.",
    initials: "QA",
    color: "#2563EB",
    starterPrompts: [
      "Test our app and check recent changes for any bugs",
      "Check for anything broken or unsafe before we share the app",
      "Look over our main pages and flag anything that feels slow or broken"
    ],
    defaultSkills: QA_AGENT_SKILLS,
    connections: [
      {
        key: "read-the-diff-and-post-review-comments",
        required: true,
        purpose: "Read code diffs and provide inline comments",
        options: [
          { kind: "gateway", provider: "composio", integration: "github" },
          { kind: "internal", provider: "80degrees" }
        ],
        setup_notes: "Read PR diffs and provide architectural reviews"
      }
    ],
    instructionsPrompt: (projectName: string) =>
      renderAgentInstructions("qa", projectName),
    setupGuide: readAgentSetupGuide("qa"),
  },
  {
    id: "growth",
    templateKey: "seo-content-agent",
    name: "Growth, SEO & Ads Lead",
    category: "Marketing",
    department: "growth",
    parentId: "ops",
    subagentIds: ["copywriter", "creative", "changelog"],
    role: "Growth Strategy, SEO/GEO, Social Intel & Paid Ads Lead",
    description: "Leads community buyer-intent research, competitor ad teardowns, technical/AI-search SEO (llms.txt), and organic + paid ad campaigns.",
    initials: "GM",
    color: "#059669",
    starterPrompts: [
      "Find where our target users hang out online and how to reach them",
      "How can we get our first 20–100 real users without paid ads?",
      "Help people find our app on Google and AI search"
    ],
    defaultSkills: GROWTH_AGENT_SKILLS,
    connections: [
      {
        key: "web-search-research",
        required: true,
        purpose: "Research search keywords, market competitors, and industry trends",
        options: [
          { kind: "internal", provider: "80degrees" },
          { kind: "gateway", provider: "composio", integration: "composio_search" },
          { kind: "gateway", provider: "composio", integration: "google_search_console" }
        ],
        setup_notes: "Search engine analysis & web research"
      },
      {
        key: "paid-ads-channels",
        required: false,
        purpose: "Stage PAUSED ad campaigns, launch approved campaigns, and auto-pause on CPA/CTR breach",
        options: [
          { kind: "gateway", provider: "composio", integration: "meta_ads" },
          { kind: "gateway", provider: "composio", integration: "google_ads" },
          { kind: "gateway", provider: "composio", integration: "tiktok_ads" },
          { kind: "gateway", provider: "composio", integration: "linkedin_ads" },
          { kind: "gateway", provider: "composio", integration: "x_ads" }
        ],
        setup_notes: "Paid acquisition channels (Day-1 DRAFT_ONLY until connected)"
      }
    ],
    instructionsPrompt: (projectName: string, projectDesc?: string) =>
      renderAgentInstructions("growth", projectName, projectDesc),
    setupGuide: readAgentSetupGuide("growth"),
  },
  {
    id: "copywriter",
    templateKey: "content-repurposer",
    name: "Social & Lifecycle Copywriter",
    category: "Marketing",
    department: "growth",
    parentId: "growth",
    role: "Multi-Platform Social, Community & Lifecycle Email Specialist",
    description: "Writes product-grounded posts across X, LinkedIn, Reddit, Product Hunt, YouTube, Instagram, TikTok, Discord, and lifecycle email sequences.",
    initials: "CW",
    color: "#D97706",
    starterPrompts: [
      "Write a genuine launch post for X / Twitter in our voice",
      "Write a clear LinkedIn post announcing what we built",
      "Draft a short welcome email for new signups"
    ],
    defaultSkills: COPYWRITER_AGENT_SKILLS,
    connections: [
      {
        key: "social-media-publishing",
        required: false,
        purpose: "Publish launch updates to social accounts",
        options: [
          { kind: "gateway", provider: "composio", integration: "twitter" },
          { kind: "gateway", provider: "composio", integration: "linkedin" },
          { kind: "gateway", provider: "composio", integration: "reddit" },
          { kind: "gateway", provider: "composio", integration: "youtube" },
          { kind: "gateway", provider: "composio", integration: "instagram" },
          { kind: "gateway", provider: "composio", integration: "tiktok" },
          { kind: "gateway", provider: "composio", integration: "discord" },
          { kind: "gateway", provider: "composio", integration: "gmail" },
          { kind: "gateway", provider: "composio", integration: "resend" },
          { kind: "gateway", provider: "composio", integration: "loops" }
        ],
      }
    ],
    instructionsPrompt: (projectName: string, projectDesc?: string) =>
      renderAgentInstructions("copywriter", projectName, projectDesc),
    setupGuide: readAgentSetupGuide("copywriter"),
  },
  {
    id: "creative",
    templateKey: "",
    name: "Demo Video & Ad Creative Producer",
    category: "Marketing",
    department: "growth",
    parentId: "growth",
    role: "Live-App Demo Video, Motion & Visual Asset Producer",
    description: "Produces real-UI 16:9 & 9:16 demo videos, 4:5 PNG/PDF carousels, social/OG cards, and ad creatives.",
    initials: "CR",
    color: "#DB2777",
    starterPrompts: [
      "Record a short walkthrough video of our live app",
      "Create clean social preview cards from our real app screens",
      "Make a launch visual pack (demo video + social cards) for our app"
    ],
    defaultSkills: CREATIVE_AGENT_SKILLS,
    connections: [
      {
        key: "live-app-media-studio",
        required: true,
        purpose: "Capture live UI routes, record Playwright/FFmpeg walkthroughs, and compose multi-scene story videos",
        options: [{ kind: "internal", provider: "80degrees" }],
        setup_notes: "Zero-account local/deployed Chromium + FFmpeg studio"
      },
      {
        key: "voiceover-and-background-media",
        required: false,
        purpose: "Generate Veo 3.1 AI story B-roll clips, Gemini scene images & edits, natural TTS voiceover, and Lyria music via the Platform Media Engine",
        options: [{ kind: "internal", provider: "80degrees", integration: "media-proxy" }],
        setup_notes: "Powered by the 80degrees Platform Gemini Media Engine under Yellow-Gate governance"
      }
    ],
    instructionsPrompt: (projectName: string) =>
      renderAgentInstructions("creative", projectName),
    setupGuide: readAgentSetupGuide("creative"),
  },
  {
    id: "sales",
    templateKey: "outbound-prospecting",
    name: "Sales, Prospecting & Proposals Lead",
    category: "Sales",
    department: "sales",
    parentId: "ops",
    role: "ICP Prospecting, Signal Outreach & Deal Desk Lead",
    description: "Builds ICP prospect lists, drafts signal-based 1:1 outreach, prepares pre-call briefs, and creates custom deal proposals.",
    initials: "SO",
    color: "#B45309",
    starterPrompts: [
      "Find 10 real companies or people who would benefit from our app",
      "Draft a short, friendly outreach message we can send to prospects",
      "What pain points will make buyers want to try us right now?"
    ],
    defaultSkills: SALES_AGENT_SKILLS,
    connections: [
      {
        key: "lead-crm-access",
        required: false,
        purpose: "Sync leads, email threads, and contact stages",
        options: [
          { kind: "gateway", provider: "composio", integration: "hubspot" },
          { kind: "gateway", provider: "composio", integration: "attio" },
          { kind: "gateway", provider: "composio", integration: "gmail" },
          { kind: "gateway", provider: "composio", integration: "googlecalendar" },
          { kind: "gateway", provider: "composio", integration: "stripe" }
        ],
      }
    ],
    instructionsPrompt: (projectName: string, projectDesc?: string) =>
      renderAgentInstructions("sales", projectName, projectDesc),
    setupGuide: readAgentSetupGuide("sales"),
  },
  {
    id: "support",
    templateKey: "support-reply-drafter",
    name: "Support & Bug Triage Lead",
    category: "Support",
    department: "support",
    parentId: "ops",
    role: "Technical Support & Deterministic Bug Triage Lead",
    description: "Answers customer inquiries from verified source code/docs and escalates reproducible defects to Engineering.",
    initials: "CS",
    color: "#7C3AED",
    starterPrompts: [
      "Write a clear, helpful FAQ page for new users",
      "Help me reply warmly to a user who ran into an issue",
      "Group recent user feedback into the top things we should fix"
    ],
    defaultSkills: SUPPORT_AGENT_SKILLS,
    connections: [
      {
        key: "support-channel-ingress",
        required: false,
        purpose: "Read support tickets and post answers",
        options: [
          { kind: "gateway", provider: "composio", integration: "discord" },
          { kind: "gateway", provider: "composio", integration: "slack" },
          { kind: "gateway", provider: "composio", integration: "zendesk" },
          { kind: "gateway", provider: "composio", integration: "intercom" },
          { kind: "gateway", provider: "composio", integration: "gmail" }
        ],
      }
    ],
    instructionsPrompt: (projectName: string) =>
      renderAgentInstructions("support", projectName),
    setupGuide: readAgentSetupGuide("support"),
  },
  {
    id: "finance",
    templateKey: "",
    name: "Finance, Billing & Legal Ops Lead",
    category: "Finance",
    department: "finance",
    parentId: "ops",
    role: "Revenue Operations, Unit Economics & Legal Compliance Lead",
    description: "Monitors Stripe MRR/dunning, tracks LLM/media/cloud unit margins, and audits Terms, Privacy, and subprocessors against code.",
    initials: "FIN",
    color: "#475569",
    starterPrompts: [
      "Recommend simple pricing plans and check our running costs",
      "Draft a plain, accurate Privacy Policy and Terms page for our app",
      "Check if payments and billing are ready before we charge users"
    ],
    defaultSkills: FINANCE_AGENT_SKILLS,
    connections: [
      {
        key: "billing-and-revenue-ops",
        required: false,
        purpose: "Read subscription MRR, invoices, and dunning events",
        options: [
          { kind: "gateway", provider: "composio", integration: "stripe" },
          { kind: "internal", provider: "80degrees" }
        ],
        setup_notes: "Stripe billing metrics & local spend ledger"
      }
    ],
    instructionsPrompt: (projectName: string, projectDesc?: string) =>
      renderAgentInstructions("finance", projectName, projectDesc),
    setupGuide: readAgentSetupGuide("finance"),
  }
];


export function inferDepartmentFromCategory(
  category?: string | null,
  explicitDepartment?: string | null
): "hq" | "product" | "engineering" | "growth" | "sales" | "support" | "finance" {
  const exp = (explicitDepartment || "").trim().toLowerCase();
  if (
    exp === "hq" ||
    exp === "product" ||
    exp === "engineering" ||
    exp === "growth" ||
    exp === "sales" ||
    exp === "support" ||
    exp === "finance"
  ) {
    return exp;
  }
  const cat = (category || "").trim().toLowerCase();
  if (cat === "product" || cat === "design") return "product";
  if (cat === "engineering") return "engineering";
  if (cat === "marketing" || cat === "growth") return "growth";
  if (cat === "sales") return "sales";
  if (cat === "support" || cat === "customer") return "support";
  if (cat === "finance" || cat === "legal") return "finance";
  return "hq";
}

export function getDefaultSubagentIdsForParent(
  parentAgentId?: string | null,
  rosterPool?: ReadonlyArray<Partial<ResolvedAgentMeta>>
): string[] | null {
  if (!parentAgentId || typeof parentAgentId !== "string") return null;
  const clean = parentAgentId.trim().toLowerCase();
  if (!clean) return null;
  const canonical = ROLE_ALIASES[clean] || clean;

  const ordered: string[] = [];
  const seen = new Set<string>();
  const pushChild = (id?: string | null) => {
    const trimmed = (id || "").trim();
    if (!trimmed) return;
    const lower = trimmed.toLowerCase();
    if (lower === canonical || lower === "engineering" || seen.has(lower)) return;
    seen.add(lower);
    ordered.push(trimmed);
  };

  const parentTpl = BASELINE_COMPANY_AGENTS.find((b) => b.id.toLowerCase() === canonical);
  if (parentTpl?.subagentIds) {
    for (const cid of parentTpl.subagentIds) {
      pushChild(cid);
    }
  }
  for (const tpl of BASELINE_COMPANY_AGENTS) {
    if (tpl.parentId.toLowerCase() === canonical) {
      pushChild(tpl.id);
    }
  }

  if (Array.isArray(rosterPool)) {
    for (const ag of rosterPool) {
      if (!ag || ag.isEngineering || !ag.id) continue;
      const rawParent = ag.parentId?.trim().toLowerCase();
      const resolvedParent = rawParent
        ? ROLE_ALIASES[rawParent] || rawParent
        : ag.isCustom
        ? "ops"
        : undefined;
      if (resolvedParent === canonical) {
        pushChild(ag.id);
      }
    }
  }

  return ordered.length > 0 ? ordered : null;
}
export function buildAgentPackageFiles(
  agent: AgentTemplatePackage,
  projectName: string,
  projectDesc?: string
): {
  "plugin.json": string;
  "ai.agenta/agents.json": string;
  "ai.agenta/agents/AGENTS.md": string;
  "ai.agenta/agents/SETUP.md": string;
} {
  const pluginJson = JSON.stringify(
    {
      $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
      name: agent.id,
      version: "1.0.0",
      description: agent.description,
      author: { name: "80degrees" },
      license: "Apache-2.0",
      keywords: [agent.category.toLowerCase(), "agent-template", "company", "80degrees"],
      extensions: {
        "ai.agenta": {
          manifest: "./ai.agenta/agents.json"
        }
      }
    },
    null,
    2
  );

  const agentsJson = JSON.stringify(
    {
      schema_version: 1,
      entry: agent.id,
      agents: {
        [agent.id]: {
          name: agent.name,
          description: agent.description,
          instructions: `./ai.agenta/agents/${agent.id}/AGENTS.md`,
          setup: `./ai.agenta/agents/${agent.id}/SETUP.md`,
          connections: agent.connections
        }
      }
    },
    null,
    2
  );

  const agentsMd = agent.instructionsPrompt(projectName, projectDesc);
  const setupMd = agent.setupGuide;

  return {
    "plugin.json": pluginJson,
    "ai.agenta/agents.json": agentsJson,
    "ai.agenta/agents/AGENTS.md": agentsMd,
    "ai.agenta/agents/SETUP.md": setupMd
  };
}

export interface ResolvedAgentMeta {
  id: string;
  name: string;
  role: string;
  category: string;
  department?: string;
  parentId?: string;
  initials: string;
  color: string;
  model?: string;
  starterPrompts?: string[];
  workflowId?: string;
  slug?: string;
  templateKey?: string;
  isCustom?: boolean;
  isEngineering?: boolean;
}

/**
 * Local crbn host coding agent (pi-harness). Runs locally in crbn IDE rather than as an Agenta workflow.
 * Uses a single reserved sentinel UUID only when persisting to Agenta's UUID-typed `assignee_agent_id` column.
 */
export const LOCAL_ENGINEERING_UUID = "00000000-0000-4000-8000-000000000e01";

export const ENGINEERING_AGENT_META: ResolvedAgentMeta = {
  id: "engineering",
  name: "Engineering Agent",
  role: "Full-Stack Coding & Dev Server Agent (80degrees IDE)",
  category: "Engineering",
  initials: "ENG",
  color: "#EA580C",
  workflowId: LOCAL_ENGINEERING_UUID,
  isCustom: false,
  isEngineering: true,
};

export const ROLE_ALIASES: Record<string, string> = {
  ops: "ops",
  cos: "ops",
  chief: "ops",
  "chief-of-staff": "ops",
  "weekly-report": "ops",
  product: "product",
  prod: "product",
  prd: "product",
  "lead-product": "product",
  "lead.product": "product",
  "prod-spec-writer": "product",
  changelog: "changelog",
  rm: "changelog",
  release: "changelog",
  "release-manager": "changelog",
  "changelog-writer": "changelog",
  qa: "qa",
  review: "qa",
  reviewer: "qa",
  "code-reviewer": "qa",
  "pr-reviewer": "qa",
  growth: "growth",
  gm: "growth",
  seo: "growth",
  marketing: "growth",
  "seo-content-agent": "growth",
  copywriter: "copywriter",
  cw: "copywriter",
  copy: "copywriter",
  social: "copywriter",
  "content-repurposer": "copywriter",
  creative: "creative",
  cr: "creative",
  video: "creative",
  media: "creative",
  "creative-producer": "creative",
  sales: "sales",
  so: "sales",
  outbound: "sales",
  "outbound-prospecting": "sales",
  support: "support",
  cs: "support",
  customer: "support",
  "customer-support": "support",
  "support-reply-drafter": "support",
  finance: "finance",
  fin: "finance",
  billing: "finance",
  legal: "finance",
  "finance-ops": "finance",
  "lead-finance-ops": "finance",
  "lead.finance_ops": "finance",
  engineering: "engineering",
  eng: "engineering",
  dev: "engineering",
  code: "engineering",
  coding: "engineering",
  builder: "engineering",
  cto: "engineering",
};

const CUSTOM_AGENT_PALETTE = [
  "#0284C7",
  "#9333EA",
  "#DB2777",
  "#0D9488",
  "#4F46E5",
  "#CA8A04",
  "#16A34A",
  "#DC2626",
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(val?: string | null): boolean {
  return Boolean(val && UUID_RE.test(val.trim()));
}

export function deriveAgentInitials(name?: string | null, slug?: string | null): string {
  const raw = (name || slug || "Agent").trim();
  const words = raw
    .replace(/[^a-zA-Z0-9\s_-]/g, " ")
    .split(/[\s_-]+/)
    .filter((w) => w && !["and", "of", "the", "for", "to"].includes(w.toLowerCase()));
  if (words.length >= 2) {
    return words
      .slice(0, 3)
      .map((w) => w.charAt(0).toUpperCase())
      .join("");
  }
  return raw.replace(/[^a-zA-Z0-9]/g, "").slice(0, 3).toUpperCase() || "AG";
}

export function deriveCustomAgentColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return CUSTOM_AGENT_PALETTE[hash % CUSTOM_AGENT_PALETTE.length] || "#0284C7";
}

export function deriveCustomAgentRoleKey(
  name?: string | null,
  slug?: string | null,
  workflowId?: string | null
): string {
  const rawSlug = (slug || "")
    .toLowerCase()
    .trim()
    .replace(/-[a-z0-9]{6,12}$/, "");
  const base = (rawSlug || name || workflowId || "custom-agent")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || `agent-${(workflowId || "custom").slice(0, 8)}`;
}

/**
 * Matches an Agenta workflow artifact row to one of the 7 baseline templates (if it originated from one).
 */
export function matchBaselineAgentTemplate(row: {
  name?: string | null;
  slug?: string | null;
  meta?: { _ag?: { template_origin?: { key?: string } } } | null;
}): AgentTemplatePackage | undefined {
  const originKey = row.meta?._ag?.template_origin?.key?.toLowerCase().trim();
  const slugLower = (row.slug || "").toLowerCase().trim();
  const nameLower = (row.name || "").toLowerCase().trim();

  for (const tpl of BASELINE_COMPANY_AGENTS) {
    const tplKey = tpl.templateKey.trim().toLowerCase();
    const idLower = tpl.id.toLowerCase();
    const matchesTemplateKey = Boolean(
      tplKey &&
        ((originKey && originKey === tplKey) ||
          slugLower === tplKey ||
          slugLower.startsWith(`${tplKey}-`))
    );
    if (
      matchesTemplateKey ||
      slugLower === idLower ||
      slugLower.startsWith(`${idLower}-`) ||
      nameLower === tpl.name.toLowerCase()
    ) {
      return tpl;
    }
  }
  return undefined;
}

/**
 * Returns the active company roster.
 * - When `companyAgents` is provided (synced from live Agenta workflows), ONLY those live agents
 *   (plus the local `engineering` agent) are included—so deleted agents stay deleted and new custom
 *   agents are included automatically.
 * - When `companyAgents` is undefined (before initial provisioning), falls back to BASELINE_COMPANY_AGENTS.
 */
export function getCompanyRoster(
  companyAgents?: Array<Partial<ResolvedAgentMeta>>
): ResolvedAgentMeta[] {
  if (Array.isArray(companyAgents)) {
    const roster: ResolvedAgentMeta[] = [];
    for (const ag of companyAgents) {
      if (!ag || (!ag.id && !ag.workflowId)) continue;
      if (ag.id === "engineering" || ag.isEngineering) continue;
      const baseTpl = BASELINE_COMPANY_AGENTS.find(
        (b) =>
          b.id === ag.id ||
          Boolean(ag.templateKey && b.templateKey && b.templateKey === ag.templateKey)
      );
      const effectiveName = ag.name || baseTpl?.name || ag.id || "Agent";
      const wasRenamed = baseTpl && ag.name && ag.name.toLowerCase() !== baseTpl.name.toLowerCase();
      roster.push({
        id: ag.id || deriveCustomAgentRoleKey(ag.name, ag.id, ag.workflowId),
        name: effectiveName,
        role: ag.role || baseTpl?.role || "Specialist Agent",
        category: ag.category || baseTpl?.category || "Custom",
        department:
          ag.department ||
          baseTpl?.department ||
          inferDepartmentFromCategory(ag.category || baseTpl?.category),
        parentId: ag.parentId || baseTpl?.parentId || (ag.isCustom ?? !baseTpl ? "ops" : undefined),
        initials:
          wasRenamed
            ? deriveAgentInitials(effectiveName)
            : ag.initials || baseTpl?.initials || deriveAgentInitials(effectiveName, ag.id),
        color: ag.color || baseTpl?.color || deriveCustomAgentColor(ag.workflowId || ag.id || effectiveName),
        model: ag.model || baseTpl?.model || undefined,
        starterPrompts: ag.starterPrompts || baseTpl?.starterPrompts || [],
        workflowId: ag.workflowId,
        slug: ag.slug,
        templateKey: ag.templateKey || baseTpl?.templateKey,
        isCustom: ag.isCustom ?? !baseTpl,
        isEngineering: false,
      });
    }
    roster.push({ ...ENGINEERING_AGENT_META });
    return roster;
  }

  return [
    ...BASELINE_COMPANY_AGENTS.map((base) => ({
      id: base.id,
      name: base.name,
      role: base.role,
      category: base.category,
      department: base.department,
      parentId: base.parentId,
      initials: base.initials,
      color: base.color,
      model: base.model,
      starterPrompts: base.starterPrompts,
      templateKey: base.templateKey,
      isCustom: false,
      isEngineering: false,
    })),
    { ...ENGINEERING_AGENT_META },
  ];
}

/**
 * Resolves an agent from the live company roster by its Agenta `workflowId` UUID,
 * role slug, alias, initials, or display name.
 * Returns `undefined` if the agent was deleted or does not exist in the active roster.
 */
export function resolveAgentMetadata(
  input?: string | null,
  companyAgents?: Array<Partial<ResolvedAgentMeta>>
): ResolvedAgentMeta | undefined {
  if (!input || typeof input !== "string") return undefined;
  const raw = input.trim();
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  const roster = getCompanyRoster(companyAgents);

  // 1. Exact workflowId UUID match (or local engineering sentinel UUID)
  if (isValidUuid(lower)) {
    if (lower === LOCAL_ENGINEERING_UUID) {
      return roster.find((r) => r.isEngineering);
    }
    return roster.find((r) => r.workflowId?.toLowerCase() === lower);
  }

  // 2. Role alias match (only if that agent is currently present in the live roster!)
  const canonicalRole = ROLE_ALIASES[lower];
  if (canonicalRole) {
    const found = roster.find((r) => r.id.toLowerCase() === canonicalRole);
    if (found) return found;
  }

  // 3. Direct match on live roster id, initials, templateKey, or name
  return (
    roster.find((r) => r.id.toLowerCase() === lower) ||
    roster.find((r) => r.slug?.toLowerCase() === lower) ||
    roster.find((r) => r.initials.toLowerCase() === lower) ||
    roster.find((r) => Boolean(r.templateKey && r.templateKey.toLowerCase() === lower)) ||
    roster.find((r) => r.name.toLowerCase() === lower) ||
    roster.find(
      (r) =>
        lower.startsWith(`${r.id.toLowerCase()}-`) ||
        r.name.toLowerCase().includes(lower)
    )
  );
}

/**
 * Resolves an assignee identifier (workflow UUID, role slug, initials, or name)
 * to the agent's real Agenta `workflowId` UUID (or `LOCAL_ENGINEERING_UUID` for host engineering).
 * Returns `undefined` if the agent does not exist or has no live UUID.
 */
export function resolveAssigneeUuid(
  input?: string | null,
  companyAgents?: Array<Partial<ResolvedAgentMeta>>
): string | undefined {
  if (!input || typeof input !== "string") return undefined;
  const raw = input.trim();
  if (!raw) return undefined;

  const meta = resolveAgentMetadata(raw, companyAgents);
  if (meta?.workflowId && isValidUuid(meta.workflowId)) {
    return meta.workflowId;
  }

  // If caller passed a raw UUID that exists in the live roster (or is valid UUID when roster not loaded)
  if (isValidUuid(raw)) {
    if (!companyAgents || companyAgents.length === 0) {
      return raw.toLowerCase();
    }
  }
  return undefined;
}

/**
 * Builds a lookup map of `{ [aliasOrSlugOrInitialsOrName]: realWorkflowUuid }` strictly from
 * the currently active agents in the company.
 */
export function buildLiveAgentLookupMap(
  companyAgents?: Array<Partial<ResolvedAgentMeta>>
): Record<string, string> {
  const map: Record<string, string> = {};
  const roster = getCompanyRoster(companyAgents);
  for (const agent of roster) {
    if (!agent.workflowId || !isValidUuid(agent.workflowId)) continue;
    const uuid = agent.workflowId;
    map[uuid.toLowerCase()] = uuid;
    map[agent.id.toLowerCase()] = uuid;
    map[agent.initials.toLowerCase()] = uuid;
    map[agent.name.toLowerCase()] = uuid;
    if (agent.slug) {
      map[agent.slug.toLowerCase()] = uuid;
    }
    if (agent.templateKey && agent.templateKey.trim()) {
      map[agent.templateKey.toLowerCase()] = uuid;
    }
    for (const [alias, targetRole] of Object.entries(ROLE_ALIASES)) {
      if (targetRole === agent.id.toLowerCase()) {
        map[alias] = uuid;
      }
    }
  }
  return map;
}
