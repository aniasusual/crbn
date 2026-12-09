import * as crypto from "node:crypto";
import * as dns from "node:dns/promises";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  computeLeadSuppressionHash,
  dbAddLeadSuppressions,
  dbGetAllSpendRows,
  dbGetKv,
  dbGetSuppressedKeyHashes,
  dbListAllAdCampaigns,
  dbListCustomKv,
  dbMutateLeadsTransaction,
  dbQueryCompanyEvents,
  dbReadAllLeads,
  dbSetKv,
  getCompanyStateDb,
} from "./company-state-db";
import {
  extractFounderNames,
  extractSocials,
  pageFacts,
  pricingSignals,
  visibleText,
} from "./rem/html";
import { assertSafePublicUrl } from "./rem/http";
import { detectTags, mergeTags } from "./rem/tracking";
import { readLocalVaultFile } from "./company-vault";
import { runCompanyResearch, searchHackerNews } from "./research-service";
export const COMPANY_STATE_FILENAME = ".80degrees_company_state.json";

export type LeadStage =
  | "new"
  | "qualified"
  | "contacted"
  | "replied"
  | "proposal"
  | "won"
  | "lost"
  | "disqualified"
  | "bounced"
  | "unsubscribed"
  | "do_not_contact";

export type LeadEmailType = "personal" | "role" | "generic";

export interface LeadIcpScoreBreakdown {
  category_match: number; // 0-40
  workflow_or_tech_signal: number; // 0-25
  decision_maker_reachability: number; // 0-25
  timing_or_growth_signal: number; // 0-10
  disqualified: boolean;
  disqualify_reason?: string;
}

export interface CompanyLeadRecord {
  id: string;
  company: string;
  domain: string | null;
  contact_name: string | null;
  contact_email: string | null;
  email_type?: LeadEmailType | null;
  email_mx_valid?: boolean | null;
  role: string | null;
  source: string;
  signal: string | null;
  signal_url: string | null;
  icp_score: number;
  score_breakdown?: LeadIcpScoreBreakdown;
  stage: LeadStage;
  social_links: {
    linkedin?: string;
    twitter?: string;
    github?: string;
  };
  tech_stack?: string[];
  ad_pixels?: string[];
  crawled_pages?: string[];
  notes: string | null;
  crm_external_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface LeadUpsertInput {
  company?: string;
  domain?: string | null;
  contact_name?: string | null;
  contact_email?: string | null;
  email_type?: LeadEmailType | null;
  email_mx_valid?: boolean | null;
  role?: string | null;
  source?: string;
  signal?: string | null;
  signal_url?: string | null;
  icp_score?: number;
  override_score?: boolean;
  score_breakdown?: LeadIcpScoreBreakdown;
  stage?: LeadStage;
  social_links?: {
    linkedin?: string;
    twitter?: string;
    github?: string;
  };
  tech_stack?: string[];
  ad_pixels?: string[];
  crawled_pages?: string[];
  notes?: string | null;
  crm_external_id?: string | null;
}

export interface CompanyReleaseHistoryEntry {
  version: string;
  commit: string;
  commit_range?: string;
  summary?: string;
  released_at: string;
}

export interface CompanyReleaseState {
  last_released_commit: string | null;
  last_version: string | null;
  last_released_at: string | null;
  history: CompanyReleaseHistoryEntry[];
}

export interface CompanyStateSidecar {
  schema_version: number;
  updated_at: string;
  tasksMeta?: Record<string, unknown>;
  releaseState?: CompanyReleaseState;
  leads: CompanyLeadRecord[];
  [key: string]: unknown;
}

const VALID_LEAD_STAGES: Record<string, LeadStage> = {
  new: "new",
  qualified: "qualified",
  contacted: "contacted",
  replied: "replied",
  proposal: "proposal",
  won: "won",
  lost: "lost",
  disqualified: "disqualified",
  bounced: "bounced",
  unsubscribed: "unsubscribed",
  do_not_contact: "do_not_contact",
};

const SUPPRESSING_STAGES: ReadonlySet<LeadStage> = new Set([
  "bounced",
  "unsubscribed",
  "do_not_contact",
]);

const SKIP_DISCOVERY_DOMAINS: Record<string, true> = {
  "reddit.com": true,
  "news.ycombinator.com": true,
  "youtube.com": true,
  "facebook.com": true,
  "instagram.com": true,
  "tiktok.com": true,
  "twitter.com": true,
  "x.com": true,
  "linkedin.com": true,
  "wikipedia.org": true,
  "medium.com": true,
  "substack.com": true,
  "github.com": true,
  "producthunt.com": true,
  "duckduckgo.com": true,
  "google.com": true,
  "bing.com": true,
  "yelp.com": true,
  "g2.com": true,
  "capterra.com": true,
  "softwareadvice.com": true,
  "getapp.com": true,
  "trustpilot.com": true,
  "trustradius.com": true,
  "clutch.co": true,
  "goodfirms.co": true,
  "crunchbase.com": true,
  "pitchbook.com": true,
  "zoominfo.com": true,
  "apollo.io": true,
  "healthgrades.com": true,
  "zocdoc.com": true,
  "vitals.com": true,
  "webmd.com": true,
  "tripadvisor.com": true,
  "angi.com": true,
  "thumbtack.com": true,
  "forbes.com": true,
  "techcrunch.com": true,
  "businessinsider.com": true,
  "nytimes.com": true,
  "wsj.com": true,
  "wordpress.com": true,
  "blogspot.com": true,
  "quora.com": true,
};

export function isListicleOrEditorialHit(rawUrl: string, title?: string): boolean {
  try {
    const parsed = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (SKIP_DISCOVERY_DOMAINS[host] || host.endsWith(".gov") || host.endsWith(".edu")) {
      return true;
    }
    const p = parsed.pathname.toLowerCase();
    if (
      /\/(?:blog|articles?|news|press|podcast|wiki|glossary|directory|tag|category|forum|threads?)\//i.test(
        p
      ) ||
      /\/(?:best|top)-\d*-?[a-z0-9-]+/i.test(p)
    ) {
      return true;
    }
  } catch {
    return true;
  }

  if (title) {
    const t = title.trim();
    if (
      /^(?:\d+\s+)?(?:best|top\s+\d+)\s+/i.test(t) ||
      /\b(?:best|top\s+\d+)\s+[^|—–-]{3,50}\s+(?:in|for)\s+20\d{2}\b/i.test(t) ||
      /\bvs\.?\b.*\b(?:comparison|review)\b/i.test(t)
    ) {
      return true;
    }
  }
  return false;
}

export function normalizeLeadDomain(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProto);
    const host = parsed.hostname.replace(/^www\./, "").trim();
    if (!host || !host.includes(".")) return null;
    return host;
  } catch {
    return null;
  }
}

const JUNK_EMAIL_DOMAINS = new Set([
  "sentry.io",
  "sentry-next.wixpress.com",
  "wixpress.com",
  "example.com",
  "domain.com",
  "email.com",
  "yoursite.com",
  "yourdomain.com",
]);

export function normalizeLeadEmail(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const clean = raw
    .trim()
    .replace(/^mailto:/i, "")
    .split("?")[0]!
    .trim()
    .toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(clean)) return null;
  if (/\.(?:png|jpg|jpeg|gif|svg|webp|avif|css|js|woff2?)$/i.test(clean)) return null;
  const emailDomain = clean.split("@")[1]!;
  if (JUNK_EMAIL_DOMAINS.has(emailDomain)) return null;
  return clean;
}

export function classifyEmailType(email: string): LeadEmailType {
  const local = email.split("@")[0]!.toLowerCase();
  if (
    /^(?:info|hello|hi|contact|support|help|admin|noreply|no-reply|enquiries|inquiries|mail)$/.test(
      local
    )
  ) {
    return "generic";
  }
  if (
    /^(?:founders?|sales|team|office|frontdesk|reception|appointments?|booking|billing|partnerships?|marketing|press|careers|hr)$/.test(
      local
    )
  ) {
    return "role";
  }
  return "personal";
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "0.0.0.0" ||
    lower === "::1" ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true;
  }
  if (
    /^10\./.test(lower) ||
    /^192\.168\./.test(lower) ||
    /^169\.254\./.test(lower) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(lower)
  ) {
    return true;
  }
  return false;
}

