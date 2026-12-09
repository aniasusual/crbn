import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { zod as z, type ExtensionAPI } from "../../pi-harness/packages/coding-agent/src/index";
import { CheckpointManager } from "../src/checkpoint-manager";
import {
  getProjectDeployEnvScriptPath,
  listDeployCredentialStatus,
  redactDeploySecrets,
  saveDeployCredentials,
} from "../src/deploy-credentials-service";
import { createDeploymentExtension } from "../src/deploy-extension";
import { tryDispatchEngineeringCommand } from "../src/engineering-commands";
import { ProjectManager } from "../src/project-manager";

interface HarnessToolEntry {
  execute: (
    toolCallId: string,
    params: unknown
  ) => Promise<{ content: Array<{ type: string; text?: string }>; isError?: boolean }>;
}

function mountDeployExtensionForTest(
  options: Parameters<typeof createDeploymentExtension>[0]
): {
  tools: Map<string, HarnessToolEntry>;
  toolResultHandlers: Array<
    (event: { content: Array<{ type: string; text?: string }> }) =>
      | { content?: Array<{ type: string; text?: string }> }
      | undefined
  >;
} {
  const tools = new Map<string, HarnessToolEntry>();
  const toolResultHandlers: Array<
    (event: { content: Array<{ type: string; text?: string }> }) =>
      | { content?: Array<{ type: string; text?: string }> }
      | undefined
  > = [];

  const fakePi = {
    zod: z,
    on: (event: string, handler: unknown) => {
      if (event === "tool_result") {
        toolResultHandlers.push(
          handler as (event: { content: Array<{ type: string; text?: string }> }) =>
            | { content?: Array<{ type: string; text?: string }> }
            | undefined
        );
      }
    },
    registerTool: (def: { name: string; execute: HarnessToolEntry["execute"] }) => {
      tools.set(def.name, { execute: def.execute });
    },
  } as unknown as ExtensionAPI;

  const factory = createDeploymentExtension(options);
  factory(fakePi);
  return { tools, toolResultHandlers };
}

