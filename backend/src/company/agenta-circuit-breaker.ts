import * as fs from "node:fs/promises";
import * as path from "node:path";

export type CircuitBreakerState = "closed" | "open" | "half_open";

export interface AgentaCircuitBreakerOptions {
  cooldownMs?: number;
  now?: () => number;
}

interface OriginCircuitEntry {
  state: "closed" | "open" | "half_open";
  openedAt: number;
}

export function isUpstreamGatewayFailureStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

function normalizeOriginKey(apiUrl: string): string {
  return apiUrl.trim().replace(/\/+$/, "").toLowerCase();
}

export class AgentaUpstreamCircuitBreaker {
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private readonly origins = new Map<string, OriginCircuitEntry>();

  constructor(options: AgentaCircuitBreakerOptions = {}) {
    this.cooldownMs = options.cooldownMs ?? 8_000;
    this.now = options.now ?? (() => Date.now());
  }

  getState(apiUrl: string): CircuitBreakerState {
    const key = normalizeOriginKey(apiUrl);
    const entry = this.origins.get(key);
    if (!entry || entry.state === "closed") return "closed";
    if (entry.state === "open" && this.now() - entry.openedAt >= this.cooldownMs) {
      entry.state = "half_open";
    }
    return entry.state;
  }

  canAttempt(apiUrl: string): boolean {
    return this.getState(apiUrl) !== "open";
  }

  recordStatus(apiUrl: string, status: number): void {
    const key = normalizeOriginKey(apiUrl);
    if (isUpstreamGatewayFailureStatus(status)) {
      this.origins.set(key, { state: "open", openedAt: this.now() });
      return;
    }
    this.origins.delete(key);
  }

  recordNetworkFailure(apiUrl: string): void {
    const key = normalizeOriginKey(apiUrl);
    this.origins.set(key, { state: "open", openedAt: this.now() });
  }

  resetAll(): void {
    this.origins.clear();
  }
}

export interface BlackboardCachedSnapshot {
  updatedAt: number;
  tasks?: unknown[];
  approvals?: unknown[];
  artifacts?: unknown[];
  briefing?: Record<string, unknown>;
}

const SNAPSHOT_REL_PATH = path.join(".80degrees", "blackboard-cache.json");

export class BlackboardOfflineSnapshotStore {
  private readonly mem = new Map<string, BlackboardCachedSnapshot>();

  private keyFor(projectPath: string): string {
    return path.resolve(projectPath);
  }

  evictProject(projectPath: string): void {
    this.mem.delete(this.keyFor(projectPath));
  }

  async recordSuccess(
    projectPath: string,
    subPath: string,
    payload: Record<string, unknown>
  ): Promise<void> {
    const key = this.keyFor(projectPath);
    const prev = (await this.load(projectPath)) ?? { updatedAt: Date.now() };
    const next: BlackboardCachedSnapshot = {
      ...prev,
      updatedAt: Date.now(),
    };

    if (subPath.startsWith("/tasks") && Array.isArray(payload.tasks)) {
      const hasStatusFilter = subPath.includes("status=");
      if (!hasStatusFilter) {
        next.tasks = payload.tasks;
      }
    } else if (subPath.startsWith("/approvals") && Array.isArray(payload.approvals)) {
      next.approvals = payload.approvals;
    } else if (subPath.startsWith("/artifacts") && Array.isArray(payload.artifacts)) {
      const hasTypeFilter = subPath.includes("type=");
      if (!hasTypeFilter) {
        next.artifacts = payload.artifacts;
      }
    } else if (subPath.startsWith("/briefing")) {
      next.briefing = payload;
    } else {
      return;
    }

    this.mem.set(key, next);
    try {
      const fileAbs = path.join(projectPath, SNAPSHOT_REL_PATH);
      await fs.mkdir(path.dirname(fileAbs), { recursive: true });
      await fs.writeFile(fileAbs, JSON.stringify(next), "utf-8");
    } catch {}
  }

  async load(projectPath: string): Promise<BlackboardCachedSnapshot | null> {
    const key = this.keyFor(projectPath);
    const inMem = this.mem.get(key);
    if (inMem) return inMem;
    try {
      const fileAbs = path.join(projectPath, SNAPSHOT_REL_PATH);
      const raw = await fs.readFile(fileAbs, "utf-8");
      const parsed = JSON.parse(raw) as BlackboardCachedSnapshot;
      if (parsed && typeof parsed === "object") {
        this.mem.set(key, parsed);
        return parsed;
      }
    } catch {}
    return null;
  }

  async buildOfflineGetResponse(
    projectPath: string,
    subPath: string,
    roster: unknown[]
  ): Promise<{ status: number; data: Record<string, unknown> } | null> {
    const snap = await this.load(projectPath);

    if (subPath.startsWith("/tasks")) {
      const tasks = Array.isArray(snap?.tasks) ? snap.tasks : [];
      return {
        status: 200,
        data: {
          offline: true,
          count: tasks.length,
          tasks,
          agents: roster,
        },
      };
    }

    if (subPath.startsWith("/approvals")) {
      const approvals = Array.isArray(snap?.approvals) ? snap.approvals : [];
      return {
        status: 200,
        data: {
          offline: true,
          count: approvals.length,
          approvals,
        },
      };
    }

    if (subPath.startsWith("/artifacts")) {
      const artifacts = Array.isArray(snap?.artifacts) ? snap.artifacts : [];
      return {
        status: 200,
        data: {
          offline: true,
          count: artifacts.length,
          artifacts,
        },
      };
    }

    if (subPath.startsWith("/briefing")) {
      const baseBriefing =
        snap?.briefing && typeof snap.briefing === "object" ? snap.briefing : null;
      if (baseBriefing) {
        return {
          status: 200,
          data: {
            ...baseBriefing,
            offline: true,
            agents: roster,
          },
        };
      }
      return {
        status: 200,
        data: {
          offline: true,
          summary: "Local workspace ready (Agenta runtime offline).",
          metrics: {
            total_tasks: 0,
            backlog: 0,
            in_progress: 0,
            review: 0,
            done: 0,
            blocked: 0,
            pending_approvals: 0,
            total_artifacts: 0,
          },
          pending_approvals: [],
          active_tasks: [],
          blocked_tasks: [],
          recent_artifacts: [],
          agents: roster,
        },
      };
    }

    return null;
  }
}

export const agentaUpstreamCircuitBreaker = new AgentaUpstreamCircuitBreaker();
export const blackboardOfflineSnapshots = new BlackboardOfflineSnapshotStore();
