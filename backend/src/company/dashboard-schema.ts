import type { ResolvedAgentMeta } from "./templates";
import { getCompanyRoster, isValidUuid } from "./templates";

export const DASHBOARD_DEPARTMENTS = [
  "hq",
  "product",
  "growth",
  "sales",
  "support",
  "finance",
] as const;

export type DashboardDepartment = (typeof DASHBOARD_DEPARTMENTS)[number];

export type DashboardKpiStatus = "on_track" | "warning" | "at_risk" | "neutral";

export interface DashboardKpi {
  id: string;
  label: string;
  value: string;
  target?: string;
  trend?: string;
  status: DashboardKpiStatus;
}

export type ChecklistItemStatus =
  | "done"
  | "in_progress"
  | "review"
  | "blocked"
  | "pending";

export interface DashboardChecklistItem {
  id: string;
  title: string;
  status: ChecklistItemStatus;
  owner?: string;
  artifactPath?: string;
  note?: string;
}

export interface DashboardChecklistSection {
  id: string;
  type: "checklist";
  title: string;
  items: DashboardChecklistItem[];
}

export interface DashboardTableSection {
  id: string;
  type: "table";
  title: string;
  columns: string[];
  rows: string[][];
}

export interface DashboardMarkdownSection {
  id: string;
  type: "markdown";
  title: string;
  content: string;
  artifactPath?: string;
}

export interface DashboardArtifactItem {
  id: string;
  title: string;
  path: string;
  kind?: string;
  owner?: string;
  updatedAt?: string;
}

export interface DashboardArtifactListSection {
  id: string;
  type: "artifact_list";
  title: string;
  items: DashboardArtifactItem[];
}

export type DashboardSection =
  | DashboardChecklistSection
  | DashboardTableSection
  | DashboardMarkdownSection
  | DashboardArtifactListSection;

export interface DepartmentDashboard {
  department: DashboardDepartment;
  title: string;
  subtitle: string;
  updatedAt: string;
  summary: string;
  mountFilePath: string;
  ownerAgentId: string;
  kpis: DashboardKpi[];
  sections: DashboardSection[];
}

export interface DepartmentDashboardSummary {
  department: DashboardDepartment;
  title: string;
  subtitle: string;
  updatedAt: string;
  summary: string;
  mountFilePath: string;
  ownerAgentId: string;
  ownerWorkflowId?: string;
  kpiCount: number;
  sectionCount: number;
  source: "agenta_mount" | "seed";
}

interface DepartmentDescriptor {
  department: DashboardDepartment;
  title: string;
  subtitle: string;
  candidateAgentIds: string[];
  specialistLabels: string[];
}

export const DEPARTMENT_DESCRIPTORS: Record<DashboardDepartment, DepartmentDescriptor> = {
  hq: {
    department: "hq",
    title: "Executive HQ",
    subtitle: "Company OKRs, Cross-Department Velocity & Founder Brief",
    candidateAgentIds: ["ops", "cos", "chief-of-staff"],
    specialistLabels: ["Product", "Engineering", "Growth", "Sales", "Support", "Finance"],
  },
  product: {
    department: "product",
    title: "Product & Design",
    subtitle: "PRDs, Roadmap Priorities, UI/UX Specs & User Research",
    candidateAgentIds: [
      "lead-product",
      "lead.product",
      "product",
      "prod-spec-writer",
      "ops",
    ],
    specialistLabels: [
      "Spec Writer",
      "UI/UX Designer",
      "Market Researcher",
      "Product Analyst",
    ],
  },
  growth: {
    department: "growth",
    title: "Growth & Launch",
    subtitle: "Acquisition Loops, Launch Kits, SEO & Lifecycle Campaigns",
    candidateAgentIds: [
      "lead-growth",
      "lead.growth",
      "growth",
      "copywriter",
      "ops",
    ],
    specialistLabels: [
      "SEO Strategist",
      "Social Manager",
      "Lifecycle Email",
      "Paid CRO",
    ],
  },
  sales: {
    department: "sales",
    title: "Sales & Pipeline",
    subtitle: "ICP Prospecting, Outbound Sequences & Deal Proposals",
    candidateAgentIds: ["lead-sales", "lead.sales", "sales", "ops"],
    specialistLabels: ["Lead Prospector", "Outbound SDR", "Deal & Proposal"],
  },
  support: {
    department: "support",
    title: "Customer & Support",
    subtitle: "Support Triage, Bug Escalations, CSAT & Retention",
    candidateAgentIds: [
      "lead-customer",
      "lead.customer",
      "support",
      "customer",
      "ops",
    ],
    specialistLabels: ["Tier-1 Support", "Bug Triage", "Retention CSM"],
  },
  finance: {
    department: "finance",
    title: "Finance & Ops",
    subtitle: "Unit Economics, Spend Controls, RevOps & Compliance",
    candidateAgentIds: [
      "lead-finance-ops",
      "lead.finance_ops",
      "finance",
      "billing",
      "ops",
    ],
    specialistLabels: [
      "Billing & RevOps",
      "Bookkeeper",
      "Legal & Privacy",
      "Vendor Ops",
    ],
  },
};

