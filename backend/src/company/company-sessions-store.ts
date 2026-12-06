import { getCoreDb, isPostgresConfigured } from "./db";

const visibilityHealCache = new Map<string, number>();
const VISIBILITY_HEAL_TTL_MS = 10_000;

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
  } catch (err) {
    // Best-effort visibility promotion when Agenta Postgres schema is reachable
    if (force) {
      visibilityHealCache.delete(agentaProjectId);
    }
    void err;
  }
}
