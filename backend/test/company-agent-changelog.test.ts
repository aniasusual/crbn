import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { agentaProvisioner } from "../src/company/agenta-provisioner";
import { companyService } from "../src/company/company-service";
import { listCompanyEvents } from "../src/company/company-events";
import { evaluatePolicyGate } from "../src/company/governance-service";
import {
  LocalWorkspaceExecutor,
  validateGitCommandForRole,
} from "../src/company/local-workspace-executor";
import {
  buildBlackboardCliScript,
  buildProjectContextBundle,
  filterMountFilesForAgentRole,
  isCliToolAllowedForRole,
  mergeCompanyContextIntoAgentsMd,
} from "../src/company/project-context";
import { BASELINE_COMPANY_AGENTS } from "../src/company/templates";

async function runGit(cwd: string, args: string[]): Promise<string> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test Dev",
      GIT_AUTHOR_EMAIL: "dev@example.com",
      GIT_COMMITTER_NAME: "Test Dev",
      GIT_COMMITTER_EMAIL: "dev@example.com",
      GIT_TERMINAL_PROMPT: "0",
    },
  });
  const out = await new Response(proc.stdout).text();
  const err = await new Response(proc.stderr).text();
  const code = await proc.exited;
  if (code !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${code}): ${err}`);
  }
  return out.trim();
}

describe("Agent 1 — changelog (Release Manager) Native-Git & Watermark Pipeline", () => {
  let tempDir: string;
  let initSha: string;
  let commit1Sha: string;
  let commit2Sha: string;

  const WF_CHANGELOG = "11111111-2222-4333-8444-555555555501";
  const WF_OPS = "11111111-2222-4333-8444-555555555502";

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-changelog-agent-"));
    await fs.mkdir(path.join(tempDir, "src"), { recursive: true });
    await runGit(tempDir, ["init"]);

    await fs.writeFile(
      path.join(tempDir, "package.json"),
      JSON.stringify(
        { name: "chairpulse", version: "0.1.0", dependencies: { react: "^19.0.0" } },
        null,
        2
      ),
      "utf-8"
    );
    await fs.writeFile(path.join(tempDir, "README.md"), "# ChairPulse\n\nInitial scaffold.\n", "utf-8");
    await runGit(tempDir, ["add", "."]);
    await runGit(tempDir, ["commit", "-m", "Initial project state"]);
    initSha = (await runGit(tempDir, ["rev-parse", "--short=8", "HEAD"])).trim();

    await fs.writeFile(
      path.join(tempDir, "src", "App.tsx"),
      "export function App() { return <div>v1 Schedule</div>; }\n",
      "utf-8"
    );
    await runGit(tempDir, ["add", "."]);
    await runGit(tempDir, ["commit", "-m", "feat: initial schedule view"]);
    commit1Sha = (await runGit(tempDir, ["rev-parse", "--short=8", "HEAD"])).trim();

    await fs.writeFile(
      path.join(tempDir, "src", "App.tsx"),
      "export function App() { return <div>v2 SMS Waitlist Auto-Fill</div>; }\n",
      "utf-8"
    );
    await runGit(tempDir, ["add", "."]);
    await runGit(tempDir, ["commit", "-m", "feat(sms): add waitlist auto-fill blast"]);
    commit2Sha = (await runGit(tempDir, ["rev-parse", "--short=8", "HEAD"])).trim();
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("eliminates GIT_HISTORY.md, CODEBASE_MAP.md, and crbn-project while providing native git + crbn-release", async () => {
    // Plant stale legacy files to verify materializeLocalWorkspaceContext deletes them
    await fs.mkdir(path.join(tempDir, "company"), { recursive: true });
    await fs.mkdir(path.join(tempDir, ".80degrees", "tools", "bin"), { recursive: true });
    await fs.writeFile(path.join(tempDir, "company", "GIT_HISTORY.md"), "stale", "utf-8");
    await fs.writeFile(path.join(tempDir, "company", "CODEBASE_MAP.md"), "stale", "utf-8");
    await fs.writeFile(path.join(tempDir, ".80degrees", "tools", "bin", "crbn-project"), "stale", "utf-8");

    await fs.writeFile(
      path.join(tempDir, ".80degrees_meta.json"),
      JSON.stringify({
        name: "chairpulse",
        initial_prompt: "Build an automated dental clinic SMS recall and chair backfill SaaS.",
      }),
      "utf-8"
    );
    const bundle = await buildProjectContextBundle(tempDir, "chairpulse");
    const changelogTpl = BASELINE_COMPANY_AGENTS.find((a) => a.id === "changelog")!;
    expect(changelogTpl).toBeDefined();

    const md = mergeCompanyContextIntoAgentsMd(
      { id: "changelog", workflowId: WF_CHANGELOG, name: "Release Manager" },
      bundle
    );
    expect(md).toContain("# Release Manager — Chairpulse");
    expect(md).toContain(".tools/bin/crbn-release context");
    expect(md).toContain("Native Read-Only Git");
    expect(md).toContain("publish_release");
    expect(md).not.toContain("GIT_HISTORY.md");
    expect(md).not.toContain("CODEBASE_MAP.md");
    expect(md).not.toContain("crbn-project");
    expect(md).not.toContain("COMPANY.md");
    expect(md).not.toContain(".tools/bin/crbn-demo");
    expect(md).not.toContain(".tools/bin/crbn-research");
    // Out-of-scope Blackboard commands & Red-Gate actions for other departments must NOT clutter changelog
    expect(md).not.toContain("blackboard briefing");
    expect(md).not.toContain("deploy_prod");
    expect(md).not.toContain("send_campaign");
    expect(md).not.toContain("refund");
    // Founder initial prompt must appear ONCE (never 2x or 3x) and total AGENTS.md stays lean (< 2600 chars)
    const promptOccurrences = md.split("dental clinic SMS recall").length - 1;
    expect(promptOccurrences).toBe(1);
    expect(md.length).toBeLessThan(2600);
    const bbScript = buildBlackboardCliScript("chairpulse", 8000, "00000000-0000-0000-0000-000000000001", "ApiKey test");
    const mountedBins = filterMountFilesForAgentRole([...bundle.mountFiles, bbScript], "changelog")
      .filter((f) => f.path.startsWith(".tools/bin/"))
      .map((f) => f.path)
      .sort();
    expect(mountedBins).toEqual([".tools/bin/blackboard", ".tools/bin/crbn-release"]);
    expect(isCliToolAllowedForRole("crbn-release", "changelog")).toBe(true);
    expect(isCliToolAllowedForRole("crbn-engineering", "changelog")).toBe(false);

    const executor = new LocalWorkspaceExecutor({ projectPath: tempDir, projectName: "chairpulse" });
    await executor.execute({ tool: "ls", input: { path: "company" }, actorAgentId: "changelog" });

    expect(fsSync.existsSync(path.join(tempDir, "company", "GIT_HISTORY.md"))).toBe(false);
    expect(fsSync.existsSync(path.join(tempDir, "company", "CODEBASE_MAP.md"))).toBe(false);
    expect(fsSync.existsSync(path.join(tempDir, ".80degrees", "tools", "bin", "crbn-project"))).toBe(false);
  });

  test("enforces read-only native git, blocks mutating git and .git/config leaks, and allows quoted git text in Blackboard args", async () => {
    const capturedBlackboardPosts: Array<Record<string, unknown>> = [];
    const mockServer = Bun.serve({
      port: 0,
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname.endsWith("/company/blackboard/artifacts") && req.method === "POST") {
          const body = (await req.json()) as Record<string, unknown>;
          capturedBlackboardPosts.push(body);
          return Response.json({ artifact: { id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", ...body } });
        }
        if (u.pathname.endsWith("/company/releases") && req.method === "GET") {
          return Response.json({
            github: {
              connected: true,
              github_repo: "acme/chairpulse",
              github_url: "https://github.com/acme/chairpulse",
              latest_releases: [{ tag_name: "v0.1.0", name: "v0.1.0", published_at: "2026-11-25T00:00:00Z", html_url: "https://github.com/acme/chairpulse/releases/tag/v0.1.0", draft: false, prerelease: false }],
              recent_merged_prs: [{ number: 12, title: "feat(sms): waitlist auto-fill", merged_at: "2026-11-26T00:00:00Z", html_url: "https://github.com/acme/chairpulse/pull/12", author: "founder" }],
            },
          });
        }
        if (u.pathname.endsWith("/workflows/query") && req.method === "POST") {
          return Response.json({
            workflows: [
              { id: WF_CHANGELOG, name: "Release Manager", slug: "changelog-writer-abc123", flags: { is_application: true } },
              { id: WF_OPS, name: "Chief of Staff", slug: "weekly-report-def456", flags: { is_application: true } },
            ],
          });
        }
        return new Response("Not found", { status: 404 });
      },
    });

    const prevPort = process.env.BACKEND_PORT;
    process.env.BACKEND_PORT = String(mockServer.port);

    try {
      await fs.writeFile(
        path.join(tempDir, ".80degrees_company.json"),
        JSON.stringify(
          {
            id: "comp_chairpulse",
            projectName: "chairpulse",
            agentaProjectId: "01a212ec-52ca-7bf1-b592-3015586a957c",
            agentaApiKey: "test_key_123",
            agents: [
              { id: "changelog", name: "Release Manager", role: "Docs & Release Specialist", initials: "RM", workflowId: WF_CHANGELOG, slug: "changelog-writer-abc123" },
            ],
          },
          null,
          2
        ),
        "utf-8"
      );

      const executor = new LocalWorkspaceExecutor({ projectPath: tempDir, projectName: "chairpulse" });

      // 1. Native read-only git commands succeed directly on the live repo
      const gitRangeDiff = await executor.execute({
        tool: "bash",
        input: { command: `git diff --stat -p ${commit1Sha}..${commit2Sha}` },
        actorAgentId: "changelog",
      });
      expect(gitRangeDiff.ok).toBe(true);
      const diffTxt = gitRangeDiff.content[0]?.type === "text" ? gitRangeDiff.content[0].text : "";
      expect(diffTxt).toContain("-export function App() { return <div>v1 Schedule</div>; }");
      expect(diffTxt).toContain("+export function App() { return <div>v2 SMS Waitlist Auto-Fill</div>; }");

      const gitTagList = await executor.execute({
        tool: "bash",
        input: { command: "git tag -l && git branch --show-current && git log -n 3 --oneline" },
        actorAgentId: "changelog",
      });
      expect(gitTagList.ok).toBe(true);

      // 2. `.tools/bin/crbn-release context` returns watermark + unreleased git log + connected GitHub PRs/releases
      const relCtx = await executor.execute({
        tool: "bash",
        input: { command: ".tools/bin/crbn-release context" },
        actorAgentId: "changelog",
      });
      expect(relCtx.ok).toBe(true);
      const parsedCtx = JSON.parse(relCtx.content[0]?.type === "text" ? relCtx.content[0].text : "{}");
      expect(parsedCtx.release_state.suggested_git_range).toBe(`${initSha}..HEAD`);
      expect(parsedCtx.release_state.unreleased_commit_count).toBe(2);
      expect(parsedCtx.github.connected).toBe(true);
      expect(parsedCtx.github.recent_merged_prs[0]?.number).toBe(12);

      // 3. Mutating git commands, --output tricks, nested sh -c, and .git/config reads are ALL blocked for changelog
      for (const blockedCmd of [
        "git reset --hard HEAD~1",
        "git checkout -- src/App.tsx",
        "git clean -fdx",
        "git commit --allow-empty -m 'rogue'",
        "git tag v9.9.9",
        "git branch rogue-branch",
        "git push origin main",
        "git log --output=/tmp/leak.txt",
        `bash -c "git reset --hard HEAD~1"`,
        "cat .git/config",
        "cat ~/.80degrees/github.json",
      ]) {
        const res = await executor.execute({
          tool: "bash",
          input: { command: blockedCmd },
          actorAgentId: "changelog",
        });
        expect(res.ok).toBe(false);
      }

      // Engineering retains full git mutation capability
      expect(validateGitCommandForRole("git commit -m 'feat: ship'", "engineering").allowed).toBe(true);

      // 4. Quoted "git commit" / "git reset" inside Blackboard JSON payload must NOT false-positive!
      const pubRes = await executor.execute({
        tool: "bash",
        input: {
          command: `.tools/bin/blackboard artifact-create generic "v0.2.0 Release Notes" '{"artifact_kind":"release_notes","version":"v0.2.0","commit_range":"${commit1Sha}..${commit2Sha}","end_commit":"${commit2Sha}","summary":"Added git commit timeline and git reset guard","features":["SMS waitlist auto-fill"],"improvements":[],"fixes":[],"markdown_path":"company/CHANGELOG.md"}'`,
        },
        actorAgentId: "changelog",
      });
      expect(pubRes.ok).toBe(true);
      expect(capturedBlackboardPosts.length).toBe(1);
      expect(capturedBlackboardPosts[0]?.agent_id).toBe(WF_CHANGELOG);
    } finally {
      if (prevPort === undefined) delete process.env.BACKEND_PORT;
      else process.env.BACKEND_PORT = prevPort;
      mockServer.stop(true);
    }
  });

  test("advances release_state watermark, updates HQ & Growth dashboards, emits release_notes.published to Copywriter, and executes Red-Gate publish_release", async () => {
    expect(evaluatePolicyGate({ action: "publish_release" }).tier).toBe("red");

    await companyService.initializeCompany(tempDir, "chairpulse", {
      name: "ChairPulse",
      autoTrigger: true,
      autoTriggerOnCommit: true,
    });

    // Before first release: 2 unreleased non-scaffold commits
    const beforeTruth = (await buildProjectContextBundle(tempDir, "chairpulse")).productTruth;
    expect(beforeTruth.release_state.last_released_commit).toBeNull();
    expect(beforeTruth.release_state.unreleased_commit_count).toBe(2);
    expect(beforeTruth.release_state.suggested_git_range).toBe(`${initSha}..HEAD`);

    const origCallBb = agentaProvisioner.callBlackboardApi.bind(agentaProvisioner);
    const createdReleases: Array<Record<string, unknown>> = [];
    companyService.bindGithubReleaseBridge({
      getReleaseContext: async () => ({
        connected: true,
        github_repo: "acme/chairpulse",
        github_url: "https://github.com/acme/chairpulse",
        latest_releases: [],
        recent_merged_prs: [],
      }),
      createRelease: async (_proj, input) => {
        const rec = {
          success: true,
          github_repo: "acme/chairpulse",
          release_id: 77,
          tag_name: input.tagName,
          name: input.name || input.tagName,
          html_url: `https://github.com/acme/chairpulse/releases/tag/${input.tagName}`,
          draft: Boolean(input.draft),
          prerelease: Boolean(input.prerelease),
        };
        createdReleases.push(rec);
        return rec;
      },
    });

    agentaProvisioner.callBlackboardApi = async (_projId, subPath, method, body) => {
      if (method === "POST" && subPath === "/artifacts") {
        const b = body as Record<string, unknown>;
        return {
          status: 201,
          data: {
            artifact: {
              id: "22222222-3333-4444-8555-666666666666",
              type: b.type,
              title: b.title,
              data: b.data,
              created_at: new Date().toISOString(),
            },
          },
        };
      }
      if (method === "POST" && subPath.endsWith("/resolve")) {
        return {
          status: 200,
          data: {
            approval: {
              id: "33333333-4444-4555-8666-777777777777",
              action_type: "publish_release",
              status: "approved",
              payload: {
                tag_name: "v0.2.0",
                title: "ChairPulse v0.2.0",
                body: "## New Features\n- SMS Waitlist Auto-Fill",
                target_commitish: commit2Sha,
                agent_role: "changelog",
              },
            },
          },
        };
      }
      return { status: 200, data: {} };
    };

    try {
      await fs.mkdir(path.join(tempDir, "company"), { recursive: true });
      await fs.writeFile(
        path.join(tempDir, "company", "CHANGELOG.md"),
        "# Changelog\n\n## v0.2.0\n- SMS Waitlist Auto-Fill\n",
        "utf-8"
      );

      // 1. Publishing release_notes artifact advances watermark, updates HQ & Growth dashboards, and emits release_notes.published
      const artRes = await companyService.proxyBlackboardRequest(
        tempDir,
        "/artifacts",
        "POST",
        {
          type: "generic",
          title: "v0.2.0 Release Notes",
          data: {
            artifact_kind: "release_notes",
            version: "v0.2.0",
            commit_range: `${initSha}..${commit2Sha}`,
            end_commit: commit2Sha,
            summary: "SMS Waitlist Auto-Fill",
            features: ["2-tap SMS waitlist backfill"],
            improvements: [],
            fixes: [],
            markdown_path: "company/CHANGELOG.md",
          },
        }
      );
      expect(artRes.status).toBe(201);

      const afterReleaseTruth = (await buildProjectContextBundle(tempDir, "chairpulse")).productTruth;
      expect(afterReleaseTruth.release_state.last_version).toBe("v0.2.0");
      expect(afterReleaseTruth.release_state.last_released_commit).toBe(commit2Sha);
      expect(afterReleaseTruth.release_state.unreleased_commit_count).toBe(0);
      expect(afterReleaseTruth.release_state.suggested_git_range).toBeNull();

      // Verify HQ & Growth dashboards both received the Latest Release deliverable link
      for (const dept of ["hq", "growth"]) {
        const dashJson = JSON.parse(
          await fs.readFile(path.join(tempDir, "company", "dashboards", `${dept}.json`), "utf-8")
        );
        const artSec = dashJson.sections.find((s: { type: string }) => s.type === "artifact_list");
        expect(artSec).toBeDefined();
        expect(artSec.items.some((it: { path: string }) => it.path === "company/CHANGELOG.md")).toBe(true);
      }

      // Verify release_notes.published event routed to copywriter & growth
      const { events } = await listCompanyEvents(tempDir, { topic: "release_notes.published" });
      expect(events.length).toBe(1);
      expect(events[0]?.subscribers).toEqual(["copywriter", "growth"]);

      // 2. Make one more commit -> watermark suggests `<commit2Sha>..HEAD` with 1 unreleased commit!
      await fs.writeFile(
        path.join(tempDir, "src", "App.tsx"),
        "export function App() { return <div>v3 Per-Chair Revenue Tracker</div>; }\n",
        "utf-8"
      );
      await runGit(tempDir, ["add", "."]);
      await runGit(tempDir, ["commit", "-m", "feat(analytics): per-chair revenue tracker"]);
      const commit3Sha = (await runGit(tempDir, ["rev-parse", "--short=8", "HEAD"])).trim();

      const nextTruth = (await buildProjectContextBundle(tempDir, "chairpulse")).productTruth;
      expect(nextTruth.release_state.unreleased_commit_count).toBe(1);
      expect(nextTruth.release_state.suggested_git_range).toBe(`${commit2Sha}..HEAD`);

      const milestonePrompt = companyService.buildGitMilestonePrompt(
        "changelog",
        {
          step_id: "step_3",
          step_number: 3,
          commit_hash: commit3Sha,
          prompt: "Add per-chair revenue tracker",
          timestamp: new Date().toISOString(),
        },
        null,
        `${commit2Sha}..${commit3Sha}`
      );
      expect(milestonePrompt).toContain(`git diff --stat -p ${commit2Sha}..${commit3Sha}`);

      // 3. Approving Red-Gate `publish_release` calls GithubReleaseBridge.createRelease and continues changelog turn
      const resolveRes = await companyService.proxyBlackboardRequest(
        tempDir,
        "/approvals/33333333-4444-4555-8666-777777777777/resolve",
        "POST",
        { status: "approved" }
      );
      expect(resolveRes.status).toBe(200);
      expect(createdReleases.length).toBe(1);
      expect(createdReleases[0]?.tag_name).toBe("v0.2.0");
      const resData = resolveRes.data as {
        execution_receipt?: { status?: string; external_url?: string };
        published_release?: { html_url?: string };
      };
      expect(resData.published_release?.html_url).toBe("https://github.com/acme/chairpulse/releases/tag/v0.2.0");
      expect(resData.execution_receipt?.status).toBe("executed_live");
      expect(resData.execution_receipt?.external_url).toBe("https://github.com/acme/chairpulse/releases/tag/v0.2.0");
    } finally {
      agentaProvisioner.callBlackboardApi = origCallBb;
    }
  });
});
