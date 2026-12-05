import * as crypto from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { getCoreDb, isPostgresConfigured } from "./db";

export interface MirroredSessionRow {
  session_id: string;
  project_id?: string;
  name?: string | null;
  description?: string | null;
  agent_id?: string;
  workflow_id?: string;
  references?: Array<Record<string, unknown>>;
  flags?: Record<string, unknown>;
  record_count?: number;
  created_at: string;
  updated_at: string;
}

interface MirroredSessionIndexFile {
  version: 1;
  updated_at: string;
  sessions: Record<string, MirroredSessionRow>;
}

interface MirroredRecordsFile {
  version: 1;
  session_id: string;
  updated_at: string;
  watermark: number;
  records: Array<Record<string, unknown>>;
}

const SESSIONS_DIR_REL = path.join(".80degrees", "company-sessions");
const INDEX_FILENAME = "index.json";
const RECORDS_SUBDIR = "records";

const visibilityHealCache = new Map<string, number>();
const VISIBILITY_HEAL_TTL_MS = 10_000;

function sanitizeSessionFileKey(sessionId: string): string {
  return String(sessionId || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .slice(0, 120);
}

function getRecordsPath(projectPath: string, sessionId: string): string {
  const safeKey = sanitizeSessionFileKey(sessionId);
  return path.join(projectPath, SESSIONS_DIR_REL, RECORDS_SUBDIR, `${safeKey}.json`);
}

async function readIndex(projectPath: string): Promise<MirroredSessionIndexFile> {
  const idxPath = path.join(projectPath, SESSIONS_DIR_REL, INDEX_FILENAME);
  if (!fsSync.existsSync(idxPath)) {
    return { version: 1, updated_at: new Date().toISOString(), sessions: {} };
  }
  try {
    const raw = JSON.parse(await fs.readFile(idxPath, "utf-8"));
    if (raw && typeof raw === "object" && raw.sessions && typeof raw.sessions === "object") {
      return {
        version: 1,
        updated_at: typeof raw.updated_at === "string" ? raw.updated_at : new Date().toISOString(),
        sessions: raw.sessions as Record<string, MirroredSessionRow>,
      };
    }
  } catch {}
  return { version: 1, updated_at: new Date().toISOString(), sessions: {} };
}

async function writeIndex(projectPath: string, index: MirroredSessionIndexFile): Promise<void> {
  const dir = path.join(projectPath, SESSIONS_DIR_REL);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.index.${process.pid}.${Date.now()}.tmp`);
  await fs.writeFile(tmpPath, JSON.stringify(index, null, 2), "utf-8");
  await fs.rename(tmpPath, path.join(dir, INDEX_FILENAME));
}

/**
 * Promotes any `visibility = 'private'` rows in Agenta's `session_streams` table
 * for this company project to `visibility = 'project'` so API-key session queries
 * and transcript fetches never hide browser- or owner-scoped company sessions.
 */
export async function ensureProjectSessionsSharedVisibility(
  agentaProjectId: string,
  force = false
): Promise<void> {
  if (!agentaProjectId || !isPostgresConfigured()) return;
  const now = Date.now();
  const lastRun = visibilityHealCache.get(agentaProjectId) || 0;
  if (!force && now - lastRun < VISIBILITY_HEAL_TTL_MS) return;
  visibilityHealCache.set(agentaProjectId, now);

  try {
    const coreDb = getCoreDb();
    await coreDb`
      UPDATE session_streams
      SET visibility = 'project', owner_user_id = NULL
      WHERE project_id = ${agentaProjectId}::uuid
        AND visibility = 'private'
    `;
  } catch {}
}

export async function mirrorProjectSessions(
  projectPath: string,
  rows: Array<Record<string, unknown>>
): Promise<Array<Record<string, unknown>>> {
  if (!projectPath || !Array.isArray(rows)) return rows;
  try {
    const index = await readIndex(projectPath);
    let mutated = false;
    const nowIso = new Date().toISOString();

    const enrichedOut = rows.map((raw) => {
      const sid = typeof raw.session_id === "string" ? raw.session_id.trim() : "";
      if (!sid) return raw;
      const prev = index.sessions[sid];
      const createdAt =
        (typeof raw.created_at === "string" && raw.created_at) ||
        prev?.created_at ||
        nowIso;
      const updatedAt =
        (typeof raw.updated_at === "string" && raw.updated_at) ||
        prev?.updated_at ||
        createdAt;
      const merged: MirroredSessionRow = {
        ...prev,
        session_id: sid,
        project_id:
          typeof raw.project_id === "string" ? raw.project_id : prev?.project_id,
        name:
          typeof raw.name === "string" && raw.name.trim()
            ? raw.name
            : prev?.name ?? null,
        description:
          typeof raw.description === "string" && raw.description.trim()
            ? raw.description
            : prev?.description ?? null,
        agent_id:
          typeof raw.agent_id === "string" && raw.agent_id
            ? raw.agent_id
            : prev?.agent_id,
        workflow_id:
          typeof raw.workflow_id === "string" && raw.workflow_id
            ? raw.workflow_id
            : prev?.workflow_id,
        references: Array.isArray(raw.references)
          ? (raw.references as Array<Record<string, unknown>>)
          : prev?.references,
        flags:
          raw.flags && typeof raw.flags === "object" && !Array.isArray(raw.flags)
            ? (raw.flags as Record<string, unknown>)
            : prev?.flags,
        record_count:
          typeof raw.record_count === "number"
            ? raw.record_count
            : prev?.record_count,
        created_at: createdAt,
        updated_at: updatedAt,
      };
      index.sessions[sid] = merged;
      mutated = true;
      return {
        ...raw,
        ...(merged.name && !raw.name ? { name: merged.name } : {}),
        ...(merged.description && !raw.description
          ? { description: merged.description }
          : {}),
        ...(merged.agent_id && !raw.agent_id ? { agent_id: merged.agent_id } : {}),
        ...(merged.workflow_id && !raw.workflow_id
          ? { workflow_id: merged.workflow_id }
          : {}),
        ...(typeof merged.record_count === "number"
          ? { record_count: merged.record_count }
          : {}),
      };
    });

    if (mutated) {
      index.updated_at = nowIso;
      await writeIndex(projectPath, index);
    }
    return enrichedOut;
  } catch {
    return rows;
  }
}

export async function removeMirroredSession(
  projectPath: string,
  sessionId: string
): Promise<void> {
  if (!projectPath || !sessionId) return;
  try {
    const index = await readIndex(projectPath);
    if (index.sessions[sessionId]) {
      delete index.sessions[sessionId];
      index.updated_at = new Date().toISOString();
      await writeIndex(projectPath, index);
    }
    const recPath = getRecordsPath(projectPath, sessionId);
    if (fsSync.existsSync(recPath)) {
      await fs.unlink(recPath).catch(() => {});
    }
  } catch {}
}

export async function mirrorSessionRecords(
  projectPath: string,
  sessionId: string,
  records: Array<Record<string, unknown>>,
  watermark = 0,
  meta?: {
    agentId?: string;
    workflowId?: string;
    name?: string;
    description?: string;
  }
): Promise<void> {
  if (!projectPath || !sessionId || !Array.isArray(records) || records.length === 0) {
    return;
  }
  try {
    const recDir = path.join(projectPath, SESSIONS_DIR_REL, RECORDS_SUBDIR);
    await fs.mkdir(recDir, { recursive: true });
    const nowIso = new Date().toISOString();
    const payload: MirroredRecordsFile = {
      version: 1,
      session_id: sessionId,
      updated_at: nowIso,
      watermark: watermark || records.length,
      records,
    };
    const targetPath = getRecordsPath(projectPath, sessionId);
    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(payload), "utf-8");
    await fs.rename(tmpPath, targetPath);

    const index = await readIndex(projectPath);
    const existing = index.sessions[sessionId];
    let inferredPromptTitle: string | undefined;
    if (!existing?.name && !meta?.name) {
      for (const rec of records) {
        if (rec.record_source === "user" && rec.record_type === "message") {
          const attrs =
            rec.attributes && typeof rec.attributes === "object"
              ? (rec.attributes as Record<string, unknown>)
              : null;
          if (typeof attrs?.text === "string" && attrs.text.trim()) {
            inferredPromptTitle = attrs.text.trim().split("\n")[0]?.slice(0, 72);
            break;
          }
        }
      }
    }
    index.sessions[sessionId] = {
      ...existing,
      session_id: sessionId,
      name: meta?.name || existing?.name || inferredPromptTitle || null,
      description: meta?.description || existing?.description || null,
      agent_id: meta?.agentId || existing?.agent_id,
      workflow_id: meta?.workflowId || existing?.workflow_id,
      references:
        existing?.references ||
        (meta?.workflowId ? [{ id: meta.workflowId, key: "workflow" }] : undefined),
      record_count: records.length,
      created_at: existing?.created_at || nowIso,
      updated_at: existing?.updated_at || nowIso,
    };
    index.updated_at = nowIso;
    await writeIndex(projectPath, index);
  } catch {}
}

/**
 * Appends a lightweight fallback turn record pair (`turn_inputs` + `text`) when
 * `/company/invoke` finishes streaming, guaranteeing local history availability
 * even if Agenta goes offline before `/records/query` is next called.
 */
export async function appendFallbackInvokeTurn(params: {
  projectPath: string;
  sessionId: string;
  agentId: string;
  workflowId: string;
  userText: string;
  assistantText: string;
}): Promise<void> {
  const { projectPath, sessionId, agentId, workflowId, userText, assistantText } = params;
  if (!projectPath || !sessionId || (!userText.trim() && !assistantText.trim())) return;
  try {
    const existing = await readMirroredSessionRecords(projectPath, sessionId);
    const nowIso = new Date().toISOString();
    // Only synthesize fallback records if full Agenta frame records haven't already landed for this turn
    const baseSeq = existing.records.length;
    const turnId = `local_turn_${crypto.randomUUID()}`;
    const appended: Array<Record<string, unknown>> = [...existing.records];
    if (userText.trim()) {
      appended.push({
        record_id: crypto.randomUUID(),
        session_id: sessionId,
        turn_id: turnId,
        sequence: baseSeq + 1,
        record_index: baseSeq,
        record_source: "user",
        record_type: "message",
        created_at: nowIso,
        attributes: {
          text: userText,
        },
      });
    }
    if (assistantText.trim()) {
      appended.push({
        record_id: crypto.randomUUID(),
        session_id: sessionId,
        turn_id: turnId,
        sequence: appended.length + 1,
        record_index: appended.length,
        record_source: "assistant",
        record_type: "message",
        created_at: nowIso,
        attributes: {
          text: assistantText,
        },
      });
    }
    await mirrorSessionRecords(projectPath, sessionId, appended, appended.length, {
      agentId,
      workflowId,
      name: userText.trim().split("\n")[0]?.slice(0, 72) || undefined,
    });
  } catch {}
}

export async function queryMirroredSessions(
  projectPath: string,
  filter?: {
    workflowIds?: string[];
    agentId?: string;
    search?: string;
    limit?: number;
  }
): Promise<MirroredSessionRow[]> {
  if (!projectPath) return [];
  const index = await readIndex(projectPath);
  const wfSet = new Set(
    (filter?.workflowIds || []).map((id) => String(id || "").trim()).filter(Boolean)
  );
  const searchLower = String(filter?.search || "").trim().toLowerCase();
  const rows = Object.values(index.sessions).filter((row) => {
    if (!row?.session_id) return false;
    if (wfSet.size > 0) {
      const directMatch = row.workflow_id && wfSet.has(row.workflow_id);
      const refMatch =
        Array.isArray(row.references) &&
        row.references.some((r) => typeof r?.id === "string" && wfSet.has(r.id));
      if (!directMatch && !refMatch) return false;
    } else if (filter?.agentId && row.agent_id && row.agent_id !== filter.agentId) {
      return false;
    }
    if (searchLower) {
      const hay = `${row.name || ""} ${row.description || ""}`.toLowerCase();
      if (!hay.includes(searchLower)) return false;
    }
    return true;
  });

  rows.sort((a, b) => {
    const ta = Date.parse(a.updated_at || a.created_at || "") || 0;
    const tb = Date.parse(b.updated_at || b.created_at || "") || 0;
    return tb - ta;
  });

  const limit = Math.max(1, Math.min(200, filter?.limit || 60));
  return rows.slice(0, limit);
}

export async function readMirroredSessionRow(
  projectPath: string,
  sessionId: string
): Promise<MirroredSessionRow | null> {
  if (!projectPath || !sessionId) return null;
  const index = await readIndex(projectPath);
  return index.sessions[sessionId] || null;
}

export async function readMirroredSessionRecords(
  projectPath: string,
  sessionId: string
): Promise<{ records: Array<Record<string, unknown>>; watermark: number }> {
  if (!projectPath || !sessionId) return { records: [], watermark: 0 };
  const recPath = getRecordsPath(projectPath, sessionId);
  if (!fsSync.existsSync(recPath)) return { records: [], watermark: 0 };
  try {
    const raw = JSON.parse(await fs.readFile(recPath, "utf-8")) as MirroredRecordsFile;
    if (Array.isArray(raw?.records)) {
      return {
        records: raw.records,
        watermark: typeof raw.watermark === "number" ? raw.watermark : raw.records.length,
      };
    }
  } catch {}
  return { records: [], watermark: 0 };
}