export async function readCompanyStateSidecar(projectPath: string): Promise<CompanyStateSidecar> {
  getCompanyStateDb(projectPath);
  const kvMap = dbListCustomKv(projectPath);
  const leads = dbReadAllLeads<CompanyLeadRecord>(projectPath);
  const events = dbQueryCompanyEvents(projectPath, { limit: 200 });
  const spendLedger = dbGetAllSpendRows(projectPath);
  const adCampaigns = dbListAllAdCampaigns(projectPath);
  return {
    ...kvMap,
    schema_version: 1,
    updated_at: new Date().toISOString(),
    leads,
    ...(events.events.length > 0 ? { companyEvents: [...events.events].reverse() } : {}),
    ...(events.deadLetters.length > 0 ? { deadLetterEvents: [...events.deadLetters].reverse() } : {}),
    ...(spendLedger.length > 0 ? { spendLedger } : {}),
    ...(adCampaigns.length > 0 ? { adCampaigns } : {}),
  };
}

export async function writeCompanyStateSidecar(
  projectPath: string,
  state: CompanyStateSidecar
): Promise<void> {
  getCompanyStateDb(projectPath);
  const reserved = new Set([
    "schema_version",
    "updated_at",
    "leads",
    "spendLedger",
    "companyEvents",
    "deadLetterEvents",
    "adCampaigns",
  ]);
  if (Array.isArray(state.leads)) {
    dbMutateLeadsTransaction<CompanyLeadRecord, void>(projectPath, () => ({
      nextLeads: state.leads,
      result: undefined,
    }));
  }
  for (const [k, v] of Object.entries(state)) {
    if (reserved.has(k) || v === undefined) continue;
    dbSetKv(projectPath, k, v);
  }
}

export async function readCompanyReleaseState(
  projectPath: string
): Promise<CompanyReleaseState> {
  const raw = dbGetKv<Record<string, unknown>>(projectPath, "releaseState");
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return {
      last_released_commit:
        typeof raw.last_released_commit === "string" && raw.last_released_commit.trim()
          ? raw.last_released_commit.trim()
          : null,
      last_version:
        typeof raw.last_version === "string" && raw.last_version.trim()
          ? raw.last_version.trim()
          : null,
      last_released_at:
        typeof raw.last_released_at === "string" && raw.last_released_at.trim()
          ? raw.last_released_at.trim()
          : null,
      history: Array.isArray(raw.history) ? raw.history.slice(-50) : [],
    };
  }
  return {
    last_released_commit: null,
    last_version: null,
    last_released_at: null,
    history: [],
  };
}

export async function recordCompanyReleaseWatermark(
  projectPath: string,
  input: {
    version?: string | null;
    commit?: string | null;
    commit_range?: string | null;
    summary?: string | null;
  }
): Promise<CompanyReleaseState> {
  const prev = await readCompanyReleaseState(projectPath);
  const now = new Date().toISOString();
  const cleanCommit =
    typeof input.commit === "string" && /^[0-9a-f]{6,40}$/i.test(input.commit.trim())
      ? input.commit.trim()
      : prev.last_released_commit;
  const cleanVersion =
    typeof input.version === "string" && input.version.trim()
      ? input.version.trim()
      : prev.last_version || "v0.1.0";
  const nextHistory = [...prev.history];
  if (cleanCommit) {
    nextHistory.push({
      version: cleanVersion,
      commit: cleanCommit,
      ...(input.commit_range?.trim() ? { commit_range: input.commit_range.trim() } : {}),
      ...(input.summary?.trim() ? { summary: input.summary.trim() } : {}),
      released_at: now,
    });
  }
  const updated: CompanyReleaseState = {
    last_released_commit: cleanCommit,
    last_version: cleanVersion,
    last_released_at: now,
    history: nextHistory.slice(-50),
  };
  dbSetKv(projectPath, "releaseState", updated);
  return updated;
}

export async function suppressLead(
  projectPath: string,
  input: {
    email?: string | null;
    domain?: string | null;
    reason?: string;
    source?: string;
  }
): Promise<{ suppressed: boolean; added: number; hashes: string[] }> {
  const keys: string[] = [];
  const normEmail = normalizeLeadEmail(input.email);
  const normDomain = normalizeLeadDomain(input.domain);
  if (normEmail) keys.push(normEmail);
  if (normDomain) keys.push(normDomain);
  if (keys.length === 0) {
    return { suppressed: false, added: 0, hashes: [] };
  }
  const reason = (input.reason || "do_not_contact").trim();
  const res = dbAddLeadSuppressions(projectPath, keys, reason, input.source || "manual");

  // Mark any matching existing lead rows in SQLite with the suppression stage
  dbMutateLeadsTransaction<CompanyLeadRecord, void>(projectPath, (existingLeads) => {
    const now = new Date().toISOString();
    const nextLeads = existingLeads.map((lead) => {
      const emailMatch = normEmail && lead.contact_email?.toLowerCase() === normEmail;
      const domainMatch = normDomain && !normEmail && lead.domain?.toLowerCase() === normDomain;
      if (!emailMatch && !domainMatch) return lead;
      const nextStage: LeadStage =
        reason === "bounced"
          ? "bounced"
          : reason === "unsubscribed"
          ? "unsubscribed"
          : "do_not_contact";
      return {
        ...lead,
        stage: nextStage,
        updated_at: now,
      };
    });
    return { nextLeads, result: undefined };
  });

  return { suppressed: true, added: res.added, hashes: res.hashes };
}

function clampIcpScore(score?: number, fallback = 50): number {
  if (typeof score !== "number" || !Number.isFinite(score)) return fallback;
  return Math.max(0, Math.min(100, Math.round(score)));
}

