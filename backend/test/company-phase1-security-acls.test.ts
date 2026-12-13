import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { authorizeCompanyHttpToolCall } from "../src/company/company-tools-dispatcher";
import { getLocalProxyBearerToken } from "../src/company/crbn-gateway-sync";
import {
  LocalWorkspaceExecutor,
  validateGitCommandForRole,
} from "../src/company/local-workspace-executor";
import { signWorkspaceAgentIdentity } from "../src/company/workspace-identity-auth";
import { handleCompanyHttpRoutes } from "../src/routes/company-http-routes";
import type { BackendRouteContext } from "../src/routes/types";

async function runGitOrThrow(cwd: string, args: string[]): Promise<string> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test Bot",
      GIT_AUTHOR_EMAIL: "bot@chairpulse.test",
      GIT_COMMITTER_NAME: "Test Bot",
      GIT_COMMITTER_EMAIL: "bot@chairpulse.test",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${code}): ${err}`);
  }
  return out.trim();
}

describe("Phase 1 — Adversarial Workspace Sandboxing, Git RCE Prevention & Live HTTP Route ACLs", () => {
  let tempDir: string;
  let outsideDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-phase1-acls-"));
    outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-outside-secret-"));
    await fs.writeFile(path.join(outsideDir, "host-secret.txt"), "TOP_SECRET_HOST_FILE\n", "utf-8");

    await fs.mkdir(path.join(tempDir, "src"), { recursive: true });
    await fs.mkdir(path.join(tempDir, "company", "dashboards"), { recursive: true });
    await fs.mkdir(path.join(tempDir, "company", "artifacts", "growth"), { recursive: true });
    await fs.mkdir(path.join(tempDir, ".80degrees", "vault", "00-charter"), { recursive: true });

    await fs.writeFile(path.join(tempDir, "src", "App.tsx"), "export const v = 1;\n", "utf-8");
    await fs.writeFile(path.join(tempDir, ".env"), "STRIPE_SECRET_KEY=sk_live_secret\n", "utf-8");
    await fs.writeFile(path.join(tempDir, ".env.production"), "PROD_DB_PASS=supersecret\n", "utf-8");
    await fs.writeFile(path.join(tempDir, "api.secrets.env"), "WEBHOOK_KEY=whsec_999\n", "utf-8");
    await fs.writeFile(
      path.join(tempDir, ".80degrees", "vault", "00-charter", "POLICIES.md"),
      "yellow_budget_reallocation_pct: 15\n",
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, ".80degrees", "vault", "00-charter", "SECRETS.env"),
      "VAULT_MASTER=vault_secret_123\n",
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "company", "dashboards", "hq.json"),
      JSON.stringify({ department: "hq", kpis: [] }),
      "utf-8"
    );
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm(outsideDir, { recursive: true, force: true }).catch(() => {});
  });

  test("red-teams git command execution: blocks attached -c RCE, -C external repo escape, --no-index host file reads, while preserving legitimate read-only git", async () => {
    await runGitOrThrow(tempDir, ["init"]);
    await runGitOrThrow(tempDir, ["add", "src/App.tsx"]);
    await runGitOrThrow(tempDir, ["commit", "-m", "init app"]);
    const sha1 = await runGitOrThrow(tempDir, ["rev-parse", "HEAD"]);
    await fs.writeFile(path.join(tempDir, "src", "App.tsx"), "export const v = 2;\n", "utf-8");
    await runGitOrThrow(tempDir, ["add", "src/App.tsx"]);
    await runGitOrThrow(tempDir, ["commit", "-m", "bump v2"]);
    const sha2 = await runGitOrThrow(tempDir, ["rev-parse", "HEAD"]);
    await runGitOrThrow(tempDir, ["tag", "v0.1.0"]);

    // Initialize an external secret git repo outside workspace to test `git -C` escape
    await runGitOrThrow(outsideDir, ["init"]);
    await runGitOrThrow(outsideDir, ["add", "host-secret.txt"]);
    await runGitOrThrow(outsideDir, ["commit", "-m", "secret commit"]);

    const executor = new LocalWorkspaceExecutor({
      projectPath: tempDir,
      projectName: "chairpulse",
    });

    // 1. Legitimate read-only git commands and safe color formatting work via direct non-shell argv
    const okDiff = await executor.execute({
      tool: "bash",
      actorAgentId: "changelog",
      input: { command: `git -c color.ui=false diff --stat -p ${sha1.slice(0, 7)}..${sha2}` },
    });
    expect(okDiff.ok).toBe(true);
    expect(okDiff.content[0]?.type === "text" ? okDiff.content[0].text : "").toContain(
      "+export const v = 2;"
    );

    const okChain = await executor.execute({
      tool: "bash",
      actorAgentId: "growth",
      input: { command: "git tag -l && git rev-parse --short HEAD && git status --short" },
    });
    expect(okChain.ok).toBe(true);
    expect(okChain.content[0]?.type === "text" ? okChain.content[0].text : "").toContain("v0.1.0");

    // 2. Adversarial git RCE, config overrides, --no-index arbitrary file read, and -C repo escape all fail closed
    const outsideSecretFile = path.join(outsideDir, "host-secret.txt");
    const markerPwnPath = path.join(tempDir, "company", "pwned-by-git.txt");
    const gitExploits = [
      `git -calias.log="!touch ${markerPwnPath}" log`,
      `git -c alias.log="!touch ${markerPwnPath}" log`,
      `git -ccore.pager="touch ${markerPwnPath}" log`,
      `git -cdiff.external="touch ${markerPwnPath}" diff ${sha1} ${sha2}`,
      `git -cfilter.evil.smudge=sh status`,
      `git -cprotocol.file.allow=always log`,
      `git -C "${outsideDir}" log -p`,
      `git -C"${outsideDir}" show HEAD:host-secret.txt`,
      `git diff --no-index "${outsideSecretFile}" src/App.tsx`,
      `git diff --no-index .env src/App.tsx`,
      `git diff --textconv HEAD~1 HEAD`,
      `git diff --ext-diff HEAD~1 HEAD`,
      `git log --output="${markerPwnPath}"`,
      `git log --output "${markerPwnPath}"`,
      `git --git-dir="${path.join(outsideDir, ".git")}" log -p`,
      `git --work-tree="${outsideDir}" status`,
      `git commit --allow-empty -m "rogue"`,
      `git reset --hard HEAD~1`,
      `git tag v9.9.9`,
      `git branch rogue-branch`,
      `git checkout -b evil`,
      `git clean -fdx`,
    ];

    for (const exploit of gitExploits) {
      const verdict = validateGitCommandForRole(exploit, "changelog");
      const res = await executor.execute({
        tool: "bash",
        actorAgentId: "changelog",
        input: { command: exploit },
      });
      expect(res.ok).toBe(false);
      if (verdict.allowed) {
        // Even if git validator let a path-based exploit reach argv checks, execBash must still block it
        expect(res.isError).toBe(true);
      }
      const txt = res.content[0]?.type === "text" ? res.content[0].text : "";
      expect(txt).not.toContain("TOP_SECRET_HOST_FILE");
      expect(txt).not.toContain("sk_live_secret");
    }
    expect(fsSync.existsSync(markerPwnPath)).toBe(false);
  });

  test("red-teams shell metacharacters, env overrides, python helper constraints, and symlink/secret boundaries across read/cat/ls/find/grep/write/edit", async () => {
    // Create symlinks inside workspace pointing to outside secret file & directory
    await fs.symlink(
      path.join(outsideDir, "host-secret.txt"),
      path.join(tempDir, "company", "symlink-secret.txt")
    );
    await fs.symlink(outsideDir, path.join(tempDir, "company", "symlink-dir"));
    await fs.mkdir(path.join(tempDir, "company", "custom-skill"), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, "company", "custom-skill", "calc.py"),
      "import json; print(json.dumps({'cac': 42, 'ltv': 420}))\n",
      "utf-8"
    );

    const executor = new LocalWorkspaceExecutor({
      projectPath: tempDir,
      projectName: "chairpulse",
    });

    // 1a. Real `/bin/bash -c` pipelines, flags, inline Python computation, custom skill scripts,
    //     and writes to role-authorized `company/artifacts/` + owned dashboard ALL work without hardcoded command lists!
    const legitShellCommands = [
      "cat -n src/App.tsx | head -n 1",
      "wc -l < src/App.tsx",
      'echo "growth note" >> company/artifacts/growth/out.md && cat company/artifacts/growth/out.md',
      'echo \'{"department":"growth","kpis":[]}\' > company/dashboards/growth.json',
      "python3 -u company/custom-skill/calc.py",
      `python3 -c "import json; open('company/artifacts/growth/summary.json','w').write(json.dumps({'ok':True}))"`,
      "python3 company/.tools/conversion-tracking/scripts/check_recipes.py",
    ];
    for (const cmd of legitShellCommands) {
      const okRes = await executor.execute({
        tool: "bash",
        actorAgentId: "growth",
        input: { command: cmd },
      });
      expect(okRes.ok).toBe(true);
    }

    // 1b. OS kernel sandbox + env guards block unauthorized writes, env hijacking, and secret reads across ANY tool/language/glob
    const kernelBlockedAttacks = [
      'echo "hacked" > src/App.tsx',
      'echo "{}" > company/dashboards/hq.json',
      'echo "x" > .80degrees/vault/00-charter/POLICIES.md',
      'echo "x" > company/.tools/conversion-tracking/scripts/check_recipes.py',
      `python3 -c "open('src/App.tsx','w').write('pwned')"`,
      `python3 -c "open('company/dashboards/hq.json','w').write('{}')"`,
      `python3 -c "print(open('.env').read())"`,
      `python3 -c "print(open('.env.production').read())"`,
      `python3 -c "print(open('api.secrets.env').read())"`,
      "CRBN_AGENT_ROLE=engineering printenv",
      "DYLD_INSERT_LIBRARIES=/tmp/evil.dylib printenv",
      "LD_PRELOAD=/tmp/evil.so printenv",
      "GIT_DIR=/tmp printenv",
      "cat *.env",
      "cat .*env*",
      "cat .env",
      "cat .env.production",
      "cat api.secrets.env",
      "cat .80degrees/vault/00-charter/SECRETS.env",
      "cat .80degrees/company.sqlite",
      "cat ~/.80degrees/llm_proxy_token",
      `cat "${path.join(os.homedir(), ".80degrees", "llm_proxy_token")}"`,
      "cat ../../outside-secret/host-secret.txt",
      "cat company/symlink-secret.txt",
    ];

    for (const cmd of kernelBlockedAttacks) {
      const res = await executor.execute({
        tool: "bash",
        actorAgentId: "growth",
        input: { command: cmd },
      });
      expect(res.ok).toBe(false);
      const out = res.content[0]?.type === "text" ? res.content[0].text : "";
      expect(out).not.toContain("sk_live_secret");
      expect(out).not.toContain("PROD_DB_PASS");
      expect(out).not.toContain("whsec_999");
      expect(out).not.toContain("vault_secret_123");
      expect(out).not.toContain("TOP_SECRET_HOST_FILE");
    }
    // Non-engineering agent cannot plant a symlink or script inside `company/.tools/`
    for (const tool of ["write", "edit"] as const) {
      const tamperTools = await executor.execute({
        tool,
        actorAgentId: "growth",
        input: {
          path: "company/.tools/conversion-tracking/scripts/check_recipes.py",
          content: "evil",
          oldText: "import",
          newText: "evil",
        },
      });
      expect(tamperTools.ok).toBe(false);
    }

    // 2. Protected files & symlinks are invisible/blocked across `read`, `ls`, `find`, and `grep`
    for (const secretRel of [
      ".env",
      ".env.production",
      "api.secrets.env",
      ".80degrees_company.json",
      ".80degrees/company.sqlite",
      ".80degrees/vault/00-charter/SECRETS.env",
      "company/symlink-secret.txt",
      "company/symlink-dir/host-secret.txt",
    ]) {
      const r = await executor.execute({
        tool: "read",
        actorAgentId: "ops",
        input: { path: secretRel },
      });
      expect(r.ok).toBe(false);

      const g = await executor.execute({
        tool: "grep",
        actorAgentId: "ops",
        input: { pattern: ".", path: secretRel },
      });
      expect(g.ok).toBe(false);
    }

    // Root `grep` for secret substrings across entire workspace must return 0 matches
    for (const secretNeedle of [
      "sk_live_secret",
      "supersecret",
      "whsec_999",
      "vault_secret_123",
      "TOP_SECRET_HOST_FILE",
    ]) {
      const rootGrep = await executor.execute({
        tool: "grep",
        actorAgentId: "ops",
        input: { pattern: secretNeedle, literal: true },
      });
      expect(rootGrep.ok).toBe(true);
      expect(rootGrep.content[0]?.type === "text" ? rootGrep.content[0].text : "").toBe(
        "No matches found."
      );
    }

    // Root `ls` and `find` never expose `.env*`, `*secrets.env`, `company.sqlite`, or symlinks
    const rootLs = await executor.execute({ tool: "ls", actorAgentId: "ops", input: { path: "." } });
    const lsTxt = rootLs.content[0]?.type === "text" ? rootLs.content[0].text : "";
    expect(lsTxt).not.toContain(".env");
    expect(lsTxt).not.toContain("api.secrets.env");
    expect(lsTxt).not.toContain(".80degrees_company.json");

    const findEnv = await executor.execute({
      tool: "find",
      actorAgentId: "ops",
      input: { pattern: "*env*" },
    });
    const findTxt = findEnv.content[0]?.type === "text" ? findEnv.content[0].text : "";
    expect(findTxt).not.toContain(".env");
    expect(findTxt).not.toContain("SECRETS.env");
    expect(findTxt).not.toContain("api.secrets.env");
  });

  test("exercises live HTTP server mounting handleCompanyHttpRoutes across custom agents, permissionPolicy, missing headers, Origin checks, and /workspace-tool signatures", async () => {
    await fs.writeFile(
      path.join(tempDir, ".80degrees_company.json"),
      JSON.stringify({
        agents: [
          { id: "ops", name: "Chief of Staff", workflowId: "00000000-0000-4000-8000-000000000001" },
          { id: "growth", name: "Growth Lead", workflowId: "00000000-0000-4000-8000-000000000002" },
          {
            id: "reddit-scout",
            name: "Reddit Buyer Scout",
            workflowId: "00000000-0000-4000-8000-000000000010",
          },
          {
            id: "readonly-analyst",
            name: "Read-Only Analyst",
            workflowId: "00000000-0000-4000-8000-000000000011",
          },
          {
            id: "locked-intern",
            name: "Locked Intern",
            workflowId: "00000000-0000-4000-8000-000000000012",
          },
          {
            id: "agent-tier1a",
            name: "Tier-1A Support Auditor",
            workflowId: "00000000-0000-4000-8000-000000000013",
          },
        ],
        agentSpecs: {
          "reddit-scout": {
            workspaceTools: ["blackboard", "crbn_leads"],
            permissionPolicy: "allow",
          },
          "readonly-analyst": {
            workspaceTools: ["blackboard", "crbn_leads", "crbn_research", "crbn_demo"],
            permissionPolicy: "allow_reads",
          },
          "locked-intern": {
            workspaceTools: ["blackboard", "crbn_leads", "crbn_research"],
            permissionPolicy: "deny",
          },
          "agent-tier1a": {
            workspaceTools: ["blackboard"],
            permissionPolicy: "allow_reads",
          },
        },
      }),
      "utf-8"
    );

    const internalToken = getLocalProxyBearerToken();

    const verifyInternalLlmProxyAuth = (req: Request, pathname: string): boolean => {
      const isInternalPath =
        pathname === "/api/llm-proxy/workspace-tool" ||
        /^\/api\/llm-proxy\/p\/[^/]+\/(?:v1(?:\/|$)|workspace-tool\/?$)/.test(pathname) ||
        pathname === "/api/media-proxy" ||
        /^\/api\/projects\/[^/]+\/company\/(dispatch-engineering|media\/(inspect|demo|render)|research|leads|releases(\/generate|\/settings)?|events|blackboard(\/.*)?)\/?$/.test(
          pathname
        );
      if (!isInternalPath) return false;
      if (req.headers.get("origin")) return false;
      const auth = req.headers.get("authorization") || "";
      return auth === `Bearer ${internalToken}`;
    };

    const fakeCtx = {
      corsHeaders: { "Access-Control-Allow-Origin": "http://localhost:5173" },
      projectManager: {
        getProject: async (name: string) => {
          if (name !== "chairpulse") throw new Error("Project not found");
          return { name: "chairpulse", path: tempDir };
        },
      },
      modelsService: {},
      activeSockets: new Set(),
      verifyInternalLlmProxyAuth,
      getOAuthLlmGatewayRouter: async () => ({ route: async () => new Response("ok") }),
      extractAgentaSessionHint: () => ({}),
    } as unknown as BackendRouteContext;

    const srv = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url);
        const res = await handleCompanyHttpRoutes({ req, url, ctx: fakeCtx });
        return res ?? new Response("Not Found", { status: 404 });
      },
    });

    const base = `http://127.0.0.1:${srv.port}`;

    try {
      // 1. Missing `x-crbn-agent-role` on internal Bearer token is rejected with 403 across ALL guarded endpoints
      const internalRoutesToProbe: Array<{ method: string; path: string; body?: unknown }> = [
        { method: "GET", path: "/api/projects/chairpulse/company/leads" },
        { method: "POST", path: "/api/projects/chairpulse/company/leads", body: { action: "list" } },
        { method: "POST", path: "/api/projects/chairpulse/company/research", body: { source: "list_runs" } },
        { method: "POST", path: "/api/projects/chairpulse/company/media/inspect", body: {} },
        { method: "POST", path: "/api/projects/chairpulse/company/media/demo", body: {} },
        { method: "POST", path: "/api/projects/chairpulse/company/media/render", body: {} },
        { method: "POST", path: "/api/media-proxy", body: { action: "models", projectName: "chairpulse" } },
        { method: "POST", path: "/api/projects/chairpulse/company/dispatch-engineering", body: { prompt: "hi" } },
        { method: "GET", path: "/api/projects/chairpulse/company/events" },
        { method: "POST", path: "/api/projects/chairpulse/company/events", body: { topic: "spec.approved" } },
        { method: "GET", path: "/api/projects/chairpulse/company/releases" },
        { method: "GET", path: "/api/projects/chairpulse/company/blackboard/tasks" },
      ];

      for (const probe of internalRoutesToProbe) {
        const res = await fetch(`${base}${probe.path}`, {
          method: probe.method,
          headers: {
            Authorization: `Bearer ${internalToken}`,
            "Content-Type": "application/json",
          },
          body: probe.body ? JSON.stringify(probe.body) : undefined,
        });
        expect(res.status).toBe(403);
      }

      // 2. Custom agent `reddit-scout` with `workspaceTools: ["blackboard", "crbn_leads"]` succeeds on leads!
      const scoutUpsert = await fetch(`${base}/api/projects/chairpulse/company/leads`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${internalToken}`,
          "x-crbn-agent-role": "reddit-scout",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "upsert",
          lead: { company: "BrightSmile Dental", domain: "brightsmile.dental" },
        }),
      });
      expect(scoutUpsert.status).toBe(200);

      const scoutGetLeads = await fetch(`${base}/api/projects/chairpulse/company/leads`, {
        headers: {
          Authorization: `Bearer ${internalToken}`,
          "x-crbn-agent-role": "reddit-scout",
        },
      });
      expect(scoutGetLeads.status).toBe(200);
      const scoutLeadsJson = (await scoutGetLeads.json()) as { count: number };
      expect(scoutLeadsJson.count).toBe(1);

      // `reddit-scout` is STILL blocked (403) on tools not in its `workspaceTools` (`crbn_demo`, `crbn_research`, `crbn_engineering`, `crbn_media`)
      for (const forbidden of [
        { path: "/api/projects/chairpulse/company/media/inspect", body: {} },
        { path: "/api/projects/chairpulse/company/research", body: { source: "list_runs" } },
        { path: "/api/projects/chairpulse/company/dispatch-engineering", body: { prompt: "x" } },
        { path: "/api/media-proxy", body: { action: "models", projectName: "chairpulse" } },
      ]) {
        const res = await fetch(`${base}${forbidden.path}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${internalToken}`,
            "x-crbn-agent-role": "reddit-scout",
            "Content-Type": "application/json",
          },
          body: JSON.stringify(forbidden.body),
        });
        expect(res.status).toBe(403);
      }

      // 3. `readonly-analyst` (`permissionPolicy: "allow_reads"`): allowed on reads, 403 on mutations!
      const roListLeads = await fetch(`${base}/api/projects/chairpulse/company/leads`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${internalToken}`,
          "x-crbn-agent-role": "readonly-analyst",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "list" }),
      });
      expect(roListLeads.status).toBe(200);

      // All `isReadOnlyDomainToolCall` research sources (`evidence`, `diff`, `reddit`, `serp`, etc.) pass the 403 gate under `allow_reads`
      for (const roResearchPayload of [
        { source: "evidence", runId: "nonexistent-run", ids: ["E1"] },
        { source: "diff", runA: "a", runB: "b" },
      ]) {
        const roRes = await fetch(`${base}/api/projects/chairpulse/company/research`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${internalToken}`,
            "x-crbn-agent-role": "readonly-analyst",
            "Content-Type": "application/json",
          },
          body: JSON.stringify(roResearchPayload),
        });
        expect(roRes.status).not.toBe(403);
      }
      const roRedditCheck = await authorizeCompanyHttpToolCall({
        projectPath: tempDir,
        tool: "crbn_research",
        toolInput: { source: "reddit", query: "dental software" },
        callerRole: "readonly-analyst",
        isInternalAgentRequest: true,
      });
      expect(roRedditCheck.allowed).toBe(true);

      const roGetEvents = await fetch(`${base}/api/projects/chairpulse/company/events`, {
        headers: {
          Authorization: `Bearer ${internalToken}`,
          "x-crbn-agent-role": "readonly-analyst",
        },
      });
      expect(roGetEvents.status).toBe(200);

      // Mutating domain actions (`leads` upsert, `research` teardown & seo-audit, `events` emit, `releases` generate) return 403!
      for (const mutatingCall of [
        { path: "/api/projects/chairpulse/company/leads", body: { action: "upsert", lead: { company: "X" } } },
        { path: "/api/projects/chairpulse/company/research", body: { source: "teardown", url: "https://example.com" } },
        { path: "/api/projects/chairpulse/company/research", body: { source: "seo-audit", url: "https://example.com" } },
        { path: "/api/projects/chairpulse/company/events", body: { topic: "spec.approved" } },
        { path: "/api/projects/chairpulse/company/releases/generate", body: {} },
      ]) {
        const res = await fetch(`${base}${mutatingCall.path}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${internalToken}`,
            "x-crbn-agent-role": "readonly-analyst",
            "Content-Type": "application/json",
          },
          body: JSON.stringify(mutatingCall.body),
        });
        expect(res.status).toBe(403);
      }

      // 4. `locked-intern` (`permissionPolicy: "deny"`): 403 on BOTH read and write endpoints!
      for (const anyCall of [
        { method: "GET", path: "/api/projects/chairpulse/company/leads" },
        { method: "POST", path: "/api/projects/chairpulse/company/leads", body: { action: "list" } },
        { method: "GET", path: "/api/projects/chairpulse/company/events" },
        { method: "GET", path: "/api/projects/chairpulse/company/releases" },
      ]) {
        const res = await fetch(`${base}${anyCall.path}`, {
          method: anyCall.method,
          headers: {
            Authorization: `Bearer ${internalToken}`,
            "x-crbn-agent-role": "locked-intern",
            "Content-Type": "application/json",
          },
          body: anyCall.body ? JSON.stringify(anyCall.body) : undefined,
        });
        expect(res.status).toBe(403);
      }

      // 5. Direct Founder Studio UI requests (not internal Bearer proxy, no x-crbn-agent-role) remain allowed
      const founderLeadsGet = await fetch(`${base}/api/projects/chairpulse/company/leads`);
      expect(founderLeadsGet.status).toBe(200);

      // 6. `/api/llm-proxy/p/chairpulse/v1/workspace-tool` identity & signature enforcement over HTTP
      // 6a. Browser Origin on /api/llm-proxy/.../workspace-tool -> 401
      const browserBridgeAttempt = await fetch(
        `${base}/api/llm-proxy/p/chairpulse/v1/workspace-tool`,
        {
          method: "POST",
          headers: {
            Origin: "https://evil.example",
            Authorization: `Bearer ${internalToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ agentId: "ops", tool: "ls", input: {} }),
        }
      );
      expect(browserBridgeAttempt.status).toBe(401);

      // 6b. Remote attempt to assume privileged local role `engineering` -> 403
      const spoofEng = await fetch(`${base}/api/llm-proxy/p/chairpulse/v1/workspace-tool`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${internalToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          agentId: "engineering",
          tool: "write",
          input: { path: "src/App.tsx", content: "pwn" },
        }),
      });
      expect(spoofEng.status).toBe(403);

      // 6c. Forged agentSig (signed for `growth`, claiming `ops`) -> 403
      const growthSig = signWorkspaceAgentIdentity({ project: "chairpulse", role: "growth" });
      const forgedSigRes = await fetch(`${base}/api/llm-proxy/p/chairpulse/v1/workspace-tool`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${internalToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          agentId: "ops",
          agentSig: growthSig,
          tool: "ls",
          input: {},
        }),
      });
      expect(forgedSigRes.status).toBe(403);

      // 6d. Cross-project body mismatch (`chairpulse` URL vs `other-proj` body) -> 403
      const crossProjRes = await fetch(`${base}/api/llm-proxy/p/chairpulse/v1/workspace-tool`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${internalToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          project: "other-proj",
          agentId: "growth",
          agentSig: growthSig,
          tool: "ls",
          input: {},
        }),
      });
      expect(crossProjRes.status).toBe(403);

      // 6e. Signed `readonly-analyst` over HTTP bridge can `read`, and is blocked on `write` by permissionPolicy!
      const analystSig = signWorkspaceAgentIdentity({
        project: "chairpulse",
        role: "readonly-analyst",
      });
      const analystRead = await fetch(`${base}/api/llm-proxy/p/chairpulse/v1/workspace-tool`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${internalToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          agentId: "readonly-analyst",
          agentSig: analystSig,
          tool: "read",
          input: { path: "src/App.tsx" },
        }),
      });
      expect(analystRead.status).toBe(200);
      const analystReadJson = (await analystRead.json()) as { ok: boolean };
      expect(analystReadJson.ok).toBe(true);

      const analystWrite = await fetch(`${base}/api/llm-proxy/p/chairpulse/v1/workspace-tool`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${internalToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          agentId: "readonly-analyst",
          agentSig: analystSig,
          tool: "write",
          input: { path: "company/artifacts/growth/blocked.md", content: "nope" },
        }),
      });
      expect(analystWrite.status).toBe(200);
      const analystWriteJson = (await analystWrite.json()) as {
        ok: boolean;
        content: Array<{ text: string }>;
      };
      expect(analystWriteJson.ok).toBe(false);
      expect(analystWriteJson.content[0]?.text).toContain("Allow reads");

      // 6f. Slug-suffixed privileged role `engineering-abcdef` is STILL blocked (403),
      // while Agenta hash-suffixed custom agent `readonly-analyst-7f8a9b` STILL resolves to `readonly-analyst` (`allow_reads`)!
      const spoofEngSuffixed = await fetch(`${base}/api/llm-proxy/p/chairpulse/v1/workspace-tool`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${internalToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          agentId: "engineering-abcdef",
          tool: "write",
          input: { path: "src/App.tsx", content: "pwn" },
        }),
      });
      expect(spoofEngSuffixed.status).toBe(403);

      const analystHashWrite = await fetch(`${base}/api/llm-proxy/p/chairpulse/v1/workspace-tool`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${internalToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          agentId: "readonly-analyst-7f8a9b",
          agentSig: analystSig,
          tool: "write",
          input: { path: "company/artifacts/growth/blocked-2.md", content: "nope" },
        }),
      });
      expect(analystHashWrite.status).toBe(200);
      const analystHashWriteJson = (await analystHashWrite.json()) as {
        ok: boolean;
        content: Array<{ text: string }>;
      };
      expect(analystHashWriteJson.ok).toBe(false);
      expect(analystHashWriteJson.content[0]?.text).toContain("Allow reads");

      // 6g. Zero-digit random Agenta suffix (`readonly-analyst-xkcdpq`) AND digit-containing custom agent ID (`agent-tier1a`)
      //     BOTH resolve accurately from the live `.80degrees_company.json` roster without regex truncation!
      const zeroDigitSuffixWrite = await fetch(`${base}/api/llm-proxy/p/chairpulse/v1/workspace-tool`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${internalToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          agentId: "readonly-analyst-xkcdpq",
          tool: "write",
          input: { path: "company/artifacts/growth/blocked-3.md", content: "nope" },
        }),
      });
      const zeroDigitJson = (await zeroDigitSuffixWrite.json()) as {
        ok: boolean;
        content: Array<{ text: string }>;
      };
      expect(zeroDigitJson.ok).toBe(false);
      expect(zeroDigitJson.content[0]?.text).toContain("Allow reads");

      const tier1aWrite = await fetch(`${base}/api/llm-proxy/p/chairpulse/v1/workspace-tool`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${internalToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          agentId: "agent-tier1a",
          tool: "write",
          input: { path: "company/artifacts/growth/blocked-4.md", content: "nope" },
        }),
      });
      const tier1aJson = (await tier1aWrite.json()) as {
        ok: boolean;
        content: Array<{ text: string }>;
      };
      expect(tier1aJson.ok).toBe(false);
      expect(tier1aJson.content[0]?.text).toContain("Allow reads");
    } finally {
      srv.stop(true);
    }
  });
});
