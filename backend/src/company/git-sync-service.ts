import * as path from "node:path";
import * as fsSync from "node:fs";
import { getAugmentedEnv } from "../runtime-env";
import { CheckpointManager } from "../checkpoint-manager";
import { dbGetKv, dbSetKv } from "./company-state-db";
import { isCompanyTestIsolationEnabled } from "./company-runtime-config";

export const DEFAULT_WORKSPACE_LEASE_TTL_MS = 30_000;

export interface WorkspaceLeaseRecord {
  holder: string;
  renewed_at: string;
  expires_at: string;
  active: boolean;
}

export interface CloudCompanyBranchInfo {
  ref: string; // e.g. "origin/company/eng/add-posthog"
  branch: string; // e.g. "company/eng/add-posthog"
  department: string;
  slug: string;
  commit_hash: string;
  subject: string;
  commits_ahead: number;
  author_date: string;
}

export type WakeupSyncStateKind =
  | "no_remote"
  | "up_to_date"
  | "state_a_company_branches"
  | "state_b_fast_forward"
  | "state_c_reconcile";

export interface WakeupSyncStatus {
  state: WakeupSyncStateKind;
  current_branch: string;
  remote_branch: string | null;
  has_remote: boolean;
  is_dirty: boolean;
  ahead_count: number;
  behind_count: number;
  company_branches: CloudCompanyBranchInfo[];
  lease: WorkspaceLeaseRecord | null;
  checked_at: string;
}

export type WakeupSyncAction =
  | "fast_forward"
  | "merge_branch"
  | "reject_branch"
  | "diff_branch"
  | "rebase_local"
  | "save_local_branch"
  | "keep_local";

export interface WakeupSyncActionResult {
  success: boolean;
  action: WakeupSyncAction;
  message: string;
  imported_checkpoints?: number;
  backup_branch?: string;
  diff?: string;
  status?: WakeupSyncStatus;
}

async function runGit(
  projectPath: string,
  args: string[]
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  if (!fsSync.existsSync(path.join(projectPath, ".git"))) {
    return { stdout: "", stderr: "Not a git repository", exitCode: 128 };
  }
  try {
    const proc = Bun.spawn(["git", ...args], {
      cwd: projectPath,
      stdout: "pipe",
      stderr: "pipe",
      env: getAugmentedEnv({ GIT_TERMINAL_PROMPT: "0" }),
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text().catch(() => ""),
      new Response(proc.stderr).text().catch(() => ""),
    ]);
    await proc.exited;
    return {
      stdout: stdout.trim(),
      stderr: stderr.trim(),
      exitCode: proc.exitCode ?? 0,
    };
  } catch (err) {
    return {
      stdout: "",
      stderr: err instanceof Error ? err.message : String(err),
      exitCode: 1,
    };
  }
}

export function buildCloudBranchName(department: string, taskSlug: string): string {
  const dept = String(department || "eng")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "eng";
  const slug = String(taskSlug || "task")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "task";
  return `company/${dept}/${slug}`;
}

export function formatCloudCommitMessage(params: {
  subject: string;
  body?: string;
  taskId?: string;
  agentId: string;
}): string {
  const lines = [params.subject.trim()];
  if (params.body?.trim()) {
    lines.push("", params.body.trim());
  }
  lines.push("");
  if (params.taskId?.trim()) {
    lines.push(`Blackboard-Task: ${params.taskId.trim()}`);
  }
  lines.push(`Agent-Id: ${params.agentId.trim() || "engineering"}`);
  return lines.join("\n");
}

export async function renewWorkspaceActiveLease(
  projectPath: string,
  holder = "local_studio",
  ttlMs = DEFAULT_WORKSPACE_LEASE_TTL_MS
): Promise<WorkspaceLeaseRecord> {
  const now = Date.now();
  const lease: WorkspaceLeaseRecord = {
    holder,
    renewed_at: new Date(now).toISOString(),
    expires_at: new Date(now + Math.max(1000, ttlMs)).toISOString(),
    active: true,
  };
  dbSetKv(projectPath, "workspaceLease", lease);
  return lease;
}

