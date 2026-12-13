import { Database } from "bun:sqlite";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

const LEGACY_STATE_FILENAME = ".80degrees_company_state.json";
const SQLITE_REL_PATH = path.join(".80degrees", "company.sqlite");

interface CachedDbEntry {
  db: Database;
  dbPath: string;
}

const openDbs = new Map<string, CachedDbEntry>();

function initSchema(db: Database): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS kv_state (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS leads (
      id TEXT PRIMARY KEY,
      domain TEXT,
      contact_email TEXT,
      company TEXT NOT NULL,
      stage TEXT NOT NULL,
      icp_score INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      record_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_leads_domain ON leads(domain);
    CREATE INDEX IF NOT EXISTS idx_leads_email ON leads(contact_email);
    CREATE INDEX IF NOT EXISTS idx_leads_company_lower ON leads(lower(company));
    CREATE INDEX IF NOT EXISTS idx_leads_stage ON leads(lower(stage), icp_score DESC, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_leads_score ON leads(icp_score DESC, updated_at DESC);
    CREATE TABLE IF NOT EXISTS lead_suppressions (
      key_hash TEXT PRIMARY KEY,
      reason TEXT NOT NULL,
      suppressed_at TEXT NOT NULL,
      source TEXT
    );

    CREATE TABLE IF NOT EXISTS spend_ledger (
      id TEXT PRIMARY KEY,
      date TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      category TEXT NOT NULL,
      amount_usd REAL NOT NULL,
      tokens INTEGER,
      detail TEXT,
      timestamp TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_spend_date ON spend_ledger(date, timestamp ASC);

    CREATE TABLE IF NOT EXISTS company_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT UNIQUE NOT NULL,
      topic TEXT NOT NULL,
      producer TEXT NOT NULL,
      created_at TEXT NOT NULL,
      record_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_company_events_topic ON company_events(topic);

    CREATE TABLE IF NOT EXISTS dead_letter_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT UNIQUE NOT NULL,
      topic TEXT NOT NULL,
      producer TEXT NOT NULL,
      created_at TEXT NOT NULL,
      record_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ad_campaigns (
      id TEXT PRIMARY KEY,
      approval_id TEXT,
      platform TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      record_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ad_campaigns_approval ON ad_campaigns(approval_id);

    CREATE TABLE IF NOT EXISTS task_checkouts (
      project_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      execution_run_id TEXT NOT NULL,
      agent_id TEXT,
      checked_out_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, task_id)
    );

    CREATE TABLE IF NOT EXISTS dispatch_cooldowns (
      project_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      dispatched_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, task_id)
    );

    CREATE TABLE IF NOT EXISTS execution_receipts (
      approval_id TEXT PRIMARY KEY,
      action_type TEXT NOT NULL,
      mode TEXT NOT NULL,
      status TEXT NOT NULL,
      provider TEXT,
      integration TEXT,
      external_id TEXT,
      external_url TEXT,
      launch_pack_path TEXT,
      summary TEXT,
      error TEXT,
      executed_at TEXT NOT NULL,
      record_json TEXT NOT NULL
    );
  `);
}

function migrateLegacyJsonIfNeeded(db: Database, rootAbs: string): void {
  const alreadyRow = db
    .query<{ value_json: string }, [string]>("SELECT value_json FROM kv_state WHERE key = ?")
    .get("__legacy_migrated__");
  if (alreadyRow) return;

  const legacyPath = path.join(rootAbs, LEGACY_STATE_FILENAME);
  const now = new Date().toISOString();

  const tx = db.transaction(() => {
    if (fs.existsSync(legacyPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(legacyPath, "utf-8"));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const obj = parsed as Record<string, unknown>;

          // 1. Leads
          if (Array.isArray(obj.leads)) {
            const stmt = db.prepare(`
              INSERT OR REPLACE INTO leads (id, domain, contact_email, company, stage, icp_score, created_at, updated_at, record_json)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
            for (const raw of obj.leads) {
              if (!raw || typeof raw !== "object") continue;
              const rec = raw as Record<string, unknown>;
              const id = typeof rec.id === "string" && rec.id ? rec.id : `lead_${Math.random().toString(36).slice(2, 10)}`;
              stmt.run(
                id,
                typeof rec.domain === "string" ? rec.domain.toLowerCase() : null,
                typeof rec.contact_email === "string" ? rec.contact_email.toLowerCase() : null,
                typeof rec.company === "string" ? rec.company : "Unknown",
                typeof rec.stage === "string" ? rec.stage : "new",
                typeof rec.icp_score === "number" ? rec.icp_score : 50,
                typeof rec.created_at === "string" ? rec.created_at : now,
                typeof rec.updated_at === "string" ? rec.updated_at : now,
                JSON.stringify(rec)
              );
            }
          }

          // 2. Spend ledger
          if (Array.isArray(obj.spendLedger)) {
            const stmt = db.prepare(`
              INSERT OR IGNORE INTO spend_ledger (id, date, agent_id, category, amount_usd, tokens, detail, timestamp)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `);
            for (const raw of obj.spendLedger) {
              if (!raw || typeof raw !== "object") continue;
              const s = raw as Record<string, unknown>;
              if (typeof s.id !== "string" || typeof s.date !== "string") continue;
              stmt.run(
                s.id,
                s.date,
                typeof s.agent_id === "string" ? s.agent_id : "ops",
                typeof s.category === "string" ? s.category : "llm",
                typeof s.amount_usd === "number" ? s.amount_usd : 0,
                typeof s.tokens === "number" ? s.tokens : null,
                typeof s.detail === "string" ? s.detail : null,
                typeof s.timestamp === "string" ? s.timestamp : now
              );
            }
          }

          // 4. Company events & dead letters
          if (Array.isArray(obj.companyEvents)) {
            const stmt = db.prepare(`
              INSERT OR IGNORE INTO company_events (id, topic, producer, created_at, record_json)
              VALUES (?, ?, ?, ?, ?)
            `);
            for (const raw of obj.companyEvents) {
              if (!raw || typeof raw !== "object") continue;
              const ev = raw as Record<string, unknown>;
              if (typeof ev.id !== "string" || typeof ev.topic !== "string") continue;
              stmt.run(
                ev.id,
                ev.topic,
                typeof ev.producer === "string" ? ev.producer : "system",
                typeof ev.created_at === "string" ? ev.created_at : now,
                JSON.stringify(ev)
              );
            }
          }
          if (Array.isArray(obj.deadLetterEvents)) {
            const stmt = db.prepare(`
              INSERT OR IGNORE INTO dead_letter_events (id, topic, producer, created_at, record_json)
              VALUES (?, ?, ?, ?, ?)
            `);
            for (const raw of obj.deadLetterEvents) {
              if (!raw || typeof raw !== "object") continue;
              const ev = raw as Record<string, unknown>;
              if (typeof ev.id !== "string" || typeof ev.topic !== "string") continue;
              stmt.run(
                ev.id,
                ev.topic,
                typeof ev.producer === "string" ? ev.producer : "system",
                typeof ev.created_at === "string" ? ev.created_at : now,
                JSON.stringify(ev)
              );
            }
          }

          // 5. Ad campaigns
          if (Array.isArray(obj.adCampaigns)) {
            const stmt = db.prepare(`
              INSERT OR REPLACE INTO ad_campaigns (id, approval_id, platform, status, created_at, updated_at, record_json)
              VALUES (?, ?, ?, ?, ?, ?, ?)
            `);
            for (const raw of obj.adCampaigns) {
              if (!raw || typeof raw !== "object") continue;
              const c = raw as Record<string, unknown>;
              if (typeof c.id !== "string") continue;
              stmt.run(
                c.id,
                typeof c.approval_id === "string" ? c.approval_id : null,
                typeof c.platform === "string" ? c.platform : "meta_ads",
                typeof c.status === "string" ? c.status : "PAUSED",
                typeof c.created_at === "string" ? c.created_at : now,
                typeof c.updated_at === "string" ? c.updated_at : now,
                JSON.stringify(c)
              );
            }
          }

          // 6. Remaining KV keys (releaseState, tasksMeta, workspaceLease, custom keys)
          const reserved = new Set([
            "schema_version",
            "updated_at",
            "leads",
            "spendLedger",
            "companyEvents",
            "deadLetterEvents",
            "adCampaigns",
          ]);
          const kvStmt = db.prepare(`
            INSERT OR REPLACE INTO kv_state (key, value_json, updated_at)
            VALUES (?, ?, ?)
          `);
          for (const [k, v] of Object.entries(obj)) {
            if (reserved.has(k) || v === undefined) continue;
            kvStmt.run(k, JSON.stringify(v), now);
          }
        }
      } catch {}
    }

    db.prepare(`
      INSERT OR REPLACE INTO kv_state (key, value_json, updated_at)
      VALUES ('__legacy_migrated__', 'true', ?)
    `).run(now);
  });

  tx();
}