export async function upsertLeads(
  projectPath: string,
  inputs: LeadUpsertInput[]
): Promise<{
  created: number;
  updated: number;
  skipped_suppressed: number;
  leads: CompanyLeadRecord[];
  total: number;
}> {
  const suppressedHashes = dbGetSuppressedKeyHashes(projectPath);
  const newSuppressionBatch: Array<{ key: string; reason: string }> = [];

  const outcome = dbMutateLeadsTransaction<
    CompanyLeadRecord,
    {
      created: number;
      updated: number;
      skipped_suppressed: number;
      leads: CompanyLeadRecord[];
      total: number;
    }
  >(projectPath, (existingLeads) => {
    const leads = [...existingLeads];
    let created = 0;
    let updated = 0;
    let skippedSuppressed = 0;
    const touched: CompanyLeadRecord[] = [];
    const now = new Date().toISOString();

    for (const input of inputs) {
      const normEmail = normalizeLeadEmail(input.contact_email);
      const normDomain =
        normalizeLeadDomain(input.domain) ||
        (normEmail && !/(gmail|yahoo|outlook|hotmail|icloud|proton)\./i.test(normEmail)
          ? normalizeLeadDomain(normEmail.split("@")[1])
          : null);
      const stage =
        input.stage && VALID_LEAD_STAGES[input.stage]
          ? VALID_LEAD_STAGES[input.stage]
          : undefined;

      // If caller is explicitly recording a bounce/unsubscribe/do_not_contact, register suppression
      if (stage && SUPPRESSING_STAGES.has(stage)) {
        if (normEmail) newSuppressionBatch.push({ key: normEmail, reason: stage });
        if (normDomain && stage === "do_not_contact") {
          newSuppressionBatch.push({ key: normDomain, reason: stage });
        }
      } else {
        // Check permanent Do-Not-Contact suppression table before creating/updating
        const emailBlocked =
          normEmail && suppressedHashes.has(computeLeadSuppressionHash(normEmail));
        const domainBlocked =
          normDomain && suppressedHashes.has(computeLeadSuppressionHash(normDomain));
        if (emailBlocked || domainBlocked) {
          skippedSuppressed++;
          continue;
        }
      }

      const cleanCompany =
        (input.company || "").trim() ||
        (normDomain ? normDomain.split(".")[0]!.replace(/[-_]+/g, " ") : "") ||
        (normEmail || "").split("@")[0] ||
        "Unknown Prospect";

      const existingIdx = leads.findIndex((existing) => {
        if (normEmail && existing.contact_email && existing.contact_email.toLowerCase() === normEmail) {
          return true;
        }
        if (normDomain && existing.domain && existing.domain.toLowerCase() === normDomain) {
          return true;
        }
        if (!normDomain && !normEmail && existing.company.toLowerCase() === cleanCompany.toLowerCase()) {
          return true;
        }
        return false;
      });

      if (existingIdx >= 0) {
        const prev = leads[existingIdx]!;
        const shouldReplaceScore =
          input.override_score === true ||
          stage === "disqualified" ||
          Boolean(input.score_breakdown);
        const resolvedScore =
          typeof input.icp_score === "number"
            ? shouldReplaceScore
              ? clampIcpScore(input.icp_score, prev.icp_score)
              : Math.max(prev.icp_score, clampIcpScore(input.icp_score, prev.icp_score))
            : prev.icp_score;

        const merged: CompanyLeadRecord = {
          ...prev,
          company: input.company?.trim() || prev.company,
          domain: normDomain || prev.domain,
          contact_name: input.contact_name?.trim() || prev.contact_name,
          contact_email: normEmail || prev.contact_email,
          ...(input.email_type !== undefined ? { email_type: input.email_type } : {}),
          ...(input.email_mx_valid !== undefined ? { email_mx_valid: input.email_mx_valid } : {}),
          role: input.role?.trim() || prev.role,
          source: input.source?.trim() || prev.source,
          signal: input.signal?.trim() || prev.signal,
          signal_url: input.signal_url?.trim() || prev.signal_url,
          icp_score: resolvedScore,
          ...(input.score_breakdown
            ? { score_breakdown: input.score_breakdown }
            : prev.score_breakdown
            ? { score_breakdown: prev.score_breakdown }
            : {}),
          stage: stage || prev.stage,
          social_links: {
            ...prev.social_links,
            ...(input.social_links || {}),
          },
          ...(input.tech_stack && input.tech_stack.length > 0
            ? { tech_stack: [...new Set([...(prev.tech_stack || []), ...input.tech_stack])] }
            : prev.tech_stack
            ? { tech_stack: prev.tech_stack }
            : {}),
          ...(input.ad_pixels && input.ad_pixels.length > 0
            ? { ad_pixels: [...new Set([...(prev.ad_pixels || []), ...input.ad_pixels])] }
            : prev.ad_pixels
            ? { ad_pixels: prev.ad_pixels }
            : {}),
          ...(input.crawled_pages && input.crawled_pages.length > 0
            ? { crawled_pages: [...new Set([...(prev.crawled_pages || []), ...input.crawled_pages])] }
            : prev.crawled_pages
            ? { crawled_pages: prev.crawled_pages }
            : {}),
          notes: input.notes?.trim()
            ? prev.notes && !prev.notes.includes(input.notes.trim())
              ? `${prev.notes}\n${input.notes.trim()}`
              : input.notes.trim()
            : prev.notes,
          crm_external_id: input.crm_external_id?.trim() || prev.crm_external_id,
          updated_at: now,
        };
        leads[existingIdx] = merged;
        touched.push(merged);
        updated++;
      } else {
        const record: CompanyLeadRecord = {
          id: `lead_${crypto.randomBytes(6).toString("hex")}`,
          company: cleanCompany,
          domain: normDomain,
          contact_name: input.contact_name?.trim() || null,
          contact_email: normEmail,
          ...(input.email_type !== undefined ? { email_type: input.email_type } : {}),
          ...(input.email_mx_valid !== undefined ? { email_mx_valid: input.email_mx_valid } : {}),
          role: input.role?.trim() || null,
          source: input.source?.trim() || "manual",
          signal: input.signal?.trim() || null,
          signal_url: input.signal_url?.trim() || null,
          icp_score: clampIcpScore(input.icp_score, 0),
          ...(input.score_breakdown ? { score_breakdown: input.score_breakdown } : {}),
          stage: stage || "new",
          social_links: { ...(input.social_links || {}) },
          ...(input.tech_stack && input.tech_stack.length > 0
            ? { tech_stack: [...new Set(input.tech_stack)] }
            : {}),
          ...(input.ad_pixels && input.ad_pixels.length > 0
            ? { ad_pixels: [...new Set(input.ad_pixels)] }
            : {}),
          ...(input.crawled_pages && input.crawled_pages.length > 0
            ? { crawled_pages: [...new Set(input.crawled_pages)] }
            : {}),
          notes: input.notes?.trim() || null,
          crm_external_id: input.crm_external_id?.trim() || null,
          created_at: now,
          updated_at: now,
        };
        leads.push(record);
        touched.push(record);
        created++;
      }
    }

    return {
      nextLeads: leads,
      result: {
        created,
        updated,
        skipped_suppressed: skippedSuppressed,
        leads: touched,
        total: leads.length,
      },
    };
  });

  if (newSuppressionBatch.length > 0) {
    for (const item of newSuppressionBatch) {
      dbAddLeadSuppressions(projectPath, [item.key], item.reason, "stage_transition");
    }
  }

  return outcome;
}