const DEPARTMENT_ALIASES: Record<string, DashboardDepartment> = {
  hq: "hq",
  ops: "hq",
  cos: "hq",
  executive: "hq",
  "chief-of-staff": "hq",
  product: "product",
  prod: "product",
  "lead-product": "product",
  "lead.product": "product",
  design: "product",
  growth: "growth",
  marketing: "growth",
  "lead-growth": "growth",
  "lead.growth": "growth",
  copywriter: "growth",
  seo: "growth",
  sales: "sales",
  "lead-sales": "sales",
  "lead.sales": "sales",
  outbound: "sales",
  support: "support",
  customer: "support",
  "lead-customer": "support",
  "lead.customer": "support",
  cs: "support",
  finance: "finance",
  "finance-ops": "finance",
  "finance_ops": "finance",
  "lead-finance-ops": "finance",
  "lead.finance_ops": "finance",
  legal: "finance",
};

export function resolveDashboardDepartment(
  rawInput?: string | null
): DashboardDepartment | null {
  if (!rawInput || typeof rawInput !== "string") return null;
  const clean = rawInput.trim().toLowerCase();
  if (!clean) return null;
  return DEPARTMENT_ALIASES[clean] ?? null;
}

export function isValidDashboardDepartment(
  rawInput?: string | null
): rawInput is DashboardDepartment {
  return Boolean(
    rawInput &&
      (DASHBOARD_DEPARTMENTS as readonly string[]).includes(rawInput)
  );
}

/**
 * Canonical path inside the owning Agenta agent's durable mount (`agent-files/`).
 * Uses `dashboards/<dept>.json` so multiple departments never collide even when
 * sharing `ops` as a Stage-1 fallback mount before dedicated Lead workflows unlock.
 */
export function dashboardMountPathFor(dept: DashboardDepartment): string {
  return `dashboards/${dept}.json`;
}

/**
 * Maps an Agenta agent ID/slug to the primary department dashboard it owns (if any).
 */
export function primaryDashboardForAgentId(
  agentIdOrSlug?: string | null
): DashboardDepartment | null {
  if (!agentIdOrSlug) return null;
  const raw = agentIdOrSlug.trim().toLowerCase();
  const candidates = [raw, raw.replace(/-[a-z0-9]{6,12}$/, "")];
  for (const lower of candidates) {
    if (lower === "ops" || lower === "cos" || lower === "weekly-report") {
      return "hq";
    }
    if (lower === "lead-product" || lower === "lead.product" || lower === "product") {
      return "product";
    }
    if (
      lower === "lead-growth" ||
      lower === "lead.growth" ||
      lower === "growth" ||
      lower === "seo-content-agent" ||
      lower === "copywriter"
    ) {
      return "growth";
    }
    if (
      lower === "lead-sales" ||
      lower === "lead.sales" ||
      lower === "sales" ||
      lower === "outbound-prospecting"
    ) {
      return "sales";
    }
    if (
      lower === "lead-customer" ||
      lower === "lead.customer" ||
      lower === "support" ||
      lower === "support-reply-drafter"
    ) {
      return "support";
    }
    if (
      lower === "lead-finance-ops" ||
      lower === "lead.finance_ops" ||
      lower === "finance"
    ) {
      return "finance";
    }
  }
  return null;
}