export async function getWorkspaceActiveLease(
  projectPath: string
): Promise<WorkspaceLeaseRecord | null> {
  const raw = dbGetKv<Record<string, unknown>>(projectPath, "workspaceLease");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const expiresAt = typeof rec.expires_at === "string" ? rec.expires_at : "";
  const active = Boolean(expiresAt && Date.parse(expiresAt) > Date.now());
  return {
    holder: typeof rec.holder === "string" ? rec.holder : "local_studio",
    renewed_at: typeof rec.renewed_at === "string" ? rec.renewed_at : "",
    expires_at: expiresAt,
    active,
  };
}

/**
 * Non-blocking background checkpoint push to `origin` when a Git remote is configured.
 * Skipped automatically in test environments unless `forceInTest: true` is passed.
 */
export async function backgroundPushCheckpointToRemote(
  projectPath: string,
  options?: { forceInTest?: boolean }
): Promise<{ pushed: boolean; reason?: string }> {
  if (!options?.forceInTest && isCompanyTestIsolationEnabled()) {
    return { pushed: false, reason: "skipped_in_test" };
  }
  const remoteRes = await runGit(projectPath, ["remote", "get-url", "origin"]);
  if (remoteRes.exitCode !== 0 || !remoteRes.stdout) {
    return { pushed: false, reason: "no_origin_remote" };
  }
  const branchRes = await runGit(projectPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const branch = branchRes.stdout || "main";
  const pushRes = await runGit(projectPath, ["push", "origin", branch]);
  if (pushRes.exitCode !== 0) {
    return { pushed: false, reason: pushRes.stderr || "push_failed" };
  }
  return { pushed: true };
}

async function listCommitsBetween(
  projectPath: string,
  baseRef: string,
  targetRef: string
): Promise<Array<{ hash: string; subject: string; timestamp: string; agentId?: string }>> {
  const logRes = await runGit(projectPath, [
    "log",
    `${baseRef}..${targetRef}`,
    "--reverse",
    "--pretty=format:%H%x1f%s%x1f%aI%x1f%(trailers:key=Agent-Id,valueonly)%x1e",
  ]);
  if (logRes.exitCode !== 0 || !logRes.stdout) return [];
  return logRes.stdout
    .split("\x1e")
    .map((row) => row.trim())
    .filter(Boolean)
    .map((row) => {
      const [hash = "", subject = "", timestamp = "", agentId = ""] = row.split("\x1f");
      return {
        hash: hash.trim(),
        subject: subject.trim(),
        timestamp: timestamp.trim() || new Date().toISOString(),
        ...(agentId.trim() ? { agentId: agentId.trim() } : {}),
      };
    })
    .filter((c) => Boolean(c.hash && c.subject));
}

export async function inspectWakeupSyncState(
  projectPath: string,
  options?: { fetchRemote?: boolean }
): Promise<WakeupSyncStatus> {
  const checkedAt = new Date().toISOString();
  const lease = await getWorkspaceActiveLease(projectPath);
  const branchRes = await runGit(projectPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const currentBranch = branchRes.stdout || "main";

  const remoteRes = await runGit(projectPath, ["remote", "get-url", "origin"]);
  const hasRemote = remoteRes.exitCode === 0 && Boolean(remoteRes.stdout);

  const statusRes = await runGit(projectPath, ["status", "--porcelain"]);
  const isDirty = statusRes.stdout.split("\n").some((line) => {
    const trimmed = line.trim();
    if (!trimmed) return false;
    const filePart = trimmed.slice(2).trim();
    return (
      !filePart.startsWith(".80degrees") &&
      !filePart.startsWith("company/") &&
      filePart !== "company"
    );
  });

  if (!hasRemote) {
    return {
      state: "no_remote",
      current_branch: currentBranch,
      remote_branch: null,
      has_remote: false,
      is_dirty: isDirty,
      ahead_count: 0,
      behind_count: 0,
      company_branches: [],
      lease,
      checked_at: checkedAt,
    };
  }

  if (options?.fetchRemote !== false) {
    await runGit(projectPath, ["fetch", "origin", "--prune"]);
  }

  // Detect matching remote tracking branch (origin/<currentBranch> or origin/main)
  let remoteBranch: string | null = null;
  for (const cand of [`origin/${currentBranch}`, "origin/main", "origin/master"]) {
    const check = await runGit(projectPath, ["rev-parse", "--verify", cand]);
    if (check.exitCode === 0) {
      remoteBranch = cand;
      break;
    }
  }

  let aheadCount = 0;
  let behindCount = 0;
  if (remoteBranch) {
    const counts = await runGit(projectPath, [
      "rev-list",
      "--left-right",
      "--count",
      `HEAD...${remoteBranch}`,
    ]);
    if (counts.exitCode === 0 && counts.stdout) {
      const [a, b] = counts.stdout.split(/\s+/).map(Number);
      aheadCount = Number.isFinite(a) ? a : 0;
      behindCount = Number.isFinite(b) ? b : 0;
    }
  }

  // Discover unmerged `origin/company/*` branches created by overnight cloud runs
  const companyBranches: CloudCompanyBranchInfo[] = [];
  const rawBranchesRes = await runGit(projectPath, [
    "branch",
    "-r",
    "--no-merged",
    "HEAD",
    "--list",
    "origin/company/*",
    "--format=%(refname:short)%09%(objectname)%09%(subject)%09%(authordate:iso-strict)",
  ]);
  if (rawBranchesRes.exitCode === 0 && rawBranchesRes.stdout) {
    for (const line of rawBranchesRes.stdout.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const [ref = "", hash = "", subject = "", authorDate = ""] = trimmed.split("\t");
      const branch = ref.replace(/^origin\//, "");
      const parts = branch.split("/");
      const department = parts[1] || "eng";
      const slug = parts.slice(2).join("/") || branch;
      const countRes = await runGit(projectPath, ["rev-list", "--count", `HEAD..${ref}`]);
      const commitsAhead = Number(countRes.stdout) || 1;
      companyBranches.push({
        ref,
        branch,
        department,
        slug,
        commit_hash: hash,
        subject,
        commits_ahead: commitsAhead,
        author_date: authorDate,
      });
    }
  }

  let state: WakeupSyncStateKind = "up_to_date";
  if (behindCount > 0) {
    state = isDirty || aheadCount > 0 ? "state_c_reconcile" : "state_b_fast_forward";
  } else if (companyBranches.length > 0) {
    state = "state_a_company_branches";
  }

  return {
    state,
    current_branch: currentBranch,
    remote_branch: remoteBranch,
    has_remote: true,
    is_dirty: isDirty,
    ahead_count: aheadCount,
    behind_count: behindCount,
    company_branches: companyBranches,
    lease,
    checked_at: checkedAt,
  };
}

export async function applyWakeupSyncAction(
  projectPath: string,
  params: {
    action: WakeupSyncAction;
    branchRef?: string;
  }
): Promise<WakeupSyncActionResult> {
  const before = await inspectWakeupSyncState(projectPath, { fetchRemote: true });

  if (params.action === "keep_local") {
    return {
      success: true,
      action: "keep_local",
      message: "Kept local working tree unchanged.",
      status: before,
    };
  }

  if (params.action === "diff_branch") {
    const target = params.branchRef || before.company_branches[0]?.ref;
    if (!target) {
      return { success: false, action: "diff_branch", message: "No company/* branch specified." };
    }
    const diffRes = await runGit(projectPath, ["diff", "--stat", "-p", `HEAD...${target}`]);
    return {
      success: diffRes.exitCode === 0,
      action: "diff_branch",
      message: `Diff for ${target}`,
      diff: diffRes.stdout.slice(0, 40_000),
      status: before,
    };
  }

  if (params.action === "reject_branch") {
    const target = params.branchRef || before.company_branches[0]?.ref;
    if (!target) {
      return { success: false, action: "reject_branch", message: "No company/* branch specified." };
    }
    const remoteName = target.replace(/^origin\//, "");
    const delRemoteRes = await runGit(projectPath, ["push", "origin", "--delete", remoteName]);
    const delLocalRes = await runGit(projectPath, ["branch", "-D", remoteName]);
    if (delRemoteRes.exitCode !== 0 && delLocalRes.exitCode !== 0) {
      return {
        success: false,
        action: "reject_branch",
        message: `Failed to delete branch ${remoteName}: ${delRemoteRes.stderr || delLocalRes.stderr}`,
        status: before,
      };
    }
    const after = await inspectWakeupSyncState(projectPath, { fetchRemote: true });
    return {
      success: true,
      action: "reject_branch",
      message: `Rejected and removed ${remoteName}.`,
      status: after,
    };
  }

  if (params.action === "merge_branch") {
    const target = params.branchRef || before.company_branches[0]?.ref;
    if (!target) {
      return { success: false, action: "merge_branch", message: "No company/* branch specified." };
    }
    if (before.is_dirty) {
      return {
        success: false,
        action: "merge_branch",
        message: "Working tree has uncommitted changes; commit or save local changes before merging.",
        status: before,
      };
    }
    const incoming = await listCommitsBetween(projectPath, "HEAD", target);
    const mergeRes = await runGit(projectPath, ["merge", "--no-ff", target, "-m", `Merge ${target} into ${before.current_branch}`]);
    if (mergeRes.exitCode !== 0) {
      await runGit(projectPath, ["merge", "--abort"]);
      return {
        success: false,
        action: "merge_branch",
        message: `Merge conflict on ${target}: ${mergeRes.stderr}`,
        status: before,
      };
    }
    const headHash = (await runGit(projectPath, ["rev-parse", "HEAD"])).stdout;
    const imported = await CheckpointManager.importCloudCommitsAsCheckpoints(
      projectPath,
      incoming.length > 0
        ? incoming.map((c) => ({ ...c, hash: incoming.length === 1 ? headHash : c.hash }))
        : [{ hash: headHash, subject: `Merged ${target}`, timestamp: new Date().toISOString() }]
    );
    const remoteName = target.replace(/^origin\//, "");
    const pushMainRes = await runGit(projectPath, ["push", "origin", before.current_branch]);
    if (pushMainRes.exitCode !== 0) {
      return {
        success: false,
        action: "merge_branch",
        message: `Merged locally into ${before.current_branch}, but pushing to origin failed: ${pushMainRes.stderr}`,
        imported_checkpoints: imported,
        status: await inspectWakeupSyncState(projectPath, { fetchRemote: false }),
      };
    }
    await runGit(projectPath, ["push", "origin", "--delete", remoteName]);
    const after = await inspectWakeupSyncState(projectPath, { fetchRemote: true });
    return {
      success: true,
      action: "merge_branch",
      message: `Merged ${target} and imported ${imported} [Cloud ENG] checkpoint(s).`,
      imported_checkpoints: imported,
      status: after,
    };
  }

  if (params.action === "fast_forward") {
    if (!before.remote_branch) {
      return { success: false, action: "fast_forward", message: "No remote tracking branch found." };
    }
    if (before.is_dirty || before.ahead_count > 0) {
      return {
        success: false,
        action: "fast_forward",
        message: "Cannot fast-forward: local tree is dirty or ahead of origin. Use Reconcile instead.",
        status: before,
      };
    }
    const incoming = await listCommitsBetween(projectPath, "HEAD", before.remote_branch);
    const ffRes = await runGit(projectPath, ["merge", "--ff-only", before.remote_branch]);
    if (ffRes.exitCode !== 0) {
      return {
        success: false,
        action: "fast_forward",
        message: `Fast-forward failed: ${ffRes.stderr}`,
        status: before,
      };
    }
    const imported = await CheckpointManager.importCloudCommitsAsCheckpoints(projectPath, incoming);
    const after = await inspectWakeupSyncState(projectPath, { fetchRemote: false });
    return {
      success: true,
      action: "fast_forward",
      message: `Fast-forwarded ${before.current_branch} and imported ${imported} [Cloud ENG] checkpoint(s).`,
      imported_checkpoints: imported,
      status: after,
    };
  }

  if (params.action === "save_local_branch") {
    if (!before.remote_branch) {
      return { success: false, action: "save_local_branch", message: "No remote tracking branch found." };
    }
    const backupBranch = `local-backup-${Date.now()}`;
    const coBackup = await runGit(projectPath, ["checkout", "-b", backupBranch]);
    if (coBackup.exitCode !== 0) {
      return {
        success: false,
        action: "save_local_branch",
        message: `Failed to create backup branch ${backupBranch}: ${coBackup.stderr}`,
        status: before,
      };
    }
    if (before.is_dirty) {
      await runGit(projectPath, ["add", "-A"]);
      const commitRes = await runGit(projectPath, [
        "commit",
        "-m",
        "WIP: Saved local edits before syncing cloud main",
      ]);
      if (commitRes.exitCode !== 0) {
        return {
          success: false,
          action: "save_local_branch",
          message: `Failed to commit local changes onto ${backupBranch}: ${commitRes.stderr}`,
          status: await inspectWakeupSyncState(projectPath, { fetchRemote: false }),
        };
      }
    }
    const coMain = await runGit(projectPath, ["checkout", before.current_branch]);
    if (coMain.exitCode !== 0) {
      return {
        success: false,
        action: "save_local_branch",
        message: `Saved backup branch ${backupBranch}, but switching back to ${before.current_branch} failed: ${coMain.stderr}`,
        backup_branch: backupBranch,
      };
    }
    const incoming = await listCommitsBetween(projectPath, "HEAD", before.remote_branch);
    const resetRes = await runGit(projectPath, ["reset", "--hard", before.remote_branch]);
    if (resetRes.exitCode !== 0) {
      return {
        success: false,
        action: "save_local_branch",
        message: `Failed to reset ${before.current_branch} to ${before.remote_branch}: ${resetRes.stderr}`,
        backup_branch: backupBranch,
      };
    }
    const imported = await CheckpointManager.importCloudCommitsAsCheckpoints(projectPath, incoming);
    const after = await inspectWakeupSyncState(projectPath, { fetchRemote: false });
    return {
      success: true,
      action: "save_local_branch",
      message: `Saved local work on branch "${backupBranch}" and synced ${before.current_branch} to cloud (${imported} [Cloud ENG] checkpoint(s)).`,
      backup_branch: backupBranch,
      imported_checkpoints: imported,
      status: after,
    };
  }

  if (params.action === "rebase_local") {
    if (!before.remote_branch) {
      return { success: false, action: "rebase_local", message: "No remote tracking branch found." };
    }
    let stashed = false;
    if (before.is_dirty) {
      const stashRes = await runGit(projectPath, ["stash", "push", "-u", "-m", "crbn-wakeup-rebase"]);
      stashed = stashRes.exitCode === 0;
    }
    const incoming = await listCommitsBetween(projectPath, "HEAD", before.remote_branch);
    const rebaseRes = await runGit(projectPath, ["rebase", before.remote_branch]);
    if (rebaseRes.exitCode !== 0) {
      await runGit(projectPath, ["rebase", "--abort"]);
      if (stashed) await runGit(projectPath, ["stash", "pop"]);
      return {
        success: false,
        action: "rebase_local",
        message: `Rebase encountered conflicts and was aborted cleanly. Use "Save Local as Branch" to preserve local work safely.`,
        status: before,
      };
    }
    if (stashed) {
      const popRes = await runGit(projectPath, ["stash", "pop"]);
      if (popRes.exitCode !== 0) {
        return {
          success: false,
          action: "rebase_local",
          message: `Rebased commits cleanly, but re-applying stashed uncommitted edits had a conflict: ${popRes.stderr}`,
          status: await inspectWakeupSyncState(projectPath, { fetchRemote: false }),
        };
      }
    }
    const imported = await CheckpointManager.importCloudCommitsAsCheckpoints(projectPath, incoming);
    const after = await inspectWakeupSyncState(projectPath, { fetchRemote: false });
    return {
      success: true,
      action: "rebase_local",
      message: `Rebased local commits onto ${before.remote_branch} (${imported} [Cloud ENG] checkpoint(s) imported).`,
      imported_checkpoints: imported,
      status: after,
    };
  }

  return {
    success: false,
    action: params.action,
    message: `Unknown wake-up sync action: ${params.action}`,
  };
}
