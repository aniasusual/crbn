import * as crypto from "node:crypto";
import type { WorkspaceToolContentBlock } from "./local-workspace-executor";

export type WorkspaceJobStatus = "running" | "succeeded" | "failed" | "cancelled";

export interface WorkspaceJobOutcome {
  ok: boolean;
  isError?: boolean;
  content: WorkspaceToolContentBlock[];
  details?: Record<string, unknown>;
}

export interface WorkspaceJobSnapshot {
  jobId: string;
  projectName: string;
  tool: string;
  status: WorkspaceJobStatus;
  elapsedMs: number;
  result?: WorkspaceJobOutcome;
}

export interface StartWorkspaceJobInput {
  projectName: string;
  tool: string;
  idempotencyKey?: string;
  waitMs?: number;
  run: (signal: AbortSignal) => Promise<WorkspaceJobOutcome>;
}

interface InternalWorkspaceJob {
  jobId: string;
  projectName: string;
  tool: string;
  idempotencyKey?: string;
  status: WorkspaceJobStatus;
  createdAt: number;
  settledAt?: number;
  abortController: AbortController;
  result?: WorkspaceJobOutcome;
  settledPromise: Promise<void>;
  resolveSettled: () => void;
}

const DEFAULT_WAIT_MS = 2_500;
const COMPLETED_JOB_TTL_MS = 15 * 60_000;

function waitWithDeadline(settled: Promise<void>, waitMs: number): Promise<void> {
  if (waitMs <= 0) return Promise.resolve();
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, waitMs);
  if (typeof timer.unref === "function") {
    timer.unref();
  }
  void settled.finally(() => {
    clearTimeout(timer);
    resolve();
  });
  return promise;
}

function toSnapshot(job: InternalWorkspaceJob): WorkspaceJobSnapshot {
  const endTs = job.settledAt ?? Date.now();
  return {
    jobId: job.jobId,
    projectName: job.projectName,
    tool: job.tool,
    status: job.status,
    elapsedMs: Math.max(0, endTs - job.createdAt),
    ...(job.result ? { result: job.result } : {}),
  };
}

/**
 * Coordinates non-blocking execution of long-running workspace/media jobs (`crbn_demo`,
 * `crbn_media`, `bash`) so individual HTTP or WebSocket frames complete in short `<3s`
 * ticks instead of holding silent multi-minute connections across proxies.
 */
export class WorkspaceJobRegistry {
  private readonly jobs = new Map<string, InternalWorkspaceJob>();
  private readonly idempotencyIndex = new Map<string, string>();

  private sweepExpired(): void {
    const now = Date.now();
    for (const [jobId, job] of this.jobs.entries()) {
      if (job.status !== "running" && job.settledAt && now - job.settledAt > COMPLETED_JOB_TTL_MS) {
        this.jobs.delete(jobId);
        if (job.idempotencyKey && this.idempotencyIndex.get(job.idempotencyKey) === jobId) {
          this.idempotencyIndex.delete(job.idempotencyKey);
        }
      }
    }
  }

  async startOrAttach(input: StartWorkspaceJobInput): Promise<WorkspaceJobSnapshot> {
    this.sweepExpired();

    const idemKey = input.idempotencyKey?.trim() || undefined;
    if (idemKey) {
      const existingId = this.idempotencyIndex.get(idemKey);
      if (existingId) {
        const existingJob = this.jobs.get(existingId);
        if (existingJob) {
          await waitWithDeadline(
            existingJob.settledPromise,
            input.waitMs ?? DEFAULT_WAIT_MS
          );
          return toSnapshot(existingJob);
        }
      }
    }

    const jobId = `job_${crypto.randomUUID().replace(/-/g, "")}`;
    const abortController = new AbortController();
    const { promise: settledPromise, resolve: resolveSettled } =
      Promise.withResolvers<void>();

    const job: InternalWorkspaceJob = {
      jobId,
      projectName: input.projectName,
      tool: input.tool,
      idempotencyKey: idemKey,
      status: "running",
      createdAt: Date.now(),
      abortController,
      settledPromise,
      resolveSettled,
    };

    this.jobs.set(jobId, job);
    if (idemKey) {
      this.idempotencyIndex.set(idemKey, jobId);
    }

    void (async () => {
      try {
        const outcome = await input.run(abortController.signal);
        if (job.status === "running") {
          job.result = outcome;
          job.status = outcome.ok && !outcome.isError ? "succeeded" : "failed";
          job.settledAt = Date.now();
        }
      } catch (err) {
        if (job.status === "running") {
          const msg = err instanceof Error ? err.message : String(err);
          job.result = {
            ok: false,
            isError: true,
            content: [{ type: "text", text: msg }],
          };
          job.status = abortController.signal.aborted ? "cancelled" : "failed";
          job.settledAt = Date.now();
        }
      } finally {
        job.resolveSettled();
      }
    })();

    await waitWithDeadline(job.settledPromise, input.waitMs ?? DEFAULT_WAIT_MS);
    return toSnapshot(job);
  }

  async poll(jobId: string, waitMs = DEFAULT_WAIT_MS): Promise<WorkspaceJobSnapshot | undefined> {
    this.sweepExpired();
    const job = this.jobs.get(jobId);
    if (!job) return undefined;
    if (job.status === "running") {
      await waitWithDeadline(job.settledPromise, waitMs);
    }
    return toSnapshot(job);
  }

  cancel(jobIdOrIdempotencyKey: string): boolean {
    const key = jobIdOrIdempotencyKey.trim();
    const resolvedId = this.jobs.has(key) ? key : this.idempotencyIndex.get(key);
    const job = resolvedId ? this.jobs.get(resolvedId) : undefined;
    if (!job) return false;
    if (job.status !== "running") return false;
    job.status = "cancelled";
    job.settledAt = Date.now();
    job.result = {
      ok: false,
      isError: true,
      content: [{ type: "text", text: `Workspace job '${job.tool}' was cancelled.` }],
    };
    try {
      job.abortController.abort();
    } catch {}
    job.resolveSettled();
    return true;
  }

  get(jobId: string): WorkspaceJobSnapshot | undefined {
    const job = this.jobs.get(jobId);
    return job ? toSnapshot(job) : undefined;
  }

  async awaitRunningJobs(maxWaitMs = 15_000, excludeTool = "blackboard"): Promise<void> {
    const pending: Promise<void>[] = [];
    for (const job of this.jobs.values()) {
      if (job.status === "running" && job.tool !== excludeTool) {
        pending.push(job.settledPromise);
      }
    }
    if (pending.length === 0) return;
    await waitWithDeadline(
      Promise.allSettled(pending).then(() => {}),
      maxWaitMs
    );
  }
}

export const workspaceJobRegistry = new WorkspaceJobRegistry();