/**
 * Resolves the live Agenta agent workflow that stores `dashboards/<dept>.json` in its mount.
 * Prefers the dedicated Department Lead workflow when present, then Stage-1 specialist workflow,
 * then Chief of Staff (`ops`) so every department has a real Agenta mount from Day 1.
 */
export function resolveDepartmentOwnerAgent(
  dept: DashboardDepartment,
  activeAgents?: Array<Partial<ResolvedAgentMeta>>
): ResolvedAgentMeta | undefined {
  const descriptor = DEPARTMENT_DESCRIPTORS[dept];
  const roster = getCompanyRoster(activeAgents).filter(
    (ag) => !ag.isEngineering && ag.id !== "engineering"
  );
  if (roster.length === 0) return undefined;

  // 1. Prefer candidates that actually have a provisioned Agenta workflow UUID
  for (const candidateId of descriptor.candidateAgentIds) {
    const target = candidateId.toLowerCase();
    const withWf = roster.find(
      (ag) =>
        isValidUuid(ag.workflowId) &&
        (ag.id.toLowerCase() === target ||
          ag.slug?.toLowerCase() === target ||
          ag.slug?.toLowerCase().startsWith(`${target}-`))
    );
    if (withWf) return withWf;
  }

  // 2. Any provisioned workflow fallback (prefer `ops`, else first valid workflow)
  const opsWithWf = roster.find(
    (ag) => ag.id.toLowerCase() === "ops" && isValidUuid(ag.workflowId)
  );
  if (opsWithWf) return opsWithWf;

  const firstWithWf = roster.find((ag) => isValidUuid(ag.workflowId));
  if (firstWithWf) return firstWithWf;

  // 3. Pre-provision metadata match
  for (const candidateId of descriptor.candidateAgentIds) {
    const target = candidateId.toLowerCase();
    const match = roster.find((ag) => ag.id.toLowerCase() === target);
    if (match) return match;
  }

  return roster[0];
}

function asCleanString(val: unknown, fallback = ""): string {
  if (typeof val === "string") return val.trim() || fallback;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  return fallback;
}

function normalizeKpiStatus(raw: unknown): DashboardKpiStatus {
  const s = asCleanString(raw).toLowerCase();
  if (s === "on_track" || s === "success" || s === "good" || s === "green") {
    return "on_track";
  }
  if (s === "warning" || s === "review" || s === "yellow" || s === "amber") {
    return "warning";
  }
  if (s === "at_risk" || s === "error" || s === "blocked" || s === "red") {
    return "at_risk";
  }
  return "neutral";
}

function normalizeChecklistStatus(raw: unknown): ChecklistItemStatus {
  const s = asCleanString(raw).toLowerCase();
  if (s === "done" || s === "completed" || s === "complete") return "done";
  if (s === "in_progress" || s === "active" || s === "running") return "in_progress";
  if (s === "review" || s === "in_review" || s === "awaiting_approval") return "review";
  if (s === "blocked" || s === "failed") return "blocked";
  return "pending";
}

