import type { ResolvedAgentMeta } from "./templates";
import { BASELINE_COMPANY_AGENTS, getCompanyRoster, isValidUuid } from "./templates";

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
    subtitle: "What your team is working on and what needs your approval.",
    candidateAgentIds: ["ops", "cos", "chief-of-staff"],
    specialistLabels: ["Product", "Engineering", "Growth", "Sales", "Support", "Finance"],
  },
  product: {
    department: "product",
    title: "Product & Design",
    subtitle: "Customer research, product plans, and signup improvements.",
    candidateAgentIds: [
      "product",
      "lead-product",
      "lead.product",
      "prod-spec-writer",
      "ops",
    ],
    specialistLabels: ["Market Research", "PRD & Specs", "ICP & Brand"],
  },
  growth: {
    department: "growth",
    title: "Growth & Launch",
    subtitle: "Getting users, launch posts, demo videos, and search traffic.",
    candidateAgentIds: [
      "growth",
      "lead-growth",
      "lead.growth",
      "copywriter",
      "creative",
      "ops",
    ],
    specialistLabels: [
      "SEO & Social Intel",
      "Social & Email Copy",
      "Demo Video & Ad Studio",
      "Release Notes",
    ],
  },
  sales: {
    department: "sales",
    title: "Sales & Pipeline",
    subtitle: "Potential customers to reach out to and draft messages.",
    candidateAgentIds: ["sales", "lead-sales", "lead.sales", "ops"],
    specialistLabels: ["Lead Prospector", "Outbound SDR", "Deal & Proposal"],
  },
  support: {
    department: "support",
    title: "Customer & Support",
    subtitle: "User questions, bug reports, and help docs.",
    candidateAgentIds: [
      "support",
      "lead-customer",
      "lead.customer",
      "customer",
      "ops",
    ],
    specialistLabels: ["Tier-1 Support", "Bug Triage", "Retention CSM"],
  },
  finance: {
    department: "finance",
    title: "Finance & Ops",
    subtitle: "Pricing, running costs, and basic legal pages.",
    candidateAgentIds: [
      "finance",
      "lead-finance-ops",
      "lead.finance_ops",
      "billing",
      "ops",
    ],
    specialistLabels: ["Billing & MRR", "Unit Economics", "Legal & Privacy"],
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
  prd: "product",
  "lead-product": "product",
  "lead.product": "product",
  design: "product",
  growth: "growth",
  marketing: "growth",
  "lead-growth": "growth",
  "lead.growth": "growth",
  copywriter: "growth",
  seo: "growth",
  creative: "growth",
  cr: "growth",
  video: "growth",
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
  fin: "finance",
  billing: "finance",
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
 * Canonical workspace-relative path for a department dashboard (`company/dashboards/<dept>.json`).
 */
export function dashboardMountPathFor(dept: DashboardDepartment): string {
  return `company/dashboards/${dept}.json`;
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
    const matchedTpl = BASELINE_COMPANY_AGENTS.find(
      (tpl) =>
        tpl.id.toLowerCase() === lower ||
        Boolean(tpl.templateKey && tpl.templateKey.toLowerCase() === lower)
    );
    if (matchedTpl && matchedTpl.department !== "engineering") {
      return matchedTpl.department;
    }
    if (lower === "ops" || lower === "cos" || lower === "weekly-report") {
      return "hq";
    }
    if (
      lower === "product" ||
      lower === "prd" ||
      lower === "lead-product" ||
      lower === "lead.product"
    ) {
      return "product";
    }
    if (
      lower === "lead-growth" ||
      lower === "lead.growth" ||
      lower === "growth" ||
      lower === "seo-content-agent" ||
      lower === "copywriter" ||
      lower === "creative"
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
      lower === "finance" ||
      lower === "fin" ||
      lower === "lead-finance-ops" ||
      lower === "lead.finance_ops"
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

  // 0. Dynamic department match from live roster / BASELINE_COMPANY_AGENTS
  const directDeptOwner = roster.find(
    (ag) =>
      isValidUuid(ag.workflowId) &&
      ag.department?.toLowerCase() === dept &&
      (!ag.parentId || ag.parentId === "ops" || ag.parentId === "founder")
  );
  if (directDeptOwner) return directDeptOwner;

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
  _projectDescription?: string,
  ownerAgentId?: string
): DepartmentDashboard {
  const cleanCompany = (companyName || "Workspace").trim();
  const nowIso = new Date().toISOString();
  const descriptor = DEPARTMENT_DESCRIPTORS[dept];
  const resolvedOwner = ownerAgentId || descriptor.candidateAgentIds[0] || "ops";

  const titleByDept: Record<DashboardDepartment, string> = {
    hq: `${cleanCompany} · Executive HQ`,
    product: "Product & Design",
    growth: "Growth & Launch",
    sales: "Sales & Pipeline",
    support: "Customer & Support",
    finance: "Finance & Ops",
  };

  return {
    department: dept,
    title: titleByDept[dept],
    subtitle: descriptor.subtitle,
    updatedAt: nowIso,
    summary: descriptor.subtitle,
    mountFilePath: dashboardMountPathFor(dept),
    ownerAgentId: resolvedOwner,
    kpis: [],
    sections: [],
  };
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