export function getCompanyStateDb(projectPath: string): Database {
  const rootAbs = path.resolve(projectPath);
  const dbPath = path.join(rootAbs, SQLITE_REL_PATH);
  const cached = openDbs.get(rootAbs);
  if (cached && fs.existsSync(cached.dbPath)) {
    return cached.db;
  }
  if (cached) {
    try {
      cached.db.close(false);
    } catch {}
    openDbs.delete(rootAbs);
  }

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath, { create: true });
  initSchema(db);
  migrateLegacyJsonIfNeeded(db, rootAbs);
  openDbs.set(rootAbs, { db, dbPath });
  return db;
}

export function closeCompanyStateDb(projectPath: string): void {
  const rootAbs = path.resolve(projectPath);
  const cached = openDbs.get(rootAbs);
  if (!cached) return;
  openDbs.delete(rootAbs);
  try {
    cached.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } catch {}
  try {
    cached.db.close(false);
  } catch {}
}

// ============================================================================
// KV State Helpers (releaseState, workspaceLease, tasksMeta, custom keys)
// ============================================================================

export function dbGetKv<T = unknown>(projectPath: string, key: string): T | undefined {
  const db = getCompanyStateDb(projectPath);
  const row = db
    .query<{ value_json: string }, [string]>("SELECT value_json FROM kv_state WHERE key = ?")
    .get(key);
  if (!row) return undefined;
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return undefined;
  }
}