function normalizeSection(raw: unknown, index: number): DashboardSection | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const rawType = asCleanString(obj.type).toLowerCase();
  const id = asCleanString(obj.id, `sec-${index + 1}`);
  const title = asCleanString(obj.title, "Section");

  if (
    rawType === "checklist" ||
    rawType === "checklist_or_kanban" ||
    rawType === "tasks" ||
    Array.isArray(obj.items) && !rawType.includes("artifact")
  ) {
    const rawItems = Array.isArray(obj.items) ? obj.items : [];
    const items: DashboardChecklistItem[] = rawItems
      .map((item, idx): DashboardChecklistItem | null => {
        if (typeof item === "string") {
          const text = item.trim();
          return text ? { id: `${id}-item-${idx + 1}`, title: text, status: "pending" } : null;
        }
        if (!item || typeof item !== "object" || Array.isArray(item)) return null;
        const it = item as Record<string, unknown>;
        const itemTitle = asCleanString(it.title || it.label || it.name);
        if (!itemTitle) return null;
        const owner = asCleanString(it.owner || it.assignee);
        const artifactPath = asCleanString(it.artifactPath || it.artifact_path || it.path);
        const note = asCleanString(it.note || it.description);
        return {
          id: asCleanString(it.id, `${id}-item-${idx + 1}`),
          title: itemTitle,
          status: normalizeChecklistStatus(it.status),
          ...(owner ? { owner } : {}),
          ...(artifactPath ? { artifactPath } : {}),
          ...(note ? { note } : {}),
        };
      })
      .filter((x): x is DashboardChecklistItem => x !== null);

    return {
      id,
      type: "checklist",
      title,
      items,
    };
  }

  if (rawType === "table" || (Array.isArray(obj.columns) && Array.isArray(obj.rows))) {
    const columns = Array.isArray(obj.columns)
      ? obj.columns.map((c) => asCleanString(c)).filter(Boolean)
      : [];
    const rows = Array.isArray(obj.rows)
      ? obj.rows
          .map((row) => {
            if (Array.isArray(row)) {
              return row.map((cell) => asCleanString(cell));
            }
            if (row && typeof row === "object") {
              const rec = row as Record<string, unknown>;
              return columns.map((col) =>
                asCleanString(rec[col] ?? rec[col.toLowerCase()])
              );
            }
            return null;
          })
          .filter((r): r is string[] => r !== null)
      : [];

    return {
      id,
      type: "table",
      title,
      columns,
      rows,
    };
  }

  if (rawType === "artifact_list" || rawType === "artifacts") {
    const rawItems = Array.isArray(obj.items)
      ? obj.items
      : Array.isArray(obj.artifacts)
      ? obj.artifacts
      : [];
    const items: DashboardArtifactItem[] = rawItems
      .map((item, idx): DashboardArtifactItem | null => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return null;
        const it = item as Record<string, unknown>;
        const itemPath = asCleanString(it.path || it.artifactPath || it.artifact_path);
        const itemTitle = asCleanString(it.title || it.name, itemPath);
        if (!itemTitle && !itemPath) return null;
        const kind = asCleanString(it.kind || it.type);
        const owner = asCleanString(it.owner || it.agent);
        const updatedAt = asCleanString(it.updatedAt || it.updated_at);
        return {
          id: asCleanString(it.id, `${id}-art-${idx + 1}`),
          title: itemTitle,
          path: itemPath,
          ...(kind ? { kind } : {}),
          ...(owner ? { owner } : {}),
          ...(updatedAt ? { updatedAt } : {}),
        };
      })
      .filter((x): x is DashboardArtifactItem => x !== null);

    return {
      id,
      type: "artifact_list",
      title,
      items,
    };
  }

  if (
    rawType === "markdown" ||
    rawType === "markdown_preview" ||
    typeof obj.content === "string" ||
    typeof obj.markdown === "string" ||
    typeof obj.artifactPath === "string"
  ) {
    const artifactPath = asCleanString(obj.artifactPath || obj.artifact_path || obj.path);
    return {
      id,
      type: "markdown",
      title,
      content: asCleanString(obj.content || obj.markdown || obj.body),
      ...(artifactPath ? { artifactPath } : {}),
    };
  }

  return null;
}

/**
 * Normalizes raw JSON text or object from an Agenta agent mount into a guaranteed-valid
 * `DepartmentDashboard` object so malformed LLM edits never crash the frontend.
 */
