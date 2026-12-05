import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { CheckpointManager } from "../src/checkpoint-manager";
import {
  applyWakeupSyncAction,
  backgroundPushCheckpointToRemote,
  buildCloudBranchName,
  formatCloudCommitMessage,
  getWorkspaceActiveLease,
  inspectWakeupSyncState,
  renewWorkspaceActiveLease,
} from "../src/company/git-sync-service";

function gitSync(cwd: string, args: string[]): string {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test User",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test User",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${proc.stderr.toString()}`);
  }
  return proc.stdout.toString().trim();
}

describe("WP7: Hybrid Local CRBN & Cloud Git Sync Protocol", () => {
  let rootTmp: string;
  let bareRemote: string;
  let localRepo: string;
  let cloudRepo: string;

  beforeEach(async () => {
    rootTmp = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-wp7-test-"));
    bareRemote = path.join(rootTmp, "origin.git");
    localRepo = path.join(rootTmp, "local-app");
    cloudRepo = path.join(rootTmp, "cloud-sandbox");

    await fs.mkdir(bareRemote, { recursive: true });
    await fs.mkdir(localRepo, { recursive: true });

    gitSync(bareRemote, ["init", "--bare", "-b", "main"]);
    await CheckpointManager.ensureGitRepo(localRepo);
    // Ensure local branch is named `main` consistently across Git versions
    gitSync(localRepo, ["branch", "-M", "main"]);
    await fs.writeFile(path.join(localRepo, "app.txt"), "v1 local baseline\n", "utf-8");
    await CheckpointManager.createCheckpoint(localRepo, "Add baseline app.txt");

    gitSync(localRepo, ["remote", "add", "origin", bareRemote]);
    gitSync(localRepo, ["push", "-u", "origin", "main"]);

    // Clone into simulated cloud sandbox
    gitSync(rootTmp, ["clone", bareRemote, cloudRepo]);
    gitSync(cloudRepo, ["config", "user.name", "Cloud Agent"]);
    gitSync(cloudRepo, ["config", "user.email", "cloud@agenta.ai"]);
  });

  afterEach(async () => {
    await fs.rm(rootTmp, { recursive: true, force: true });
  });

  test("manages 30s workspace.active_lease, isolated company/* branch naming, Git trailers, and background push", async () => {
    expect(buildCloudBranchName("eng", "Add Meta Pixel & UTM!")).toBe("company/eng/add-meta-pixel-utm");
    const msg = formatCloudCommitMessage({
      subject: "feat: add conversion pixel",
      taskId: "task-123",
      agentId: "engineering",
    });
    expect(msg).toContain("Blackboard-Task: task-123");
    expect(msg).toContain("Agent-Id: engineering");

    const lease = await renewWorkspaceActiveLease(localRepo, "local_studio", 30_000);
    expect(lease.active).toBe(true);
    const readLease = await getWorkspaceActiveLease(localRepo);
    expect(readLease?.active).toBe(true);
    expect(readLease?.holder).toBe("local_studio");

    // Verify background push sends new local commit to origin
    await fs.writeFile(path.join(localRepo, "local-edit.txt"), "hello\n", "utf-8");
    await CheckpointManager.createCheckpoint(localRepo, "Add local-edit.txt");
    const pushRes = await backgroundPushCheckpointToRemote(localRepo, { forceInTest: true });
    expect(pushRes.pushed).toBe(true);

    const status = await inspectWakeupSyncState(localRepo);
    expect(status.state).toBe("up_to_date");
    expect(status.ahead_count).toBe(0);
    expect(status.behind_count).toBe(0);
  });

  test("State A (unmerged company/* branch, main unchanged): detects overnight branch, diffs, merges with [Cloud ENG] checkpoint, and rejects branch", async () => {
    // Cloud agent creates isolated branch `company/eng/add-llms-txt` and pushes
    const branchName = buildCloudBranchName("eng", "add-llms-txt");
    gitSync(cloudRepo, ["checkout", "-b", branchName]);
    await fs.writeFile(path.join(cloudRepo, "llms.txt"), "# ChairPulse AI Spec\n", "utf-8");
    gitSync(cloudRepo, ["add", "llms.txt"]);
    gitSync(cloudRepo, [
      "commit",
      "-m",
      formatCloudCommitMessage({
        subject: "feat: add public llms.txt",
        taskId: "task-llms-1",
        agentId: "growth",
      }),
    ]);
    gitSync(cloudRepo, ["push", "origin", branchName]);

    // Also create a second branch to test reject_branch
    const rejectBranch = buildCloudBranchName("growth", "experimental-banner");
    gitSync(cloudRepo, ["checkout", "main"]);
    gitSync(cloudRepo, ["checkout", "-b", rejectBranch]);
    await fs.writeFile(path.join(cloudRepo, "banner.txt"), "draft\n", "utf-8");
    gitSync(cloudRepo, ["add", "banner.txt"]);
    gitSync(cloudRepo, ["commit", "-m", "chore: experimental banner"]);
    gitSync(cloudRepo, ["push", "origin", rejectBranch]);

    const status = await inspectWakeupSyncState(localRepo);
    expect(status.state).toBe("state_a_company_branches");
    expect(status.company_branches.length).toBe(2);

    // 1. Diff branch
    const diffRes = await applyWakeupSyncAction(localRepo, {
      action: "diff_branch",
      branchRef: `origin/${branchName}`,
    });
    expect(diffRes.success).toBe(true);
    expect(diffRes.diff).toContain("llms.txt");

    // 2. Reject second branch
    const rejectRes = await applyWakeupSyncAction(localRepo, {
      action: "reject_branch",
      branchRef: `origin/${rejectBranch}`,
    });
    expect(rejectRes.success).toBe(true);
    expect(rejectRes.status?.company_branches.length).toBe(1);

    // 3. Merge first branch -> file lands on main + [Cloud ENG] checkpoint imported
    const mergeRes = await applyWakeupSyncAction(localRepo, {
      action: "merge_branch",
      branchRef: `origin/${branchName}`,
    });
    expect(mergeRes.success).toBe(true);
    expect(mergeRes.imported_checkpoints).toBe(1);
    expect(fsSync.existsSync(path.join(localRepo, "llms.txt"))).toBe(true);
    expect(mergeRes.status?.state).toBe("up_to_date");

    const steps = await CheckpointManager.getCheckpoints(localRepo);
    expect(steps[steps.length - 1]?.prompt).toBe("[Cloud ENG] feat: add public llms.txt");
    expect(steps[steps.length - 1]?.source).toBe("cloud");
  });

  test("State B (origin/main ahead, local clean): runs git merge --ff-only, imports [Cloud ENG] steps, and supports 1-click checkpoint rewind", async () => {
    const beforeSteps = await CheckpointManager.getCheckpoints(localRepo);
    const baselineStepId = beforeSteps[beforeSteps.length - 1]!.step_id;

    // Cloud commits directly to main and pushes while laptop is asleep
    await fs.writeFile(path.join(cloudRepo, "cloud-feature.txt"), "built overnight\n", "utf-8");
    gitSync(cloudRepo, ["add", "cloud-feature.txt"]);
    gitSync(cloudRepo, [
      "commit",
      "-m",
      formatCloudCommitMessage({
        subject: "feat: overnight billing webhook",
        taskId: "task-bill-1",
        agentId: "engineering",
      }),
    ]);
    gitSync(cloudRepo, ["push", "origin", "main"]);

    const status = await inspectWakeupSyncState(localRepo);
    expect(status.state).toBe("state_b_fast_forward");
    expect(status.behind_count).toBe(1);
    expect(status.is_dirty).toBe(false);

    const ffRes = await applyWakeupSyncAction(localRepo, { action: "fast_forward" });
    expect(ffRes.success).toBe(true);
    expect(ffRes.imported_checkpoints).toBe(1);
    expect(fsSync.existsSync(path.join(localRepo, "cloud-feature.txt"))).toBe(true);

    const stepsAfterFf = await CheckpointManager.getCheckpoints(localRepo);
    const cloudStep = stepsAfterFf[stepsAfterFf.length - 1]!;
    expect(cloudStep.prompt).toBe("[Cloud ENG] feat: overnight billing webhook");
    expect(cloudStep.source).toBe("cloud");

    // 1-click checkpoint rewind back to pre-cloud baseline cleanly removes cloud-feature.txt
    const rewind = await CheckpointManager.rewindToStep(localRepo, baselineStepId);
    expect(rewind.success).toBe(true);
    expect(fsSync.existsSync(path.join(localRepo, "cloud-feature.txt"))).toBe(false);
  });

  test("State C (origin/main ahead, local dirty/ahead): blocks blind overwrite and preserves local work via Save Local as Branch and Rebase", async () => {
    // Cloud advances origin/main
    await fs.writeFile(path.join(cloudRepo, "cloud-only.txt"), "from cloud\n", "utf-8");
    gitSync(cloudRepo, ["add", "cloud-only.txt"]);
    gitSync(cloudRepo, ["commit", "-m", "feat: cloud analytics"]);
    gitSync(cloudRepo, ["push", "origin", "main"]);

    // Local has dirty uncommitted edits
    await fs.writeFile(path.join(localRepo, "local-wip.txt"), "precious unsaved local work\n", "utf-8");

    const status = await inspectWakeupSyncState(localRepo);
    expect(status.state).toBe("state_c_reconcile");
    expect(status.behind_count).toBe(1);
    expect(status.is_dirty).toBe(true);

    // Blind fast-forward MUST be blocked
    const blockedFf = await applyWakeupSyncAction(localRepo, { action: "fast_forward" });
    expect(blockedFf.success).toBe(false);
    expect(fsSync.readFileSync(path.join(localRepo, "local-wip.txt"), "utf-8")).toContain("precious unsaved");

    // Rebase Local onto Cloud cleanly keeps both local-wip.txt and cloud-only.txt!
    const rebaseRes = await applyWakeupSyncAction(localRepo, { action: "rebase_local" });
    expect(rebaseRes.success).toBe(true);
    expect(fsSync.existsSync(path.join(localRepo, "cloud-only.txt"))).toBe(true);
    expect(fsSync.readFileSync(path.join(localRepo, "local-wip.txt"), "utf-8")).toContain("precious unsaved");

    // Now test Save Local as Branch when origin advances again while local has uncommitted work
    await fs.writeFile(path.join(cloudRepo, "cloud-v2.txt"), "cloud v2\n", "utf-8");
    gitSync(cloudRepo, ["add", "cloud-v2.txt"]);
    gitSync(cloudRepo, ["commit", "-m", "feat: cloud v2"]);
    gitSync(cloudRepo, ["push", "origin", "main"]);

    const saveRes = await applyWakeupSyncAction(localRepo, { action: "save_local_branch" });
    expect(saveRes.success).toBe(true);
    expect(saveRes.backup_branch).toMatch(/^local-backup-/);
    expect(fsSync.existsSync(path.join(localRepo, "cloud-v2.txt"))).toBe(true);
    // Verify precious local work is preserved intact on the backup branch
    const backedUpContent = gitSync(localRepo, ["show", `${saveRes.backup_branch}:local-wip.txt`]);
    expect(backedUpContent).toContain("precious unsaved local work");
  });
});