export function dbSetKv(projectPath: string, key: string, value: unknown): void {
  const db = getCompanyStateDb(projectPath);
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO kv_state (key, value_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
  `).run(key, JSON.stringify(value), now);
}

export function dbListCustomKv(projectPath: string): Record<string, unknown> {
  const db = getCompanyStateDb(projectPath);
  const rows = db
    .query<{ key: string; value_json: string }, []>(
      "SELECT key, value_json FROM kv_state WHERE key != '__legacy_migrated__'"
    )
    .all();
  const out: Record<string, unknown> = {};
  for (const r of rows) {
    try {
      out[r.key] = JSON.parse(r.value_json);
    } catch {}
  }
  return out;
}

// ============================================================================
// Leads Table Operations
// ============================================================================

export function dbReadAllLeads<T>(projectPath: string): T[] {
  const db = getCompanyStateDb(projectPath);
  const rows = db
    .query<{ record_json: string }, []>(
      "SELECT record_json FROM leads ORDER BY icp_score DESC, updated_at DESC"
    )
    .all();
  const out: T[] = [];
  for (const r of rows) {
    try {
      out.push(JSON.parse(r.record_json) as T);
    } catch {}
  }
  return out;
}

export interface DbLeadRowShape {
  id: string;
  domain?: string | null;
  contact_email?: string | null;
  company: string;
  stage: string;
  icp_score: number;
  created_at: string;
  updated_at: string;
}

function parseLeadJsonRow<T>(row?: { record_json: string } | null): T | null {
  if (!row?.record_json) return null;
  try {
    return JSON.parse(row.record_json) as T;
  } catch {
    return null;
  }
}

function escapeSqlLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, "\\$&");
}

function findLeadInDb<T>(
  db: Database,
  criteria: {
    id?: string | null;
    email?: string | null;
    domain?: string | null;
    companyOnly?: string | null;
  }
): T | null {
  if (criteria.id) {
    const byId = parseLeadJsonRow<T>(
      db.query<{ record_json: string }, [string]>("SELECT record_json FROM leads WHERE id = ? LIMIT 1").get(
        criteria.id
      )
    );
    if (byId) return byId;
  }
  if (criteria.email) {
    const normEmail = criteria.email.trim().toLowerCase();
    if (normEmail) {
      const byEmail = parseLeadJsonRow<T>(
        db
          .query<{ record_json: string }, [string]>(
            "SELECT record_json FROM leads WHERE contact_email = ? LIMIT 1"
          )
          .get(normEmail)
      );
      if (byEmail) return byEmail;
    }
  }
  if (criteria.domain) {
    const normDomain = criteria.domain.trim().toLowerCase();
    if (normDomain) {
      const byDomain = parseLeadJsonRow<T>(
        db
          .query<{ record_json: string }, [string]>(
            "SELECT record_json FROM leads WHERE domain = ? LIMIT 1"
          )
          .get(normDomain)
      );
      if (byDomain) return byDomain;
    }
  }
  if (!criteria.email && !criteria.domain && criteria.companyOnly) {
    const normCompany = criteria.companyOnly.trim().toLowerCase();
    if (normCompany) {
      const byCompany = parseLeadJsonRow<T>(
        db
          .query<{ record_json: string }, [string]>(
            "SELECT record_json FROM leads WHERE lower(company) = ? LIMIT 1"
          )
          .get(normCompany)
      );
      if (byCompany) return byCompany;
    }
  }
  return null;
}

export function dbFindLeadByIdentity<T>(
  projectPath: string,
  criteria: {
    id?: string | null;
    email?: string | null;
    domain?: string | null;
    companyOnly?: string | null;
  }
): T | null {
  const db = getCompanyStateDb(projectPath);
  return findLeadInDb<T>(db, criteria);
}

export function dbQueryLeads<T>(
  projectPath: string,
  filters?: {
    stage?: string;
    minScore?: number;
    query?: string;
    includeDisqualified?: boolean;
    limit?: number;
  }
): T[] {
  const db = getCompanyStateDb(projectPath);
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  const stageFilter = filters?.stage?.trim().toLowerCase();
  if (stageFilter) {
    clauses.push("lower(stage) = ?");
    params.push(stageFilter);
  } else if (!filters?.includeDisqualified) {
    clauses.push("lower(stage) != 'disqualified'");
  }

  if (typeof filters?.minScore === "number" && Number.isFinite(filters.minScore)) {
    clauses.push("icp_score >= ?");
    params.push(filters.minScore);
  }

  const q = filters?.query?.trim().toLowerCase();
  if (q) {
    const likePat = `%${escapeSqlLikePattern(q)}%`;
    clauses.push(
      `(
        lower(company) LIKE ? ESCAPE '\\'
        OR lower(coalesce(domain, '')) LIKE ? ESCAPE '\\'
        OR lower(coalesce(contact_email, '')) LIKE ? ESCAPE '\\'
        OR lower(coalesce(json_extract(record_json, '$.contact_name'), '')) LIKE ? ESCAPE '\\'
        OR lower(coalesce(json_extract(record_json, '$.signal'), '')) LIKE ? ESCAPE '\\'
        OR lower(coalesce(json_extract(record_json, '$.notes'), '')) LIKE ? ESCAPE '\\'
      )`
    );
    params.push(likePat, likePat, likePat, likePat, likePat, likePat);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const limitSql =
    typeof filters?.limit === "number" && Number.isFinite(filters.limit) && filters.limit > 0
      ? `LIMIT ${Math.floor(filters.limit)}`
      : "";

  const rows = db
    .query<{ record_json: string }, Array<string | number>>(
      `SELECT record_json FROM leads ${whereSql} ORDER BY icp_score DESC, updated_at DESC ${limitSql}`
    )
    .all(...params);

  const out: T[] = [];
  for (const r of rows) {
    const parsed = parseLeadJsonRow<T>(r);
    if (parsed) out.push(parsed);
  }
  return out;
}

export function dbRunLeadsTransaction<T extends DbLeadRowShape, R>(
  projectPath: string,
  runner: (ops: {
    findByIdentity: (criteria: {
      id?: string | null;
      email?: string | null;
      domain?: string | null;
      companyOnly?: string | null;
    }) => T | null;
    upsertRow: (lead: T) => void;
    countTotal: () => number;
  }) => R
): R {
  const db = getCompanyStateDb(projectPath);
  const upsertStmt = db.prepare(`
    INSERT INTO leads (id, domain, contact_email, company, stage, icp_score, created_at, updated_at, record_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      domain = excluded.domain,
      contact_email = excluded.contact_email,
      company = excluded.company,
      stage = excluded.stage,
      icp_score = excluded.icp_score,
      updated_at = excluded.updated_at,
      record_json = excluded.record_json
  `);
  const countStmt = db.query<{ cnt: number }, []>("SELECT COUNT(*) AS cnt FROM leads");

  const tx = db.transaction(() =>
    runner({
      findByIdentity: (criteria) => findLeadInDb<T>(db, criteria),
      upsertRow: (lead) => {
        upsertStmt.run(
          lead.id,
          lead.domain ? lead.domain.toLowerCase() : null,
          lead.contact_email ? lead.contact_email.toLowerCase() : null,
          lead.company,
          lead.stage,
          lead.icp_score,
          lead.created_at,
          lead.updated_at,
          JSON.stringify(lead)
        );
      },
      countTotal: () => countStmt.get()?.cnt ?? 0,
    })
  );
  return tx();
}

export function dbUpdateSuppressedLeadStages<T extends DbLeadRowShape>(
  projectPath: string,
  params: {
    email?: string | null;
    domain?: string | null;
    nextStage: string;
    updatedAt: string;
  }
): number {
  const normEmail = params.email?.trim().toLowerCase() || null;
  const normDomain = !normEmail && params.domain ? params.domain.trim().toLowerCase() : null;
  if (!normEmail && !normDomain) return 0;

  const db = getCompanyStateDb(projectPath);
  const tx = db.transaction(() => {
    const matchingRows = normEmail
      ? db
          .query<{ id: string; record_json: string }, [string]>(
            "SELECT id, record_json FROM leads WHERE contact_email = ?"
          )
          .all(normEmail)
      : db
          .query<{ id: string; record_json: string }, [string]>(
            "SELECT id, record_json FROM leads WHERE domain = ?"
          )
          .all(normDomain!);

    if (matchingRows.length === 0) return 0;
    const updateStmt = db.prepare(
      "UPDATE leads SET stage = ?, updated_at = ?, record_json = ? WHERE id = ?"
    );
    let changed = 0;
    for (const row of matchingRows) {
      const parsed = parseLeadJsonRow<T>(row);
      if (!parsed) continue;
      const updatedRecord: T = {
        ...parsed,
        stage: params.nextStage,
        updated_at: params.updatedAt,
      };
      updateStmt.run(
        params.nextStage,
        params.updatedAt,
        JSON.stringify(updatedRecord),
        row.id
      );
      changed++;
    }
    return changed;
  });
  return tx();
}

export function dbReplaceLeadsSnapshot<T extends DbLeadRowShape>(
  projectPath: string,
  nextLeads: readonly T[]
): void {
  const db = getCompanyStateDb(projectPath);
  const upsertStmt = db.prepare(`
    INSERT INTO leads (id, domain, contact_email, company, stage, icp_score, created_at, updated_at, record_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      domain = excluded.domain,
      contact_email = excluded.contact_email,
      company = excluded.company,
      stage = excluded.stage,
      icp_score = excluded.icp_score,
      updated_at = excluded.updated_at,
      record_json = excluded.record_json
  `);
  const tx = db.transaction(() => {
    if (nextLeads.length === 0) {
      db.exec("DELETE FROM leads;");
      return;
    }
    const keepIds: string[] = [];
    for (const lead of nextLeads) {
      keepIds.push(lead.id);
      upsertStmt.run(
        lead.id,
        lead.domain ? lead.domain.toLowerCase() : null,
        lead.contact_email ? lead.contact_email.toLowerCase() : null,
        lead.company,
        lead.stage,
        lead.icp_score,
        lead.created_at,
        lead.updated_at,
        JSON.stringify(lead)
      );
    }
    const placeholders = keepIds.map(() => "?").join(", ");
    db.prepare(`DELETE FROM leads WHERE id NOT IN (${placeholders})`).run(...keepIds);
  });
  tx();
}

// ============================================================================
// Company Events & Dead Letters Operations
// ============================================================================

export function dbAppendCompanyEvent<T extends {
  id: string;
  topic: string;
  producer: string;
  created_at: string;
}>(
  projectPath: string,
  record: T,
  isDeadLetter: boolean,
  maxRetained = 200
): void {
  const db = getCompanyStateDb(projectPath);
  const table = isDeadLetter ? "dead_letter_events" : "company_events";
  const tx = db.transaction(() => {
    db.prepare(`
      INSERT OR REPLACE INTO ${table} (id, topic, producer, created_at, record_json)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.topic,
      record.producer,
      record.created_at,
      JSON.stringify(record)
    );
    db.prepare(`
      DELETE FROM ${table}
      WHERE seq NOT IN (
        SELECT seq FROM ${table} ORDER BY seq DESC LIMIT ?
      )
    `).run(maxRetained);
  });
  tx();
}