export function normalizeDashboard(
  dept: DashboardDepartment,
  rawInput: unknown,
  options?: {
    companyName?: string;
    projectDescription?: string;
    ownerAgentId?: string;
  }
): DepartmentDashboard {
  const seed = buildSeedDashboard(
    dept,
    options?.companyName || "Workspace",
    options?.projectDescription,
    options?.ownerAgentId
  );

  let parsed: unknown = rawInput;
  if (typeof rawInput === "string") {
    const trimmed = rawInput.trim();
    if (!trimmed) return seed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return seed;
    }
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return seed;
  }

  const obj = parsed as Record<string, unknown>;
  const descriptor = DEPARTMENT_DESCRIPTORS[dept];

  const rawKpis = Array.isArray(obj.kpis) ? obj.kpis : null;
  const kpis: DashboardKpi[] = rawKpis
    ? rawKpis
        .map((k, idx): DashboardKpi | null => {
          if (!k || typeof k !== "object" || Array.isArray(k)) return null;
          const rec = k as Record<string, unknown>;
          const label = asCleanString(rec.label || rec.title || rec.name);
          if (!label) return null;
          const target = asCleanString(rec.target);
          const trend = asCleanString(rec.trend || rec.delta);
          return {
            id: asCleanString(rec.id, `kpi-${idx + 1}`),
            label,
            value: asCleanString(rec.value, "—"),
            ...(target ? { target } : {}),
            ...(trend ? { trend } : {}),
            status: normalizeKpiStatus(rec.status),
          };
        })
        .filter((x): x is DashboardKpi => x !== null)
    : seed.kpis;

  const rawSections = Array.isArray(obj.sections) ? obj.sections : null;
  const sections: DashboardSection[] = rawSections
    ? rawSections
        .map((sec, idx) => normalizeSection(sec, idx))
        .filter((x): x is DashboardSection => x !== null)
    : seed.sections;

  return {
    department: dept,
    title: asCleanString(obj.title, descriptor.title),
    subtitle: asCleanString(obj.subtitle, descriptor.subtitle),
    updatedAt: asCleanString(obj.updatedAt || obj.updated_at, seed.updatedAt),
    summary: asCleanString(obj.summary, seed.summary),
    mountFilePath: dashboardMountPathFor(dept),
    ownerAgentId: asCleanString(obj.ownerAgentId, options?.ownerAgentId || seed.ownerAgentId),
    kpis,
    sections,
  };
}