export async function listLeads(
  projectPath: string,
  filters?: { stage?: string; minScore?: number; query?: string; includeDisqualified?: boolean }
): Promise<CompanyLeadRecord[]> {
  const allLeads = dbReadAllLeads<CompanyLeadRecord>(projectPath);
  const stageFilter = filters?.stage?.trim().toLowerCase();
  const minScore =
    typeof filters?.minScore === "number" && Number.isFinite(filters.minScore)
      ? filters.minScore
      : undefined;
  const q = filters?.query?.trim().toLowerCase();

  return allLeads
    .filter((lead) => {
      if (stageFilter) {
        if (lead.stage.toLowerCase() !== stageFilter) return false;
      } else if (!filters?.includeDisqualified && lead.stage === "disqualified") {
        // Hide disqualified leads from default unfiltered CRM views unless explicitly queried
        return false;
      }
      if (minScore !== undefined && lead.icp_score < minScore) return false;
      if (q) {
        const hay = `${lead.company} ${lead.domain || ""} ${lead.contact_name || ""} ${lead.contact_email || ""} ${lead.signal || ""} ${lead.notes || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => b.icp_score - a.icp_score || b.updated_at.localeCompare(a.updated_at));
}

const LOCAL_BRICK_AND_MORTAR_RE =
  /\b(dental|dentist|orthodont|clinic|medspa|chiropract|plumb|hvac|roofing|electrician|landscap|restaurant|cafe|bakery|salon|barber|gym|fitness|pilates|yoga|realtor|real\s+estate|law\s+firm|attorney|accounting\s+firm|auto\s+repair|veterinar)\b/i;

const TECH_BUYER_SIGNAL_RE =
  /\b(saas|software|developer|devtools|engineer|startup|ai\b|llm|api\b|cloud|fintech|b2b\s+tech|cybersecurity|devops|data\s+team|product\s+team|cto|vp\s+engineering|founder)\b/i;

function shouldQueryHackerNewsForLeads(query: string, targetBuyer: string | null): boolean {
  const combined = `${query} ${targetBuyer || ""}`;
  if (LOCAL_BRICK_AND_MORTAR_RE.test(query) && !TECH_BUYER_SIGNAL_RE.test(query)) {
    return false;
  }
  return TECH_BUYER_SIGNAL_RE.test(combined);
}

function parseEnvKeyMap(rawEnvText: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!rawEnvText) return out;
  for (const line of rawEnvText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const cleaned = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed;
    const eq = cleaned.indexOf("=");
    if (eq <= 0) continue;
    const key = cleaned.slice(0, eq).trim();
    const val = cleaned
      .slice(eq + 1)
      .trim()
      .replace(/^['"]|['"]$/g, "");
    if (key && val) out[key] = val;
  }
  return out;
}

export async function discoverLeads(
  projectPath: string,
  query: string,
  options?: { limit?: number; fetchImpl?: typeof fetch }
): Promise<{
  discovered: number;
  created: number;
  updated: number;
  skipped_suppressed: number;
  leads: CompanyLeadRecord[];
  provider_mode?: string;
  warnings?: string[];
}> {
  const cleanQuery = String(query || "").trim();
  if (!cleanQuery) {
    return { discovered: 0, created: 0, updated: 0, skipped_suppressed: 0, leads: [] };
  }
  const limit = Math.min(20, Math.max(1, options?.limit || 10));
  const warnings: string[] = [];
  const { targetBuyer } = await loadWorkspaceTargetBuyerSpec(projectPath);
  const includeHn = shouldQueryHackerNewsForLeads(cleanQuery, targetBuyer);

  let providerMode = "public_zero_key";
  const [serpHits, hnHits] = await Promise.all([
    runCompanyResearch({
      source: "serp",
      query: cleanQuery,
      limit: limit * 2,
      projectPath,
      agentId: "sales",
      fetchImpl: options?.fetchImpl,
    })
      .then((res) => {
        providerMode = res.provider_mode || providerMode;
        return res.items;
      })
      .catch((err) => {
        warnings.push(
          `SERP lead discovery failed: ${err instanceof Error ? err.message : String(err)}`
        );
        return [];
      }),
    includeHn
      ? searchHackerNews(cleanQuery, {
          limit: Math.min(5, limit),
          fetchImpl: options?.fetchImpl,
        }).catch((err) => {
          warnings.push(
            `Hacker News signal search failed: ${err instanceof Error ? err.message : String(err)}`
          );
          return [];
        })
      : Promise.resolve([]),
  ]);

  const seenDomains = new Set<string>();
  const candidates: LeadUpsertInput[] = [];
  for (const hit of [...serpHits, ...hnHits]) {
    const domain = normalizeLeadDomain(hit.url);
    if (!domain || seenDomains.has(domain)) continue;
    if (isListicleOrEditorialHit(hit.url, hit.title)) continue;
    seenDomains.add(domain);

    const companyGuess =
      hit.title
        .split(/\s+[—–|-]\s+|\s*:\s*/)[0]
        ?.trim()
        .slice(0, 60) || domain;
    candidates.push({
      company: companyGuess,
      domain,
      source: hit.source === "hn" ? "hn_signal" : "serp_discovery",
      signal: hit.snippet || hit.title,
      signal_url: hit.url,
      icp_score: hit.source === "hn" ? 62 : 58,
      stage: "new",
    });
    if (candidates.length >= limit) break;
  }

  const res = await upsertLeads(projectPath, candidates);
  return {
    discovered: candidates.length,
    created: res.created,
    updated: res.updated,
    skipped_suppressed: res.skipped_suppressed,
    leads: res.leads,
    provider_mode: providerMode,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

// ============================================================================
// 4-Axis ICP Fit Scorer + Multi-Page People Crawler + DNS MX Verification
// ============================================================================

const VERTICAL_KEYWORD_EXPANSIONS: Record<string, readonly string[]> = {
  dental: ["dental", "dentist", "dentistry", "orthodont", "dds", "dmd", "oral", "periodont", "endodont", "smile", "teeth", "hygien"],
  clinic: ["clinic", "practice", "patient", "appointment", "doctor", "medical", "care", "health"],
  medical: ["medical", "physician", "clinic", "patient", "healthcare", "md", "do", "practice"],
  legal: ["law", "legal", "attorney", "lawyer", "firm", "counsel", "litigation", "practice"],
  restaurant: ["restaurant", "dining", "menu", "kitchen", "cafe", "bistro", "hospitality", "reservation"],
  ecommerce: ["shop", "store", "cart", "checkout", "product", "shipping", "collection", "ecommerce"],
  agency: ["agency", "client", "retainer", "studio", "creative", "campaign", "services"],
  realestate: ["realty", "realtor", "property", "broker", "listing", "homes", "estate"],
  fitness: ["gym", "fitness", "studio", "workout", "trainer", "membership", "wellness", "pilates", "yoga"],
};

const STOP_BUYER_WORDS = new Set([
  "for",
  "and",
  "the",
  "with",
  "that",
  "from",
  "into",
  "who",
  "want",
  "need",
  "small",
  "medium",
  "modern",
  "local",
  "teams",
  "companies",
  "businesses",
  "users",
  "customers",
]);

function expandTargetBuyerTokens(targetBuyer: string): string[] {
  const rawWords = targetBuyer
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_BUYER_WORDS.has(w));

  const out = new Set<string>();
  for (const w of rawWords) {
    out.add(w);
    const stem = w.replace(/(?:ics|ic|ies|es|s)$/, "");
    if (stem.length >= 4) out.add(stem);
    for (const [key, synonyms] of Object.entries(VERTICAL_KEYWORD_EXPANSIONS)) {
      if (w.startsWith(key) || key.startsWith(stem)) {
        for (const syn of synonyms) out.add(syn);
      }
    }
  }
  return [...out];
}

async function loadWorkspaceTargetBuyerSpec(projectPath: string): Promise<{
  targetBuyer: string | null;
  antiPersonaTerms: string[];
}> {
  let targetBuyer: string | null = null;
  const antiPersonaTerms: string[] = [];

  const truthPath = path.join(projectPath, "company", "PRODUCT_TRUTH.json");
  if (fsSync.existsSync(truthPath)) {
    try {
      const truth = JSON.parse(await fs.readFile(truthPath, "utf-8")) as {
        target_buyer?: string | null;
      };
      if (typeof truth.target_buyer === "string" && truth.target_buyer.trim()) {
        targetBuyer = truth.target_buyer.trim();
      }
    } catch {}
  }

  const pmPath = path.join(projectPath, ".agents", "product-marketing.md");
  if (fsSync.existsSync(pmPath)) {
    try {
      const pmText = await fs.readFile(pmPath, "utf-8");
      if (!targetBuyer) {
        const tcMatch = pmText.match(/\*\*Target companies:\*\*\s*(.+)/i);
        const val = tcMatch?.[1]?.trim();
        if (val && !/^to be refined/i.test(val)) {
          targetBuyer = val;
        }
      }
      const antiMatch = pmText.match(/\*\*Anti-persona:\*\*\s*(.+)/i);
      const antiVal = antiMatch?.[1]?.trim();
      if (antiVal && !/^buyers seeking unrelated/i.test(antiVal)) {
        for (const token of antiVal
          .toLowerCase()
          .split(/[,;/]+/)
          .map((s) => s.trim())
          .filter((s) => s.length >= 4)) {
          antiPersonaTerms.push(token);
        }
      }
    } catch {}
  }

  return { targetBuyer, antiPersonaTerms };
}

export function evaluateLeadIcpFit(params: {
  targetBuyer: string | null;
  antiPersonaTerms?: readonly string[];
  title: string;
  headings: readonly string[];
  description: string;
  jsonLdTypes: readonly string[];
  bodyText: string;
  adPixels: readonly string[];
  techStack: readonly string[];
  hasBookingOrCheckoutSignal: boolean;
  hasCareersOrHiringSignal: boolean;
  contactName: string | null;
  email: string | null;
  emailType: LeadEmailType | null;
  emailMxValid: boolean | null;
}): { score: number; stage: LeadStage; breakdown: LeadIcpScoreBreakdown } {
  const highWeightHay = [
    params.title,
    params.description,
    ...params.headings.slice(0, 8),
    ...params.jsonLdTypes,
  ]
    .join(" ")
    .toLowerCase();
  const fullHay = `${highWeightHay} ${params.bodyText.slice(0, 8000).toLowerCase()}`;

  // Check explicit anti-persona match first
  for (const anti of params.antiPersonaTerms || []) {
    if (anti && highWeightHay.includes(anti.toLowerCase())) {
      const breakdown: LeadIcpScoreBreakdown = {
        category_match: 0,
        workflow_or_tech_signal: 0,
        decision_maker_reachability: 0,
        timing_or_growth_signal: 0,
        disqualified: true,
        disqualify_reason: `Matches explicit anti-persona ("${anti}")`,
      };
      return { score: 0, stage: "disqualified", breakdown };
    }
  }

  // Axis 1: Category / Buyer Fit (0-40)
  let categoryMatch = 0; // Unverified until workspace defines target_buyer / ICP
  let disqualified = false;
  let disqualifyReason: string | undefined;

  if (params.targetBuyer && params.targetBuyer.trim()) {
    const tokens = expandTargetBuyerTokens(params.targetBuyer);
    if (tokens.length > 0) {
      const headerHits = tokens.filter((t) => highWeightHay.includes(t));
      const bodyHits = tokens.filter((t) => fullHay.includes(t));

      // Detect off-vertical B2B SaaS vendor when target buyer is a non-software physical/service operator
      const buyerWantsSoftwareCompanies = /\b(?:saas|software|devtools|developer|startup|tech|api|ai)\b/i.test(
        params.targetBuyer
      );
      const siteLooksLikeB2bSoftwareVendor =
        /\b(?:management software|all-in-one platform|saas platform|api documentation|for developers|cloud software)\b/i.test(
          highWeightHay
        );

      if (bodyHits.length === 0) {
        categoryMatch = 0;
        disqualified = true;
        disqualifyReason = `Off-category website: zero match for target buyer "${params.targetBuyer}".`;
      } else if (!buyerWantsSoftwareCompanies && siteLooksLikeB2bSoftwareVendor && headerHits.length === 0) {
        categoryMatch = 0;
        disqualified = true;
        disqualifyReason = `Software vendor rather than target buyer "${params.targetBuyer}".`;
      } else if (headerHits.length >= 2) {
        categoryMatch = 40;
      } else if (headerHits.length === 1) {
        categoryMatch = 34;
      } else if (bodyHits.length >= 2) {
        categoryMatch = 24;
      } else {
        categoryMatch = 14;
      }
    }
  }

  // Axis 2: Workflow / Tech / Pixel Stack Signal (0-25)
  let techScore = 0;
  if (params.hasBookingOrCheckoutSignal) techScore += 10;
  if (params.techStack.length > 0) techScore += Math.min(8, params.techStack.length * 4);
  if (params.adPixels.length > 0) techScore += Math.min(10, 6 + params.adPixels.length * 2);
  techScore = Math.min(25, techScore);

  // Axis 3: Decision-Maker Reachability & MX Validity (0-25)
  let reachScore = 0;
  if (params.contactName) reachScore += 10;
  if (params.email && params.emailMxValid !== false) {
    if (params.emailType === "personal") reachScore += 10;
    else if (params.emailType === "role") reachScore += 8;
    else reachScore += 5;

    if (params.emailMxValid === true) reachScore += 5;
    else if (params.emailMxValid === null) reachScore += 4;
  }
  reachScore = Math.min(25, reachScore);

  // Axis 4: Timing & Growth Trigger Signal (0-10)
  let timingScore = 0;
  if (params.adPixels.length > 0) timingScore += 6;
  if (params.hasCareersOrHiringSignal) timingScore += 4;
  timingScore = Math.min(10, timingScore);

  if (disqualified) {
    const capped = Math.min(20, Math.round((techScore + reachScore) * 0.35));
    return {
      score: capped,
      stage: "disqualified",
      breakdown: {
        category_match: 0,
        workflow_or_tech_signal: techScore,
        decision_maker_reachability: reachScore,
        timing_or_growth_signal: timingScore,
        disqualified: true,
        disqualify_reason: disqualifyReason,
      },
    };
  }

  const totalScore = Math.min(100, categoryMatch + techScore + reachScore + timingScore);
  const stage: LeadStage =
    totalScore >= 70 && categoryMatch >= 20 ? "qualified" : "new";

  return {
    score: totalScore,
    stage,
    breakdown: {
      category_match: categoryMatch,
      workflow_or_tech_signal: techScore,
      decision_maker_reachability: reachScore,
      timing_or_growth_signal: timingScore,
      disqualified: false,
    },
  };
}

function extractCredentialedPersonFromText(
  text: string
): { name: string; role: string } | null {
  // 1. Clinical / doctoral pattern: "Dr. Maya Lin, DDS" or "Dr. John Badolato"
  const drMatch = text.match(
    /\bDr\.\s+([A-Z][a-zA-Z'-]{1,24}(?:\s+[A-Z][a-zA-Z'-]{1,24}){1,2})(?:\s*,\s*(DDS|DMD|MD|DO|OD|DC|PhD|MBA|JD))?/
  );
  if (drMatch) {
    const fullName = `Dr. ${drMatch[1]!.trim()}`;
    const cred = drMatch[2]?.trim();
    return { name: fullName, role: cred ? `Doctor (${cred})` : "Doctor / Principal" };
  }

  // 2. Explicit leadership pattern: "Maya Lin, Co-Founder & CEO" / "Elena Park — Practice Manager"
  const roleMatch = text.match(
    /\b([A-Z][a-z]{1,20}\s+[A-Z][a-zA-Z'-]{1,24})\s*(?:,|—|–|-|\|)\s*((?:Co-)?Founder(?:\s*&\s*CEO)?|CEO|Owner|Managing\s+Partner|Practice\s+Manager|Office\s+Manager|Principal\s+Dentist|Medical\s+Director)\b/
  );
  if (roleMatch) {
    return { name: roleMatch[1]!.trim(), role: roleMatch[2]!.trim() };
  }
  return null;
}

function extractRankedEmailsFromHtml(
  html: string,
  siteDomain: string
): Array<{ email: string; type: LeadEmailType }> {
  const candidates = new Set<string>();
  for (const m of html.matchAll(/mailto:([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/gi)) {
    const norm = normalizeLeadEmail(m[1]);
    if (norm) candidates.add(norm);
  }
  for (const m of html.matchAll(/\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/g)) {
    const norm = normalizeLeadEmail(m[1]);
    if (norm) candidates.add(norm);
  }

  const rankWeight = (item: { email: string; type: LeadEmailType }): number => {
    const sameDomain = item.email.endsWith(`@${siteDomain}`) || item.email.endsWith(`.${siteDomain}`) ? 10 : 0;
    const typeScore = item.type === "personal" ? 3 : item.type === "role" ? 2 : 1;
    return sameDomain + typeScore;
  };

  return [...candidates]
    .map((email) => ({ email, type: classifyEmailType(email) }))
    .sort((a, b) => rankWeight(b) - rankWeight(a));
}

function selectInternalTeamAndContactUrls(links: readonly string[], originUrl: URL): string[] {
  const TEAM_CONTACT_RE =
    /^\/(?:about(?:-us)?|our-story|team|our-team|meet-the-team|leadership|founders?|doctors?|dentists?|providers?|physicians?|attorneys?|staff|contact(?:-us)?)\/?$/i;

  const priorityScore = (pathname: string): number => {
    if (/team|doctors|dentists|providers|leadership|founders/i.test(pathname)) return 3;
    if (/about/i.test(pathname)) return 2;
    return 1;
  };

  const found = new Map<string, number>();
  for (const rawLink of links) {
    try {
      const resolved = new URL(rawLink, originUrl.origin);
      if (resolved.origin !== originUrl.origin) continue;
      if (!TEAM_CONTACT_RE.test(resolved.pathname)) continue;
      const clean = `${resolved.origin}${resolved.pathname}`;
      found.set(clean, Math.max(found.get(clean) ?? 0, priorityScore(resolved.pathname)));
    } catch {}
  }

  return [...found.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([u]) => u);
}

export type ResolveMxFn = (domain: string) => Promise<Array<{ exchange: string; priority: number }>>;

async function checkEmailDomainMx(
  email: string | null,
  options?: { fetchImpl?: typeof fetch; resolveMxImpl?: ResolveMxFn }
): Promise<boolean | null> {
  if (!email) return null;
  const emailDomain = email.split("@")[1]?.trim().toLowerCase();
  if (!emailDomain) return false;

  // In offline mock-fetch tests without an explicit resolveMxImpl, skip live DNS network calls
  if (options?.fetchImpl && !options?.resolveMxImpl) {
    return null;
  }

  const resolver = options?.resolveMxImpl ?? ((d: string) => dns.resolveMx(d));
  try {
    const records = await Promise.race([
      resolver(emailDomain),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("MX lookup timeout")), 2000)
      ),
    ]);
    return Array.isArray(records) && records.length > 0 && Boolean(records[0]?.exchange);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOTFOUND" || code === "ENODATA" || code === "ESERVFAIL") {
      return false;
    }
    return null;
  }
}

export async function enrichLead(
  projectPath: string,
  domainOrId: string,
  options?: {
    fetchImpl?: typeof fetch;
    allowPrivateHosts?: boolean;
    resolveMxImpl?: ResolveMxFn;
  }
): Promise<{ enriched: boolean; lead: CompanyLeadRecord | null; error?: string }> {
  const rawKey = String(domainOrId || "").trim();
  if (!rawKey) return { enriched: false, lead: null, error: "Domain or lead ID is required." };

  const allLeads = dbReadAllLeads<CompanyLeadRecord>(projectPath);
  const existing = allLeads.find(
    (l) =>
      l.id === rawKey ||
      (l.domain && l.domain.toLowerCase() === (normalizeLeadDomain(rawKey) || rawKey.toLowerCase()))
  );
  const rawTargetUrl = /^https?:\/\//i.test(rawKey)
    ? rawKey
    : existing?.domain
    ? `https://${existing.domain}`
    : normalizeLeadDomain(rawKey)
    ? `https://${normalizeLeadDomain(rawKey)}`
    : null;

  if (!rawTargetUrl) {
    return { enriched: false, lead: existing || null, error: `Invalid domain or URL: "${rawKey}"` };
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawTargetUrl);
  } catch {
    return { enriched: false, lead: existing || null, error: `Invalid URL: "${rawTargetUrl}"` };
  }

  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return { enriched: false, lead: existing || null, error: "Only http/https URLs are permitted." };
  }
  if (!options?.allowPrivateHosts && isPrivateOrLoopbackHost(parsedUrl.hostname)) {
    return {
      enriched: false,
      lead: existing || null,
      error: `Refused to fetch private or loopback host "${parsedUrl.hostname}" (SSRF guard).`,
    };
  }
  if (!options?.allowPrivateHosts && !options?.fetchImpl) {
    try {
      await assertSafePublicUrl(parsedUrl.toString());
    } catch (ssrfErr) {
      return {
        enriched: false,
        lead: existing || null,
        error: ssrfErr instanceof Error ? ssrfErr.message : String(ssrfErr),
      };
    }
  }

  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  let homeHtml = "";
  try {
    const res = await fetchFn(parsedUrl.toString(), {
      headers: {
        "User-Agent": "80degrees-LeadEnricher/1.0",
        Accept: "text/html",
      },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      return {
        enriched: false,
        lead: existing || null,
        error: `Enrichment fetch returned HTTP ${res.status}`,
      };
    }
    homeHtml = await res.text();
  } catch (err) {
    return {
      enriched: false,
      lead: existing || null,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const homeFacts = pageFacts(homeHtml, parsedUrl.toString());
  const crawledPages = [parsedUrl.toString()];

  // Crawl up to 3 internal /about, /team, /doctors, /contact pages in parallel
  const subUrls = selectInternalTeamAndContactUrls(homeFacts.links, parsedUrl);
  const subHtmlPages: Array<{ url: string; html: string }> = [];
  if (subUrls.length > 0) {
    const settled = await Promise.allSettled(
      subUrls.map(async (subUrl) => {
        const subRes = await fetchFn(subUrl, {
          headers: {
            "User-Agent": "80degrees-LeadEnricher/1.0",
            Accept: "text/html",
          },
          signal: AbortSignal.timeout(3500),
        });
        if (!subRes.ok) return null;
        return { url: subUrl, html: await subRes.text() };
      })
    );
    for (const s of settled) {
      if (s.status === "fulfilled" && s.value?.html) {
        subHtmlPages.push(s.value);
        crawledPages.push(s.value.url);
      }
    }
  }

  const allHtmlDocs = [{ url: parsedUrl.toString(), html: homeHtml }, ...subHtmlPages];
  const combinedHtml = allHtmlDocs.map((d) => d.html).join("\n");
  const allPageFacts = [homeFacts, ...subHtmlPages.map((p) => pageFacts(p.html, p.url))];
  const combinedBodyText = allHtmlDocs.map((d) => visibleText(d.html)).join("\n");

  const domain = normalizeLeadDomain(parsedUrl.hostname) || parsedUrl.hostname;
  const rankedEmails = extractRankedEmailsFromHtml(combinedHtml, domain);
  const bestEmailEntry = rankedEmails[0] ?? null;

  // Unpack up to 1 GTM container if present on page to reveal hidden ad pixels & ABM tools
  let detectedTags = detectTags(combinedHtml, "page");
  const gtmId = detectedTags.find((t) => t.id === "gtm")?.ids[0];
  if (gtmId) {
    try {
      const gtmRes = await fetchFn(
        `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(gtmId)}`,
        { signal: AbortSignal.timeout(4000) }
      );
      if (gtmRes.ok) {
        const gtmBody = await gtmRes.text();
        detectedTags = mergeTags(
          detectedTags,
          detectTags(gtmBody, gtmId).filter((t) => t.id !== "gtm")
        );
      }
    } catch {}
  }

  const adPixels = detectedTags
    .filter((t) => t.category === "ads_pixel" || t.category === "attribution")
    .map((t) => t.name);
  const techStack = detectedTags
    .filter((t) => t.category !== "ads_pixel" && t.category !== "attribution")
    .map((t) => t.name);

  const hasBookingOrCheckoutSignal =
    pricingSignals(combinedBodyText).contactSales ||
    detectedTags.some((t) => t.implies === "sales_led" || t.category === "payments") ||
    /\b(?:book\s+(?:an?\s+)?appointment|schedule\s+online|calendly|nexhealth|localmed|zocdoc|opendental|dentrix|acuity|shopify|stripe)\b/i.test(
      combinedHtml
    );
  const hasCareersOrHiringSignal = homeFacts.links.some((l) =>
    /\/(?:careers|jobs|join-us|we-are-hiring)\b/i.test(l)
  );

  const allLinks = allPageFacts.flatMap((f) => [...f.links, ...f.sameAs]);
  const socials = extractSocials(allLinks);
  const linkedinMatch =
    combinedHtml.match(/https?:\/\/(?:www\.)?linkedin\.com\/(?:company|in)\/[a-zA-Z0-9_-]+/i)?.[0] ||
    (socials.linkedin ? `https://www.linkedin.com/company/${socials.linkedin}` : undefined);
  const twitterMatch =
    combinedHtml.match(/https?:\/\/(?:www\.)?(?:twitter\.com|x\.com)\/[a-zA-Z0-9_]+/i)?.[0] ||
    (socials.x ? `https://x.com/${socials.x}` : undefined);
  const githubMatch =
    combinedHtml.match(/https?:\/\/(?:www\.)?github\.com\/[a-zA-Z0-9_-]+/i)?.[0] ||
    (socials.github ? `https://github.com/${socials.github}` : undefined);

  const companyTitle =
    homeFacts.siteName ||
    (homeFacts.title ? homeFacts.title.split(/\s+[—–|-]\s+/)[0]?.trim() : undefined);

  const jsonLdCandidates = allPageFacts.flatMap((f) => f.jsonLdFounders);
  const credentialCandidate = extractCredentialedPersonFromText(combinedBodyText);
  const founderCandidate =
    jsonLdCandidates[0] ??
    credentialCandidate ??
    extractFounderNames(combinedBodyText, companyTitle || "")[0];

  const mxValid = await checkEmailDomainMx(bestEmailEntry?.email ?? null, options);
  const usableEmail = mxValid === false ? null : bestEmailEntry?.email ?? null;

  const { targetBuyer, antiPersonaTerms } = await loadWorkspaceTargetBuyerSpec(projectPath);
  const fit = evaluateLeadIcpFit({
    targetBuyer,
    antiPersonaTerms,
    title: homeFacts.title || "",
    headings: allPageFacts.flatMap((f) => [...f.h1, ...f.h2]),
    description: homeFacts.description || "",
    jsonLdTypes: [...new Set(allPageFacts.flatMap((f) => f.jsonLdTypes))],
    bodyText: combinedBodyText,
    adPixels,
    techStack,
    hasBookingOrCheckoutSignal,
    hasCareersOrHiringSignal,
    contactName: founderCandidate?.name ?? existing?.contact_name ?? null,
    email: usableEmail,
    emailType: usableEmail && bestEmailEntry ? bestEmailEntry.type : null,
    emailMxValid: mxValid,
  });

  const signalSummaryParts = [
    fit.breakdown.disqualify_reason || homeFacts.description || homeFacts.h1[0] || existing?.signal || "",
    adPixels.length > 0 ? `Pixels: ${adPixels.join(", ")}` : "",
    techStack.length > 0 ? `Stack: ${techStack.slice(0, 5).join(", ")}` : "",
    mxValid === false && bestEmailEntry
      ? `Invalid MX on ${bestEmailEntry.email.split("@")[1]}`
      : "",
  ].filter(Boolean);

  // Preserve advanced human/sales stages (contacted/replied/proposal/won) unless disqualified
  const nextStage: LeadStage =
    fit.stage === "disqualified"
      ? "disqualified"
      : existing &&
        existing.stage !== "new" &&
        existing.stage !== "qualified" &&
        existing.stage !== "disqualified"
      ? existing.stage
      : fit.stage;

  const up = await upsertLeads(projectPath, [
    {
      company: existing?.company || companyTitle || domain,
      domain,
      ...(founderCandidate?.name ? { contact_name: founderCandidate.name } : {}),
      ...(founderCandidate?.role ? { role: founderCandidate.role } : {}),
      contact_email: usableEmail || undefined,
      email_type: usableEmail && bestEmailEntry ? bestEmailEntry.type : null,
      email_mx_valid: mxValid,
      source: existing?.source || "domain_enrich",
      signal: signalSummaryParts.join(" · ") || undefined,
      signal_url: parsedUrl.toString(),
      icp_score: fit.score,
      override_score: true,
      score_breakdown: fit.breakdown,
      stage: nextStage,
      crawled_pages: crawledPages,
      ...(techStack.length > 0 ? { tech_stack: techStack } : {}),
      ...(adPixels.length > 0 ? { ad_pixels: adPixels } : {}),
      social_links: {
        ...(linkedinMatch ? { linkedin: linkedinMatch } : {}),
        ...(twitterMatch ? { twitter: twitterMatch } : {}),
        ...(githubMatch ? { github: githubMatch } : {}),
      },
    },
  ]);

  return {
    enriched: true,
    lead: up.leads[0] || null,
  };
}

export async function syncLeadsToCrm(
  projectPath: string,
  options?: {
    provider?: "hubspot" | "attio";
    hubspotToken?: string;
    attioKey?: string;
    fetchImpl?: typeof fetch;
  }
): Promise<{
  mode: "hubspot" | "attio" | "local_only";
  connected: boolean;
  synced: number;
  failed: number;
  errors?: string[];
  detail: string;
}> {
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const vaultEnv = parseEnvKeyMap(
    await readLocalVaultFile(projectPath, "00-charter/SECRETS.env")
  );
  const hubspotToken =
    options?.hubspotToken ||
    vaultEnv.HUBSPOT_ACCESS_TOKEN ||
    process.env.HUBSPOT_ACCESS_TOKEN?.trim() ||
    "";
  const attioKey =
    options?.attioKey ||
    vaultEnv.ATTIO_API_KEY ||
    process.env.ATTIO_API_KEY?.trim() ||
    "";
  const leads = await listLeads(projectPath);
  const syncableLeads = leads.filter(
    (l) =>
      l.contact_email &&
      l.email_mx_valid !== false &&
      l.stage !== "disqualified" &&
      l.stage !== "bounced" &&
      l.stage !== "unsubscribed" &&
      l.stage !== "do_not_contact"
  );

  if (options?.provider !== "attio" && hubspotToken) {
    let synced = 0;
    let failed = 0;
    const errors: string[] = [];
    for (const lead of syncableLeads.filter((l) => !l.crm_external_id)) {
      try {
        const res = await fetchFn("https://api.hubapi.com/crm/v3/objects/contacts", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${hubspotToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            properties: {
              email: lead.contact_email,
              company: lead.company,
              website: lead.domain ? `https://${lead.domain}` : undefined,
            },
          }),
          signal: AbortSignal.timeout(5000),
        });
        if (res.ok) {
          const data = (await res.json()) as { id?: string };
          if (data?.id) {
            await upsertLeads(projectPath, [
              { contact_email: lead.contact_email, domain: lead.domain, crm_external_id: data.id },
            ]);
            synced++;
          }
        } else {
          failed++;
          const errBody = await res.text().catch(() => `HTTP ${res.status}`);
          errors.push(`${lead.contact_email}: HTTP ${res.status} (${errBody.slice(0, 120)})`);
        }
      } catch (err) {
        failed++;
        errors.push(`${lead.contact_email}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return {
      mode: "hubspot",
      connected: true,
      synced,
      failed,
      ...(errors.length > 0 ? { errors } : {}),
      detail:
        failed > 0
          ? `Synced ${synced} contact(s) to HubSpot; ${failed} failed.`
          : `Synced ${synced} contact(s) to HubSpot.`,
    };
  }

  if (attioKey) {
    let synced = 0;
    let failed = 0;
    const errors: string[] = [];
    for (const lead of syncableLeads.filter((l) => !l.crm_external_id)) {
      try {
        const res = await fetchFn(
          "https://api.attio.com/v2/objects/people/records?matching_attribute=email_addresses",
          {
            method: "PUT",
            headers: {
              Authorization: `Bearer ${attioKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              data: {
                values: {
                  email_addresses: [lead.contact_email],
                  ...(lead.contact_name ? { name: lead.contact_name } : {}),
                },
              },
            }),
            signal: AbortSignal.timeout(5000),
          }
        );
        if (res.ok) {
          const data = (await res.json().catch(() => ({}))) as {
            data?: { id?: { record_id?: string } };
          };
          const recId = data?.data?.id?.record_id;
          if (recId) {
            await upsertLeads(projectPath, [
              { contact_email: lead.contact_email, domain: lead.domain, crm_external_id: recId },
            ]);
          }
          synced++;
        } else {
          failed++;
          const errBody = await res.text().catch(() => `HTTP ${res.status}`);
          errors.push(`${lead.contact_email}: HTTP ${res.status} (${errBody.slice(0, 120)})`);
        }
      } catch (err) {
        failed++;
        errors.push(`${lead.contact_email}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return {
      mode: "attio",
      connected: true,
      synced,
      failed,
      ...(errors.length > 0 ? { errors } : {}),
      detail:
        failed > 0
          ? `Synced ${synced} contact(s) to Attio; ${failed} failed.`
          : `Synced ${synced} contact(s) to Attio.`,
    };
  }

  return {
    mode: "local_only",
    connected: false,
    synced: 0,
    failed: 0,
    detail: `No external CRM connected: ${leads.length} deduplicated lead(s) stored locally in .80degrees/company.sqlite. Configure HUBSPOT_ACCESS_TOKEN or ATTIO_API_KEY to sync externally.`,
  };
}

// ============================================================================
// Code-Enforced Pre-Approval Outreach QA Gate (Step 3 / WS-4)
// ============================================================================

export interface OutreachQaViolation {
  gate:
    | "missing_outreach_copy"
    | "touch1_word_limit"
    | "banned_outreach_opener"
    | "disqualified_or_suppressed_lead"
    | "missing_signal_personalization"
    | "missing_opt_out";
  message: string;
}

export interface OutreachQaResult {
  valid: boolean;
  wordCount: number;
  recipientCount: number;
  violations: OutreachQaViolation[];
  fixSummary?: string;
}

const BANNED_OUTREACH_OPENERS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "I hope this finds you well", pattern: /\bhope\s+this\s+(?:email\s+|message\s+|note\s+)?finds\s+you\s+well\b/i },
  { label: "I am reaching out", pattern: /\b(?:i\s+am|i'm|im|just)\s+reaching\s+out\b/i },
  { label: "just wanted to reach out", pattern: /\bjust\s+wanted\s+to\s+(?:reach\s+out|touch\s+base|check\s+in)\b/i },
  { label: "excited/thrilled to introduce", pattern: /\b(?:excited|thrilled|delighted)\s+to\s+(?:introduce|share|announce)\b/i },
  { label: "My name is X and I work at", pattern: /^\s*(?:hi|hello|hey)[^.\n]{0,30},?\s*my\s+name\s+is\b/im },
];

function extractTouch1Body(payload: Record<string, unknown>): string {
  const seqCandidates = [payload.emails, payload.sequence, payload.touches, payload.steps];
  for (const cand of seqCandidates) {
    if (Array.isArray(cand) && cand.length > 0) {
      const first = cand[0];
      if (typeof first === "string" && first.trim()) return first.trim();
      if (first && typeof first === "object" && !Array.isArray(first)) {
        const rec = first as Record<string, unknown>;
        for (const k of ["body", "text", "content", "message"]) {
          if (typeof rec[k] === "string" && rec[k].trim()) return rec[k].trim();
        }
      }
    }
  }
  for (const k of ["touch_1", "touch1", "body", "email_body", "text", "content", "message"]) {
    if (typeof payload[k] === "string" && payload[k].trim()) {
      return payload[k].trim();
    }
  }
  return "";
}

function countBodyWords(rawBody: string): number {
  const stripped = rawBody
    .replace(/^\s*subject\s*:[^\n]*$/gim, "")
    .replace(/^\s*(?:ps|p\.s\.)?\s*.*(?:unsubscribe|opt[- ]?out|reply\s+["']?stop["']?).*$/gim, "")
    .trim();
  if (!stripped) return 0;
  return stripped.split(/\s+/).filter(Boolean).length;
}

function extractOutreachRecipients(payload: Record<string, unknown>): Array<{
  email?: string;
  domain?: string;
  leadId?: string;
}> {
  const out: Array<{ email?: string; domain?: string; leadId?: string }> = [];
  const pushRaw = (val: unknown) => {
    if (typeof val === "string" && val.trim()) {
      const clean = val.trim().toLowerCase();
      if (clean.includes("@")) {
        out.push({ email: clean, domain: clean.split("@")[1] });
      } else if (clean.startsWith("lead_")) {
        out.push({ leadId: clean });
      } else if (clean.includes(".")) {
        out.push({ domain: normalizeLeadDomain(clean) || clean });
      }
      return;
    }
    if (val && typeof val === "object" && !Array.isArray(val)) {
      const rec = val as Record<string, unknown>;
      const email =
        (typeof rec.contact_email === "string" && rec.contact_email.trim().toLowerCase()) ||
        (typeof rec.email === "string" && rec.email.trim().toLowerCase()) ||
        undefined;
      const rawDom =
        (typeof rec.domain === "string" && rec.domain.trim()) ||
        (email ? email.split("@")[1] : "") ||
        "";
      const domain = rawDom ? normalizeLeadDomain(rawDom) || rawDom.toLowerCase() : undefined;
      const leadId = typeof rec.id === "string" ? rec.id : typeof rec.lead_id === "string" ? rec.lead_id : undefined;
      if (email || domain || leadId) {
        out.push({ email, domain, leadId });
      }
    }
  };

  for (const key of ["recipients", "to", "leads", "lead_ids", "contacts"]) {
    const field = payload[key];
    if (Array.isArray(field)) {
      for (const item of field) pushRaw(item);
    } else if (field) {
      pushRaw(field);
    }
  }
  for (const singleKey of ["recipient", "contact_email", "email", "target_domain", "domain", "lead_id"]) {
    if (payload[singleKey]) pushRaw(payload[singleKey]);
  }
  return out;
}

export async function validateOutreachCampaignPayload(
  projectPath: string,
  payload: Record<string, unknown>
): Promise<OutreachQaResult> {
  const violations: OutreachQaViolation[] = [];
  const channel = String(payload.channel || payload.campaign_type || "email").trim().toLowerCase();
  // Lifecycle/newsletter broadcasts created by copywriter (`lifecycle: true` or `newsletter`) skip B2B cold-prospecting gates
  const isColdOutbound =
    payload.lifecycle !== true &&
    channel !== "newsletter" &&
    channel !== "changelog_digest";

  const touch1Body = extractTouch1Body(payload);
  const wordCount = countBodyWords(touch1Body);
  const recipients = extractOutreachRecipients(payload);

  if (!touch1Body) {
    violations.push({
      gate: "missing_outreach_copy",
      message:
        "Include the Touch-1 email copy in `body`, `touch_1`, or `sequence[0].body` before requesting `send_campaign` approval.",
    });
    return {
      valid: false,
      wordCount: 0,
      recipientCount: recipients.length,
      violations,
      fixSummary: violations.map((v) => v.message).join(" "),
    };
  }

  if (isColdOutbound && wordCount > 90) {
    violations.push({
      gate: "touch1_word_limit",
      message: `Cold outreach Touch 1 is ${wordCount} words (max 90 words). Cut filler and lead directly with the buyer signal and concrete outcome.`,
    });
  }

  for (const rule of BANNED_OUTREACH_OPENERS) {
    if (rule.pattern.test(touch1Body)) {
      violations.push({
        gate: "banned_outreach_opener",
        message: `Remove generic AI cold-email cliché ("${rule.label}"). Open with a specific verified account signal instead.`,
      });
    }
  }

  const allLeads = dbReadAllLeads<CompanyLeadRecord>(projectPath);
  const suppressedHashes = dbGetSuppressedKeyHashes(projectPath);
  let matchedVerifiedSignal = false;

  for (const r of recipients) {
    if (r.email && suppressedHashes.has(computeLeadSuppressionHash(r.email))) {
      violations.push({
        gate: "disqualified_or_suppressed_lead",
        message: `Recipient "${r.email}" is on the permanent Do-Not-Contact suppression list.`,
      });
      continue;
    }
    if (r.domain && suppressedHashes.has(computeLeadSuppressionHash(r.domain))) {
      violations.push({
        gate: "disqualified_or_suppressed_lead",
        message: `Domain "${r.domain}" is on the permanent Do-Not-Contact suppression list.`,
      });
      continue;
    }
    const matchedLead = allLeads.find(
      (l) =>
        (r.leadId && l.id === r.leadId) ||
        (r.email && l.contact_email?.toLowerCase() === r.email) ||
        (r.domain && l.domain?.toLowerCase() === r.domain)
    );
    if (matchedLead) {
      if (
        matchedLead.stage === "disqualified" ||
        matchedLead.stage === "bounced" ||
        matchedLead.stage === "unsubscribed" ||
        matchedLead.stage === "do_not_contact"
      ) {
        violations.push({
          gate: "disqualified_or_suppressed_lead",
          message: `Lead "${matchedLead.company}" (${matchedLead.domain || matchedLead.contact_email || matchedLead.id}) has stage="${matchedLead.stage}" and cannot be contacted.`,
        });
      } else if (matchedLead.email_mx_valid === false) {
        violations.push({
          gate: "disqualified_or_suppressed_lead",
          message: `Lead "${matchedLead.company}" (${matchedLead.domain || matchedLead.contact_email}) failed DNS MX verification (email_mx_valid=false) and cannot be queued for outreach.`,
        });
      }
      if (matchedLead.signal && matchedLead.signal.trim().length >= 6) {
        matchedVerifiedSignal = true;
      }
    }
  }

  if (isColdOutbound) {
    const explicitSignal =
      (typeof payload.signal === "string" && payload.signal.trim()) ||
      (typeof payload.personalization === "string" && payload.personalization.trim()) ||
      (typeof payload.personalization_hook === "string" && payload.personalization_hook.trim()) ||
      (typeof payload.why_now === "string" && payload.why_now.trim()) ||
      "";
    const hasTemplateSignalToken = /\{\{\s*(?:signal|why_now|pain_signal|trigger|custom_opener)\s*\}\}/i.test(
      touch1Body
    );
    if (!explicitSignal && !matchedVerifiedSignal && !hasTemplateSignalToken) {
      violations.push({
        gate: "missing_signal_personalization",
        message:
          "Cold outreach requires a concrete buyer/account `signal` (or `personalization_hook` / enriched lead with `signal` in `crbn_leads`) so emails are never generic blasts.",
      });
    }

    const isMultiRecipientOrSequence =
      recipients.length >= 2 ||
      (Array.isArray(payload.sequence) && payload.sequence.length >= 2) ||
      (Array.isArray(payload.emails) && payload.emails.length >= 2);
    const fullText = JSON.stringify(payload);
    const hasOptOut =
      payload.opt_out_included === true ||
      /\b(?:unsubscribe|opt[- ]?out|reply\s+["']?stop["']?|no\s+longer\s+wish|remove\s+me)\b/i.test(
        fullText
      ) ||
      /\{\{\s*unsubscribe[a-z_]*\s*\}\}/i.test(fullText);
    if (isMultiRecipientOrSequence && !hasOptOut) {
      violations.push({
        gate: "missing_opt_out",
        message:
          "Multi-recipient or multi-step cold sequences must include an opt-out/unsubscribe instruction (e.g. `Reply stop to opt out` or `{{unsubscribe_url}}`).",
      });
    }
  }

  return {
    valid: violations.length === 0,
    wordCount,
    recipientCount: recipients.length,
    violations,
    ...(violations.length > 0
      ? { fixSummary: violations.map((v) => `[${v.gate}] ${v.message}`).join(" | ") }
      : {}),
  };
}