export function dbQueryCompanyEvents<T>(
  projectPath: string,
  options?: { topic?: string; limit?: number }
): { events: T[]; deadLetters: T[] } {
  const db = getCompanyStateDb(projectPath);
  const topicFilter = options?.topic?.trim().toLowerCase();
  const limit = Math.min(200, Math.max(1, options?.limit || 50));

  const readTable = (table: "company_events" | "dead_letter_events"): T[] => {
    const rows = topicFilter
      ? db
          .query<{ record_json: string }, [string, number]>(
            `SELECT record_json FROM ${table} WHERE lower(topic) = ? ORDER BY seq DESC LIMIT ?`
          )
          .all(topicFilter, limit)
      : db
          .query<{ record_json: string }, [number]>(
            `SELECT record_json FROM ${table} ORDER BY seq DESC LIMIT ?`
          )
          .all(limit);
    const out: T[] = [];
    for (const r of rows) {
      try {
        out.push(JSON.parse(r.record_json) as T);
      } catch {}
    }
    return out;
  };

  return {
    events: readTable("company_events"),
    deadLetters: readTable("dead_letter_events"),
  };
}

// ============================================================================
// Spend Ledger & Circuit Breakers Operations
// ============================================================================

export interface DbSpendRow {
  id: string;
  date: string;
  agent_id: string;
  category: string;
  amount_usd: number;
  tokens?: number;
  detail?: string;
  timestamp: string;
}