export function buildSeedDashboard(
  dept: DashboardDepartment,
  companyName: string,
  projectDescription?: string,
  ownerAgentId?: string
): DepartmentDashboard {
  const cleanCompany = (companyName || "Workspace").trim();
  const cleanDesc = (projectDescription || `Software application for ${cleanCompany}`).trim();
  const nowIso = new Date().toISOString();
  const descriptor = DEPARTMENT_DESCRIPTORS[dept];
  const resolvedOwner = ownerAgentId || descriptor.candidateAgentIds[0] || "ops";

  switch (dept) {
    case "hq":
      return {
        department: "hq",
        title: `${cleanCompany} · Executive HQ`,
        subtitle: descriptor.subtitle,
        updatedAt: nowIso,
        summary: `Executive command center for ${cleanCompany}. Chat with Chief of Staff on the left to coordinate departments in parallel.`,
        mountFilePath: dashboardMountPathFor("hq"),
        ownerAgentId: resolvedOwner,
        kpis: [
          {
            id: "active-depts",
            label: "Departments Ready",
            value: "6 / 6",
            status: "on_track",
          },
          {
            id: "open-priorities",
            label: "Current Focus",
            value: "MVP & Launch",
            status: "neutral",
          },
          {
            id: "governance",
            label: "Approval Gate",
            value: "Protected",
            status: "on_track",
          },
        ],
        sections: [
          {
            id: "hq-priorities",
            type: "checklist",
            title: "Company Milestones",
            items: [
              {
                id: "m-1",
                title: "Verify core product flow in Engineering preview",
                status: "in_progress",
                owner: "Engineering",
              },
              {
                id: "m-2",
                title: "Define next feature PRD and acceptance criteria",
                status: "pending",
                owner: "Product",
              },
              {
                id: "m-3",
                title: "Prepare launch positioning and distribution channels",
                status: "pending",
                owner: "Growth",
              },
            ],
          },
          {
            id: "hq-brief",
            type: "markdown",
            title: "Executive Briefing",
            content: `**${cleanCompany}** — ${cleanDesc}\n\nSend a goal in the chat panel to have **Chief of Staff** coordinate Engineering, Product, Growth, Sales, Support, and Finance together.`,
          },
        ],
      };

    case "product":
      return {
        department: "product",
        title: "Product & Design",
        subtitle: descriptor.subtitle,
        updatedAt: nowIso,
        summary: `Product specs, user research, and UI/UX review board for ${cleanCompany}.`,
        mountFilePath: dashboardMountPathFor("product"),
        ownerAgentId: resolvedOwner,
        kpis: [
          { id: "specs", label: "Active PRDs", value: "0", status: "neutral" },
          { id: "ux-audits", label: "UX Reviews", value: "Ready", status: "on_track" },
          { id: "research", label: "Market Insights", value: "0", status: "neutral" },
        ],
        sections: [
          {
            id: "prod-roadmap",
            type: "checklist",
            title: "Product & UX Queue",
            items: [
              {
                id: "p-1",
                title: "Write PRD with acceptance criteria for next milestone",
                status: "pending",
                owner: "Spec Writer",
                artifactPath: "artifacts/product/next-milestone-prd.md",
              },
              {
                id: "p-2",
                title: "Audit UI hierarchy, spacing, and mobile responsiveness",
                status: "pending",
                owner: "UI/UX Designer",
              },
              {
                id: "p-3",
                title: "Compile competitor positioning teardown",
                status: "pending",
                owner: "Market Researcher",
              },
            ],
          },
          {
            id: "prod-spec-preview",
            type: "markdown",
            title: "Latest Product Spec",
            content: `Mention \`@Product\` in chat to draft a PRD, user flow, or UI critique for **${cleanCompany}**.`,
          },
        ],
      };

    case "growth":
      return {
        department: "growth",
        title: "Growth & Launch",
        subtitle: descriptor.subtitle,
        updatedAt: nowIso,
        summary: `Launch campaigns, SEO strategy, social posts, and lifecycle emails for ${cleanCompany}.`,
        mountFilePath: dashboardMountPathFor("growth"),
        ownerAgentId: resolvedOwner,
        kpis: [
          { id: "launch-kit", label: "Launch Assets", value: "0 / 3", status: "neutral" },
          { id: "seo-pages", label: "SEO Briefs", value: "0", status: "neutral" },
          { id: "channels", label: "Primary Channel", value: "Organic", status: "on_track" },
        ],
        sections: [
          {
            id: "growth-campaigns",
            type: "checklist",
            title: "Launch & Content Pipeline",
            items: [
              {
                id: "g-1",
                title: "Draft ProductHunt & social launch announcement",
                status: "pending",
                owner: "Social Manager",
                artifactPath: "artifacts/growth/launch-post.md",
              },
              {
                id: "g-2",
                title: "Build high-intent SEO keyword & landing page plan",
                status: "pending",
                owner: "SEO Strategist",
                artifactPath: "artifacts/growth/seo-plan.md",
              },
              {
                id: "g-3",
                title: "Write 3-step user onboarding email sequence",
                status: "pending",
                owner: "Lifecycle Email",
              },
            ],
          },
          {
            id: "growth-channels",
            type: "table",
            title: "Channel Playbook",
            columns: ["Channel", "Deliverable", "Status"],
            rows: [
              ["Social / Launch", "Announcement thread & visuals", "Ready to draft"],
              ["Organic SEO", "Comparison & use-case pages", "Ready to research"],
              ["Lifecycle Email", "Welcome & activation sequence", "Ready to draft"],
            ],
          },
        ],
      };

    case "sales":
      return {
        department: "sales",
        title: "Sales & Pipeline",
        subtitle: descriptor.subtitle,
        updatedAt: nowIso,
        summary: `Ideal customer profile, prospect lists, and outbound sequences for ${cleanCompany}.`,
        mountFilePath: dashboardMountPathFor("sales"),
        ownerAgentId: resolvedOwner,
        kpis: [
          { id: "prospects", label: "Target Accounts", value: "0", status: "neutral" },
          { id: "sequences", label: "Outbound Drafts", value: "0", status: "neutral" },
          { id: "proposals", label: "Deal Templates", value: "Ready", status: "on_track" },
        ],
        sections: [
          {
            id: "sales-pipeline",
            type: "table",
            title: "Target Account Pipeline",
            columns: ["Segment / Account", "Buyer Persona", "Stage"],
            rows: [
              ["Early Adopter Teams", "Founder / Dept Head", "Define ICP with @Sales"],
            ],
          },
          {
            id: "sales-actions",
            type: "checklist",
            title: "Sales Playbook Tasks",
            items: [
              {
                id: "s-1",
                title: "Define ICP criteria and enrich first 20 target accounts",
                status: "pending",
                owner: "Lead Prospector",
              },
              {
                id: "s-2",
                title: "Draft value-first outbound email sequence",
                status: "pending",
                owner: "Outbound SDR",
                artifactPath: "artifacts/sales/outbound-sequence.md",
              },
            ],
          },
        ],
      };

    case "support":
      return {
        department: "support",
        title: "Customer & Support",
        subtitle: descriptor.subtitle,
        updatedAt: nowIso,
        summary: `Customer FAQ coverage, bug triage escalations, and onboarding health for ${cleanCompany}.`,
        mountFilePath: dashboardMountPathFor("support"),
        ownerAgentId: resolvedOwner,
        kpis: [
          { id: "open-tickets", label: "Open Escalations", value: "0", status: "on_track" },
          { id: "faq-docs", label: "Help Articles", value: "0", status: "neutral" },
          { id: "bug-packs", label: "Bug Repros", value: "0", status: "on_track" },
        ],
        sections: [
          {
            id: "support-queue",
            type: "checklist",
            title: "Support & Triage Readiness",
            items: [
              {
                id: "c-1",
                title: "Generate starter FAQ & troubleshooting guide from codebase",
                status: "pending",
                owner: "Tier-1 Support",
                artifactPath: "artifacts/support/faq.md",
              },
              {
                id: "c-2",
                title: "Audit user-facing error states and edge cases",
                status: "pending",
                owner: "Bug Triage",
              },
            ],
          },
        ],
      };

    case "finance":
      return {
        department: "finance",
        title: "Finance & Ops",
        subtitle: descriptor.subtitle,
        updatedAt: nowIso,
        summary: `Unit economics, AI/cloud spend guardrails, billing health, and launch compliance for ${cleanCompany}.`,
        mountFilePath: dashboardMountPathFor("finance"),
        ownerAgentId: resolvedOwner,
        kpis: [
          { id: "spend-cap", label: "Spend Guardrails", value: "Active", status: "on_track" },
          { id: "pricing-model", label: "Pricing Tiers", value: "Draft", status: "neutral" },
          { id: "compliance", label: "Terms & Privacy", value: "Pending", status: "warning" },
        ],
        sections: [
          {
            id: "finance-checklist",
            type: "checklist",
            title: "RevOps & Launch Compliance",
            items: [
              {
                id: "f-1",
                title: "Model unit economics and recommended pricing tiers",
                status: "pending",
                owner: "Bookkeeper",
                artifactPath: "artifacts/finance/pricing-model.md",
              },
              {
                id: "f-2",
                title: "Draft Privacy Policy and Terms of Service checklist",
                status: "pending",
                owner: "Legal & Privacy",
                artifactPath: "artifacts/finance/compliance-checklist.md",
              },
            ],
          },
        ],
      };
  }
}

export function buildSeedDashboards(
  companyName: string,
  projectDescription?: string
): Record<DashboardDepartment, DepartmentDashboard> {
  return {
    hq: buildSeedDashboard("hq", companyName, projectDescription),
    product: buildSeedDashboard("product", companyName, projectDescription),
    growth: buildSeedDashboard("growth", companyName, projectDescription),
    sales: buildSeedDashboard("sales", companyName, projectDescription),
    support: buildSeedDashboard("support", companyName, projectDescription),
    finance: buildSeedDashboard("finance", companyName, projectDescription),
  };
}