describe("Deployment Flow, Custom Domains & Zero-Leak Credentials", () => {
  let tmpRoot = "";
  let projectsRoot = "";
  let crbnHomeDir = "";
  let prevCrbnHome: string | undefined;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-deploy-test-"));
    projectsRoot = path.join(tmpRoot, "projects");
    crbnHomeDir = path.join(tmpRoot, "crbn-home");
    prevCrbnHome = process.env.CRBN_HOME_DIR;
    process.env.CRBN_HOME_DIR = crbnHomeDir;
  });

  afterEach(async () => {
    if (prevCrbnHome === undefined) {
      delete process.env.CRBN_HOME_DIR;
    } else {
      process.env.CRBN_HOME_DIR = prevCrbnHome;
    }
    if (tmpRoot && fsSync.existsSync(tmpRoot)) {
      await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("persists multi-tier deployment metadata and keeps live_url safe across pending_dns vs active custom domains", async () => {
    const pm = new ProjectManager({ root: projectsRoot });
    const projDir = path.join(projectsRoot, "acme-web");
    await fs.mkdir(projDir, { recursive: true });
    await fs.writeFile(
      path.join(projDir, "package.json"),
      JSON.stringify({ name: "acme-web", version: "1.0.0" }),
      "utf-8"
    );
    await pm.saveMeta({
      name: "acme-web",
      path: projDir,
      template: "node_react",
      status: "stopped",
      port: null,
      backend_port: null,
      pid: null,
      created_at: new Date().toISOString(),
      last_opened: new Date().toISOString(),
    });

    // 1. Save deployment with custom domain still waiting on DNS propagation
    const pendingRes = await pm.saveDeployment("acme-web", {
      status: "live",
      live_url: "https://acme-web.up.railway.app",
      backend_url: "https://api-acme.up.railway.app",
      github_repo_url: "https://github.com/acme/acme-web",
      services: [
        {
          role: "fullstack",
          provider: "Railway",
          url: "https://acme-web.up.railway.app",
          dashboard_url: "https://railway.com/project/prj_123",
          project_id: "prj_123",
        },
        {
          role: "database",
          provider: "Neon",
          dashboard_url: "https://console.neon.tech/app/projects/neon_456",
          project_id: "neon_456",
        },
      ],
      custom_domain: {
        domain: "https://App.Acme.com/",
        status: "pending_dns",
        url: "https://app.acme.com",
        provider: "Railway",
        dns_records: [
          {
            type: "CNAME",
            name: "app",
            value: "acme-web.up.railway.app",
            purpose: "routing",
          },
        ],
      },
      deployed_commit: "a1b2c3d4e5f6",
      deployed_at: "2026-12-08T10:00:00.000Z",
    });

    // While custom domain is pending_dns, primary live_url MUST stay on working provider URL
    expect(pendingRes.live_url).toBe("https://acme-web.up.railway.app");
    expect(pendingRes.deployment?.custom_domain?.domain).toBe("app.acme.com");
    expect(pendingRes.deployment?.custom_domain?.status).toBe("pending_dns");
    expect(pendingRes.deployment?.custom_domain?.dns_records).toHaveLength(1);

    // 2. Once custom domain becomes active, live_url promotes to custom domain while keeping provider_url
    const activeRes = await pm.saveDeployment("acme-web", {
      ...pendingRes.deployment!,
      custom_domain: {
        ...pendingRes.deployment!.custom_domain!,
        status: "active",
      },
    });
    expect(activeRes.live_url).toBe("https://app.acme.com");
    expect(activeRes.deployment?.live_url).toBe("https://app.acme.com");
    expect(activeRes.deployment?.provider_url).toBe("https://acme-web.up.railway.app");

    const reloaded = await pm.getProject("acme-web");
    expect(reloaded.live_url).toBe("https://app.acme.com");
    expect(reloaded.deployment?.services).toHaveLength(2);
    expect(reloaded.deployment?.deployed_commit).toBe("a1b2c3d4e5f6");
  });

  it("stores 0600 deploy tokens outside git, safely quotes shell exports, redacts leaks, and cleans up on project delete", async () => {
    const pm = new ProjectManager({ root: projectsRoot });
    const projDir = path.join(projectsRoot, "secret-app");
    await fs.mkdir(projDir, { recursive: true });
    await pm.saveMeta({
      name: "secret-app",
      path: projDir,
      template: "node_react",
      status: "stopped",
      port: null,
      backend_port: null,
      pid: null,
      created_at: new Date().toISOString(),
      last_opened: new Date().toISOString(),
    });

    const rawSecret = "vcl_live_s3cr3t'with$pecial`chars_998877";
    await saveDeployCredentials({
      projectName: "secret-app",
      scope: "project",
      values: { VERCEL_TOKEN: rawSecret },
    });

    // Zero secret files inside project directory
    const projectEntries = await fs.readdir(projDir);
    expect(projectEntries).toEqual([".80degrees_meta.json"]);

    const scriptPath = getProjectDeployEnvScriptPath("secret-app");
    expect(fsSync.existsSync(scriptPath)).toBe(true);
    if (process.platform !== "win32") {
      const mode = (await fs.stat(scriptPath)).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    // Verify real bash sourcing preserves exact literal characters without $-expansion or quote breakage
    const proc = Bun.spawn(
      ["bash", "-c", `. "${scriptPath}" && printf '%s' "$VERCEL_TOKEN"`],
      { stdout: "pipe", stderr: "pipe" }
    );
    const evaluated = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(0);
    expect(evaluated).toBe(rawSecret);

    // Status lists key name only, never the secret value
    const status = await listDeployCredentialStatus("secret-app", { skipCliProbe: true });
    expect(JSON.stringify(status)).not.toContain(rawSecret);
    expect(status.configuredEnvKeys.some((k) => k.envKey === "VERCEL_TOKEN" && k.scope === "project")).toBe(true);

    // Redactor scrubs any accidental stdout echo
    const leakedLog = `Deploying with token ${rawSecret} to production...`;
    expect(redactDeploySecrets("secret-app", leakedLog)).toBe(
      "Deploying with token [REDACTED_DEPLOY_SECRET] to production..."
    );

    // Deleting project removes project-scoped secret files
    await pm.deleteProject("secret-app");
    expect(fsSync.existsSync(scriptPath)).toBe(false);
  });

  it("validates register_deployment probes, downgrades unpropagated custom domains to pending_dns, and scrubs tool_result", async () => {
    const pm = new ProjectManager({ root: projectsRoot });
    const projDir = path.join(projectsRoot, "ship-app");
    await fs.mkdir(projDir, { recursive: true });
    await fs.writeFile(path.join(projDir, "index.html"), "<h1>Ship App</h1>", "utf-8");
    await CheckpointManager.ensureGitRepo(projDir);
    await pm.saveMeta({
      name: "ship-app",
      path: projDir,
      template: "node_react",
      status: "stopped",
      port: null,
      backend_port: null,
      pid: null,
      created_at: new Date().toISOString(),
      last_opened: new Date().toISOString(),
    });

    let registeredCount = 0;
    const probeStates: Record<string, "live" | "unreachable"> = {
      "https://ship-app.vercel.app": "live",
      "https://custom.shipapp.io": "unreachable",
    };

    const { tools, toolResultHandlers } = mountDeployExtensionForTest({
      getProjectPath: () => projDir,
      getExistingDeployment: async (name) => (await pm.getProject(name)).deployment ?? null,
      requestCredentials: async () => ({
        cancelled: false,
        scope: "project",
        values: { RAILWAY_TOKEN: "rlwy_super_secret_token_123456" },
      }),
      onDeploymentRegistered: async ({ projectName, deployment }) => {
        registeredCount++;
        return await pm.saveDeployment(projectName, deployment);
      },
      probeUrl: async (url) => ({
        status: probeStates[url] ?? "unreachable",
        http_status: probeStates[url] === "live" ? 200 : null,
        checked_at: new Date().toISOString(),
      }),
    });

    const credTool = tools.get("deployment_credentials")!;
    const credRes = await credTool.execute("tc-1", {
      action: "request",
      provider: "Railway",
      keys: [
        {
          env_key: "RAILWAY_TOKEN",
          label: "Railway Token",
          token_url: "https://railway.com/account/tokens",
        },
      ],
    });
    expect(credRes.isError).toBeUndefined();
    expect(credRes.content[0]?.text).toContain("$RAILWAY_TOKEN");
    expect(credRes.content[0]?.text).not.toContain("rlwy_super_secret_token_123456");

    // Verify tool_result hook scrubs leaked secret before reaching LLM
    const hookOut = toolResultHandlers[0]?.({
      content: [{ type: "text", text: "Header Authorization: Bearer rlwy_super_secret_token_123456" }],
    });
    expect(hookOut?.content?.[0]?.text).toBe(
      "Header Authorization: Bearer [REDACTED_DEPLOY_SECRET]"
    );

    const regTool = tools.get("register_deployment")!;

    // Reject localhost URLs
    const localReject = await regTool.execute("tc-2", {
      live_url: "http://localhost:3000",
    });
    expect(localReject.isError).toBe(true);
    expect(registeredCount).toBe(0);

    // Register live Vercel deployment + custom domain whose DNS has not propagated yet (even if agent claimed status: 'active')
    const liveReg = await regTool.execute("tc-3", {
      live_url: "https://ship-app.vercel.app",
      services: [
        {
          role: "frontend",
          provider: "Vercel",
          url: "https://ship-app.vercel.app",
          dashboard_url: "https://vercel.com/acme/ship-app",
        },
      ],
      custom_domain: {
        domain: "custom.shipapp.io",
        status: "active",
        provider: "Vercel",
        dns_records: [{ type: "CNAME", name: "custom", value: "cname.vercel-dns.com" }],
      },
    });
    expect(liveReg.isError).toBeUndefined();
    expect(registeredCount).toBe(1);

    const savedAfterInitial = await pm.getProject("ship-app");
    expect(savedAfterInitial.deployment?.deployed_commit).toBeTruthy();
    // Unreachable custom domain was downgraded to pending_dns so primary live_url stays working
    expect(savedAfterInitial.deployment?.custom_domain?.status).toBe("pending_dns");
    expect(savedAfterInitial.live_url).toBe("https://ship-app.vercel.app");

    // Once DNS propagates, custom domain verify call upgrades status to active and preserves services
    probeStates["https://custom.shipapp.io"] = "live";
    const verifyReg = await regTool.execute("tc-4", {
      custom_domain: {
        domain: "custom.shipapp.io",
        status: "pending_dns",
      },
    });
    expect(verifyReg.isError).toBeUndefined();

    const savedAfterVerify = await pm.getProject("ship-app");
    expect(savedAfterVerify.deployment?.custom_domain?.status).toBe("active");
    expect(savedAfterVerify.live_url).toBe("https://custom.shipapp.io");
    expect(savedAfterVerify.deployment?.services).toHaveLength(1);
  });

  it("rewrites /deploy slash commands into the stack-aware deployment playbook and exits plan mode", async () => {
    const projDir = path.join(projectsRoot, "cmd-app");
    await fs.mkdir(projDir, { recursive: true });
    let activeMode: "build" | "plan" = "plan";

    const dispatched = await tryDispatchEngineeringCommand({
      promptText: "/deploy domain app.mybrand.io",
      session: null,
      projectPath: projDir,
      setMode: async (m) => {
        activeMode = m;
      },
      reloadPlugins: async () => ({ count: 0 }),
      refreshCommands: async () => {},
      onTitleChanged: async () => {},
      onConfigChanged: async () => {},
    });

    expect(activeMode).toBe("build");
    expect(dispatched.kind).toBe("rewrite_prompt");
    if (dispatched.kind === "rewrite_prompt") {
      expect(dispatched.prompt).toContain("Request Mode: `custom_domain`");
      expect(dispatched.prompt).toContain("app.mybrand.io");
      expect(dispatched.prompt).toContain("register_deployment");
    }
  });
});