export function dbInsertSpendRow(
  projectPath: string,
  entry: DbSpendRow,
  maxRetained = 2000
): void {
  const db = getCompanyStateDb(projectPath);
  const tx = db.transaction(() => {
    db.prepare(`
      INSERT OR REPLACE INTO spend_ledger (id, date, agent_id, category, amount_usd, tokens, detail, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.id,
      entry.date,
      entry.agent_id,
      entry.category,
      entry.amount_usd,
      typeof entry.tokens === "number" ? entry.tokens : null,
      entry.detail ?? null,
      entry.timestamp
    );
    db.prepare(`
      DELETE FROM spend_ledger
      WHERE rowid NOT IN (
        SELECT rowid FROM spend_ledger ORDER BY timestamp DESC, rowid DESC LIMIT ?
      )
    `).run(maxRetained);
  });
  tx();
}

export function dbGetSpendRowsForDate(projectPath: string, date: string): DbSpendRow[] {
  const db = getCompanyStateDb(projectPath);
  const rows = db
    .query<{
      id: string;
      date: string;
      agent_id: string;
      category: string;
      amount_usd: number;
      tokens: number | null;
      detail: string | null;
      timestamp: string;
    }, [string]>("SELECT id, date, agent_id, category, amount_usd, tokens, detail, timestamp FROM spend_ledger WHERE date = ? ORDER BY timestamp ASC")
    .all(date);
  return rows.map((r) => ({
    id: r.id,
    date: r.date,
    agent_id: r.agent_id,
    category: r.category,
    amount_usd: r.amount_usd,
    ...(typeof r.tokens === "number" ? { tokens: r.tokens } : {}),
    ...(typeof r.detail === "string" ? { detail: r.detail } : {}),
    timestamp: r.timestamp,
  }));
}

export function dbGetAllSpendRows(projectPath: string): DbSpendRow[] {
  const db = getCompanyStateDb(projectPath);
  const rows = db
    .query<{
      id: string;
      date: string;
      agent_id: string;
      category: string;
      amount_usd: number;
      tokens: number | null;
      detail: string | null;
      timestamp: string;
    }, []>("SELECT id, date, agent_id, category, amount_usd, tokens, detail, timestamp FROM spend_ledger ORDER BY timestamp ASC")
    .all();
  return rows.map((r) => ({
    id: r.id,
    date: r.date,
    agent_id: r.agent_id,
    category: r.category,
    amount_usd: r.amount_usd,
    ...(typeof r.tokens === "number" ? { tokens: r.tokens } : {}),
    ...(typeof r.detail === "string" ? { detail: r.detail } : {}),
    timestamp: r.timestamp,
  }));
}

// ============================================================================
// Ad Campaigns Operations
// ============================================================================

export function dbListAllAdCampaigns<T>(projectPath: string): T[] {
  const db = getCompanyStateDb(projectPath);
  const rows = db
    .query<{ record_json: string }, []>(
      "SELECT record_json FROM ad_campaigns ORDER BY created_at ASC, rowid ASC"
    )
    .all();
  const out: T[] = [];
  for (const r of rows) {
    try {
      out.push(JSON.parse(r.record_json) as T);
    } catch {}
  }
  return out;
}

export function dbInsertAdCampaign<T extends {
  id: string;
  approval_id?: string;
  platform: string;
  status: string;
  created_at: string;
  updated_at: string;
}>(projectPath: string, record: T): void {
  const db = getCompanyStateDb(projectPath);
  db.prepare(`
    INSERT OR REPLACE INTO ad_campaigns (id, approval_id, platform, status, created_at, updated_at, record_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    record.id,
    record.approval_id ?? null,
    record.platform,
    record.status,
    record.created_at,
    record.updated_at,
    JSON.stringify(record)
  );
}

export function dbGetAdCampaignByKey<T>(
  projectPath: string,
  idOrApprovalId: string
): T | null {
  const key = idOrApprovalId.trim();
  if (!key) return null;
  const db = getCompanyStateDb(projectPath);
  const row = db
    .query<{ record_json: string }, [string, string]>(
      "SELECT record_json FROM ad_campaigns WHERE id = ? OR approval_id = ? ORDER BY created_at ASC, rowid ASC LIMIT 1"
    )
    .get(key, key);
  return parseLeadJsonRow<T>(row);
}

export function dbMutateAdCampaignByKey<T extends {
  id: string;
  approval_id?: string;
  platform: string;
  status: string;
  created_at: string;
  updated_at: string;
}, R>(
  projectPath: string,
  idOrApprovalId: string,
  mutator: (campaign: T) => { updatedCampaign: T; result: R }
): R | null {
  const key = idOrApprovalId.trim();
  if (!key) return null;
  const db = getCompanyStateDb(projectPath);
  const tx = db.transaction(() => {
    const row = db
      .query<{ record_json: string }, [string, string]>(
        "SELECT record_json FROM ad_campaigns WHERE id = ? OR approval_id = ? ORDER BY created_at ASC, rowid ASC LIMIT 1"
      )
      .get(key, key);
    const parsed = parseLeadJsonRow<T>(row);
    if (!parsed) return null;
    const { updatedCampaign, result } = mutator(parsed);
    db.prepare(`
      UPDATE ad_campaigns
      SET approval_id = ?, platform = ?, status = ?, updated_at = ?, record_json = ?
      WHERE id = ?
    `).run(
      updatedCampaign.approval_id ?? null,
      updatedCampaign.platform,
      updatedCampaign.status,
      updatedCampaign.updated_at,
      JSON.stringify(updatedCampaign),
      updatedCampaign.id
    );
    return result;
  });
  return tx();
}

// ============================================================================
// Persistent Task Execution Checkout Locks & Dispatch Cooldowns (Phase A-2)
// ============================================================================

export interface DbTaskCheckoutRecord {
  projectId: string;
  taskId: string;
  executionRunId: string;
  agentId?: string;
  checkedOutAt: number;
  expiresAt: number;
}

export function dbAcquireTaskCheckout(
  projectPath: string,
  params: {
    projectId: string;
    taskId: string;
    executionRunId: string;
    agentId?: string;
    ttlMs?: number;
    nowMs?: number;
  }
): { acquired: boolean; holder: DbTaskCheckoutRecord } {
  const db = getCompanyStateDb(projectPath);
  const now = typeof params.nowMs === "number" ? params.nowMs : Date.now();
  const ttlMs = typeof params.ttlMs === "number" && Number.isFinite(params.ttlMs)
    ? Math.max(250, Math.floor(params.ttlMs))
    : 15 * 60 * 1000;

  const tx = db.transaction(() => {
    // Evict expired leases so crashed runs automatically unlock
    db.prepare("DELETE FROM task_checkouts WHERE expires_at <= ?").run(now);

    const existing = db
      .query<{
        project_id: string;
        task_id: string;
        execution_run_id: string;
        agent_id: string | null;
        checked_out_at: number;
        expires_at: number;
      }, [string, string]>(
        "SELECT project_id, task_id, execution_run_id, agent_id, checked_out_at, expires_at FROM task_checkouts WHERE project_id = ? AND task_id = ?"
      )
      .get(params.projectId, params.taskId);

    if (existing && existing.execution_run_id !== params.executionRunId) {
      return {
        acquired: false,
        holder: {
          projectId: existing.project_id,
          taskId: existing.task_id,
          executionRunId: existing.execution_run_id,
          ...(existing.agent_id ? { agentId: existing.agent_id } : {}),
          checkedOutAt: existing.checked_out_at,
          expiresAt: existing.expires_at,
        },
      };
    }

    const checkedOutAt = existing ? existing.checked_out_at : now;
    const expiresAt = now + ttlMs;
    const agentId = params.agentId ?? existing?.agent_id ?? null;

    db.prepare(`
      INSERT INTO task_checkouts (project_id, task_id, execution_run_id, agent_id, checked_out_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id, task_id) DO UPDATE SET
        execution_run_id = excluded.execution_run_id,
        agent_id = excluded.agent_id,
        expires_at = excluded.expires_at
    `).run(
      params.projectId,
      params.taskId,
      params.executionRunId,
      agentId,
      checkedOutAt,
      expiresAt
    );

    return {
      acquired: true,
      holder: {
        projectId: params.projectId,
        taskId: params.taskId,
        executionRunId: params.executionRunId,
        ...(agentId ? { agentId } : {}),
        checkedOutAt,
        expiresAt,
      },
    };
  });

  return tx();
}

export function dbReleaseTaskCheckout(
  projectPath: string,
  projectId: string,
  taskId: string,
  executionRunId?: string
): boolean {
  const db = getCompanyStateDb(projectPath);
  const res = executionRunId
    ? db
        .prepare(
          "DELETE FROM task_checkouts WHERE project_id = ? AND task_id = ? AND execution_run_id = ?"
        )
        .run(projectId, taskId, executionRunId)
    : db
        .prepare("DELETE FROM task_checkouts WHERE project_id = ? AND task_id = ?")
        .run(projectId, taskId);
  return res.changes > 0;
}

export function dbClaimDispatchCooldown(
  projectPath: string,
  projectId: string,
  taskId: string,
  cooldownMs = 15_000,
  nowMs?: number
): boolean {
  const db = getCompanyStateDb(projectPath);
  const now = typeof nowMs === "number" ? nowMs : Date.now();
  const tx = db.transaction(() => {
    const row = db
      .query<{ dispatched_at: number }, [string, string]>(
        "SELECT dispatched_at FROM dispatch_cooldowns WHERE project_id = ? AND task_id = ?"
      )
      .get(projectId, taskId);
    if (row && now - row.dispatched_at < cooldownMs) {
      return false;
    }
    db.prepare(`
      INSERT INTO dispatch_cooldowns (project_id, task_id, dispatched_at)
      VALUES (?, ?, ?)
      ON CONFLICT(project_id, task_id) DO UPDATE SET dispatched_at = excluded.dispatched_at
    `).run(projectId, taskId, now);
    return true;
  });
  return tx();
}

export function dbReleaseDispatchCooldown(
  projectPath: string,
  projectId: string,
  taskId: string
): boolean {
  const db = getCompanyStateDb(projectPath);
  const res = db
    .prepare("DELETE FROM dispatch_cooldowns WHERE project_id = ? AND task_id = ?")
    .run(projectId, taskId);
  return res.changes > 0;
}

export function dbClearAllOpenTaskLocksAndCooldowns(): void {
  for (const entry of openDbs.values()) {
    try {
      entry.db.exec("DELETE FROM task_checkouts; DELETE FROM dispatch_cooldowns;");
    } catch {}
  }
}

// ============================================================================
// Permanent Privacy-Safe Do-Not-Contact Suppression Ledger (Phase A-3)
// ============================================================================

export function computeLeadSuppressionHash(rawKey: string): string {
  const normalized = rawKey.trim().toLowerCase().replace(/^https?:\/\/(?:www\.)?/, "").replace(/\/+$/, "");
  return "sha256:" + crypto.createHash("sha256").update(normalized, "utf8").digest("hex");
}

export function dbAddLeadSuppressions(
  projectPath: string,
  rawKeys: readonly string[],
  reason: string,
  source = "manual"
): { added: number; hashes: string[] } {
  const db = getCompanyStateDb(projectPath);
  const now = new Date().toISOString();
  const hashes: string[] = [];
  let added = 0;
  const tx = db.transaction(() => {
    const stmt = db.prepare(`
      INSERT INTO lead_suppressions (key_hash, reason, suppressed_at, source)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(key_hash) DO UPDATE SET
        reason = excluded.reason,
        suppressed_at = excluded.suppressed_at,
        source = excluded.source
    `);
    for (const raw of rawKeys) {
      const trimmed = typeof raw === "string" ? raw.trim() : "";
      if (!trimmed) continue;
      const hash = computeLeadSuppressionHash(trimmed);
      hashes.push(hash);
      const res = stmt.run(hash, reason || "do_not_contact", now, source);
      if (res.changes > 0) added++;
    }
  });
  tx();
  return { added, hashes };
}

export function dbFilterSuppressedKeyHashes(
  projectPath: string,
  candidateHashes: readonly string[]
): Set<string> {
  const unique = [...new Set(candidateHashes.filter(Boolean))];
  if (unique.length === 0) return new Set();
  const db = getCompanyStateDb(projectPath);
  const matched = new Set<string>();
  const chunkSize = 400;
  for (let i = 0; i < unique.length; i += chunkSize) {
    const slice = unique.slice(i, i + chunkSize);
    const placeholders = slice.map(() => "?").join(", ");
    const rows = db
      .query<{ key_hash: string }, string[]>(
        `SELECT key_hash FROM lead_suppressions WHERE key_hash IN (${placeholders})`
      )
      .all(...slice);
    for (const r of rows) {
      matched.add(r.key_hash);
    }
  }
  return matched;
}

// ============================================================================
// Deterministic Approval Execution Receipts (Step 3 / WS-6)
// ============================================================================

export interface ExecutionReceiptRecord {
  approval_id: string;
  action_type: string;
  mode: "live" | "draft_only";
  status: "executed_live" | "dispatched_connected" | "approved_ready_to_export" | "execution_failed";
  provider?: string | null;
  integration?: string | null;
  external_id?: string | null;
  external_url?: string | null;
  launch_pack_path?: string | null;
  summary: string;
  error?: string | null;
  executed_at: string;
}

export function dbUpsertExecutionReceipt(
  projectPath: string,
  receipt: ExecutionReceiptRecord
): ExecutionReceiptRecord {
  const db = getCompanyStateDb(projectPath);
  db.prepare(`
    INSERT INTO execution_receipts (
      approval_id, action_type, mode, status, provider, integration,
      external_id, external_url, launch_pack_path, summary, error, executed_at, record_json
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(approval_id) DO UPDATE SET
      action_type = excluded.action_type,
      mode = excluded.mode,
      status = excluded.status,
      provider = excluded.provider,
      integration = excluded.integration,
      external_id = excluded.external_id,
      external_url = excluded.external_url,
      launch_pack_path = excluded.launch_pack_path,
      summary = excluded.summary,
      error = excluded.error,
      executed_at = excluded.executed_at,
      record_json = excluded.record_json
  `).run(
    receipt.approval_id,
    receipt.action_type,
    receipt.mode,
    receipt.status,
    receipt.provider ?? null,
    receipt.integration ?? null,
    receipt.external_id ?? null,
    receipt.external_url ?? null,
    receipt.launch_pack_path ?? null,
    receipt.summary,
    receipt.error ?? null,
    receipt.executed_at,
    JSON.stringify(receipt)
  );
  return receipt;
}

export function dbGetExecutionReceipt(
  projectPath: string,
  approvalId: string
): ExecutionReceiptRecord | null {
  if (!approvalId) return null;
  const db = getCompanyStateDb(projectPath);
  const row = db
    .query<{ record_json: string }, [string]>(
      "SELECT record_json FROM execution_receipts WHERE approval_id = ?"
    )
    .get(approvalId);
  if (!row) return null;
  try {
    return JSON.parse(row.record_json) as ExecutionReceiptRecord;
  } catch {
    return null;
  }
}

export function dbListExecutionReceipts(projectPath: string): ExecutionReceiptRecord[] {
  const db = getCompanyStateDb(projectPath);
  const rows = db
    .query<{ record_json: string }, []>(
      "SELECT record_json FROM execution_receipts ORDER BY executed_at DESC, rowid DESC"
    )
    .all();
  const out: ExecutionReceiptRecord[] = [];
  for (const r of rows) {
    try {
      out.push(JSON.parse(r.record_json) as ExecutionReceiptRecord);
    } catch {}
  }
  return out;
}
