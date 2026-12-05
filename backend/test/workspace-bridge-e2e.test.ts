import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { startCrbnGatewayServer } from "../../gateway/src/server";
import {
  LocalWorkspaceExecutor,
  type WorkspaceMutationNotice,
} from "../src/company/local-workspace-executor";
import { WorkspaceTunnelManager } from "../src/company/workspace-tunnel-client";
import {
  CRBN_WORKSPACE_BRIDGE_ENV,
  decodeCrbnWorkspaceBridgeConfig,
  encodeCrbnWorkspaceBridgeConfig,
  isCrbnWorkspaceBridgeRun,
  registerCrbnWorkspaceTools,
  resolveCrbnWorkspaceBridgeFromRequest,
} from "../../../agenta/services/runner/src/extensions/crbn-workspace-bridge";

describe("End-to-End Unified Workspace Bridge (Local Executor + Cloud WebSocket Tunnel + Agenta Runner Extension)", () => {
  let tempRoot: string;
  let workspaceDir: string;
  let outsideDir: string;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-ws-bridge-e2e-"));
    workspaceDir = path.join(tempRoot, "projects", "chairpulse");
    outsideDir = path.join(tempRoot, "outside-secret");
    await fs.mkdir(path.join(workspaceDir, "src", "components"), { recursive: true });
    await fs.mkdir(path.join(workspaceDir, "public"), { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });

    await fs.writeFile(
      path.join(workspaceDir, "package.json"),
      JSON.stringify({ name: "chairpulse", dependencies: { react: "^19.0.0" } }, null, 2),
      "utf-8"
    );
    await fs.writeFile(
      path.join(workspaceDir, "index.html"),
      "<!doctype html><html><head><title>ChairPulse</title></head><body></body></html>",
      "utf-8"
    );
    await fs.writeFile(
      path.join(workspaceDir, "src", "components", "Hero.tsx"),
      "export function Hero() {\n  return <h1>Fill Empty Dental Chairs Automatically</h1>;\n}\n",
      "utf-8"
    );
    await fs.writeFile(path.join(workspaceDir, ".env"), "STRIPE_SECRET_KEY=sk_live_top_secret\n", "utf-8");
    await fs.writeFile(path.join(workspaceDir, ".env.example"), "STRIPE_SECRET_KEY=\n", "utf-8");
    await fs.writeFile(
      path.join(workspaceDir, ".80degrees_company.json"),
      JSON.stringify({ id: "comp_1", agentaApiKey: "secret_agenta_key" }),
      "utf-8"
    );
    await fs.writeFile(path.join(outsideDir, "passwd.txt"), "root:x:0:0\n", "utf-8");
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  });

  test("enforces folder lock, symlink guard, .env secret guard, and role write-scope on LocalWorkspaceExecutor", async () => {
    const mutations: WorkspaceMutationNotice[] = [];
    const executor = new LocalWorkspaceExecutor({
      projectPath: workspaceDir,
      projectName: "chairpulse",
      onFileMutated: (m) => {
        mutations.push(m);
      },
    });

    // Plant a malicious symlink inside workspace pointing outside
    await fs.symlink(
      path.join(outsideDir, "passwd.txt"),
      path.join(workspaceDir, "src", "evil-link.txt")
    );

    // 1. Secret & internal state protection
    const envRead = await executor.execute({
      tool: "read",
      input: { path: ".env" },
      actorAgentId: "growth",
    });
    expect(envRead.ok).toBe(false);
    expect(envRead.isError).toBe(true);

    // .env.example template MUST remain readable
    const envExampleRead = await executor.execute({
      tool: "read",
      input: { path: ".env.example" },
      actorAgentId: "growth",
    });
    expect(envExampleRead.ok).toBe(true);

    const stateRead = await executor.execute({
      tool: "read",
      input: { path: ".80degrees_company.json" },
      actorAgentId: "ops",
    });
    expect(stateRead.ok).toBe(false);

    // Bash shell access to .env must also be refused and host secrets scrubbed
    const prevOpenAiKey = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "sk-host-should-not-leak";
    try {
      const bashEnvCat = await executor.execute({
        tool: "bash",
        input: { command: "cat .env" },
        actorAgentId: "ops",
      });
      expect(bashEnvCat.ok).toBe(false);

      const bashPrintEnv = await executor.execute({
        tool: "bash",
        input: { command: 'printf "%s" "${OPENAI_API_KEY:-empty}"' },
        actorAgentId: "ops",
      });
      expect(bashPrintEnv.ok).toBe(true);
      expect(bashPrintEnv.content[0]).toEqual({ type: "text", text: "empty" });
    } finally {
      if (prevOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevOpenAiKey;
    }

    // 2. Traversal & symlink escape protection
    const parentEscape = await executor.execute({
      tool: "read",
      input: { path: "../../outside-secret/passwd.txt" },
      actorAgentId: "ops",
    });
    expect(parentEscape.ok).toBe(false);

    const symlinkEscape = await executor.execute({
      tool: "read",
      input: { path: "src/evil-link.txt" },
      actorAgentId: "ops",
    });
    expect(symlinkEscape.ok).toBe(false);

    // 3. Company agents can read source code, grep, find, ls, and write under company/ — but CANNOT overwrite app source code
    const heroRead = await executor.execute({
      tool: "read",
      input: { path: "src/components/Hero.tsx" },
      actorAgentId: "growth",
    });
    expect(heroRead.ok).toBe(true);
    const heroBlock = heroRead.content[0];
    expect(heroBlock?.type === "text" ? heroBlock.text : "").toContain(
      "Fill Empty Dental Chairs Automatically"
    );

    const appCodeWrite = await executor.execute({
      tool: "write",
      input: { path: "src/components/Hero.tsx", content: "hacked" },
      actorAgentId: "growth",
    });
    expect(appCodeWrite.ok).toBe(false);
    expect(await fs.readFile(path.join(workspaceDir, "src", "components", "Hero.tsx"), "utf-8")).toContain(
      "Fill Empty Dental Chairs Automatically"
    );

    // Vault ACLs: `growth` cannot overwrite Founder-owned `01-product/PRICING.md`, while `product` can write `02-specs/sms-prd.md`
    const pricingWrite = await executor.execute({
      tool: "write",
      input: { path: "01-product/PRICING.md", content: "Free forever!" },
      actorAgentId: "growth",
    });
    expect(pricingWrite.ok).toBe(false);

    const specWrite = await executor.execute({
      tool: "write",
      input: { path: "02-specs/sms-prd.md", content: "# 2-Way SMS Backfill PRD\n" },
      actorAgentId: "product",
    });
    expect(specWrite.ok).toBe(true);
    expect(
      fsSync.existsSync(path.join(workspaceDir, ".80degrees", "vault", "02-specs", "sms-prd.md"))
    ).toBe(true);

    // Dashboard write triggers mutation notice with dashboardDept="growth"
    const dashWrite = await executor.execute({
      tool: "write",
      input: {
        path: "company/dashboards/growth.json",
        content: JSON.stringify({ title: "Q4 SEO Plan", kpis: [], sections: [] }),
      },
      actorAgentId: "growth",
    });
    expect(dashWrite.ok).toBe(true);
    expect(mutations.some((m) => m.dashboardDept === "growth")).toBe(true);

    // Cross-department dashboard writes are blocked (`sales` or `changelog` cannot overwrite `finance.json`)
    const rogueDashWrite = await executor.execute({
      tool: "write",
      input: {
        path: "company/dashboards/finance.json",
        content: JSON.stringify({ title: "Clobbered", kpis: [], sections: [] }),
      },
      actorAgentId: "sales",
    });
    expect(rogueDashWrite.ok).toBe(false);

    // Owner (`finance`) CAN write `finance.json`, and `ops` CAN write `hq.json`
    const finDashWrite = await executor.execute({
      tool: "write",
      input: {
        path: "company/dashboards/finance.json",
        content: JSON.stringify({ title: "MRR & Margins", kpis: [], sections: [] }),
      },
      actorAgentId: "finance",
    });
    expect(finDashWrite.ok).toBe(true);
  });

  test("bridges Agenta Pi extension tools end-to-end through crbn-gateway WebSocket tunnel to local laptop folder and fast-fails when offline", async () => {
    const gatewayDataDir = path.join(tempRoot, "gateway-data");
    const gw = await startCrbnGatewayServer({
      port: 0,
      hostname: "127.0.0.1",
      dataDir: gatewayDataDir,
      adminKey: "gw-admin-key",
      enableRefresher: false,
      fetch: (async () => new Response(JSON.stringify({ data: [] }), { status: 200 })) as unknown as typeof fetch,
    });

    const tunnelManager = new WorkspaceTunnelManager();

    try {
      // 1. Sync tenant on crbn-gateway to mint tenant bearer token
      const syncRes = await fetch(`${gw.url}/admin/tenants/proj-chairpulse/sync`, {
        method: "POST",
        headers: {
          Authorization: "Bearer gw-admin-key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          credentials: [
            { provider: "openai", credential: { type: "api_key", key: "sk-test", source: "login" } },
          ],
        }),
      });
      expect(syncRes.status).toBe(200);
      const { bearerToken } = (await syncRes.json()) as { bearerToken: string };

      // 2. Build real Agenta AgentRunRequest & verify crbn-workspace-bridge resolves config + skips S3 mounts
      const runRequest = {
        harness: "pi_core",
        agentsMd:
          '# Growth Lead\n<!-- CRBN_AGENT_IDENTITY: {"project":"chairpulse","role":"growth","workflowId":"wf-1","name":"Growth Lead"} -->\n',
        connection: { mode: "agenta" as const, slug: "crbn-model-gateway-123" },
        modelConnection: {
          provider: "openai",
          deployment: "custom",
          credentialMode: "env" as const,
          endpoint: { baseUrl: `${gw.url}/v1` },
          credentials: [
            {
              binding: { kind: "environment" as const, name: "OPENAI_API_KEY" },
              value: bearerToken,
              usage: "opaque_http" as const,
            },
          ],
        },
      };

      expect(isCrbnWorkspaceBridgeRun(runRequest)).toBe(true);
      const resolvedBridge = resolveCrbnWorkspaceBridgeFromRequest(runRequest);
      expect(resolvedBridge).toEqual({
        url: `${gw.url}/v1/workspace-tool`,
        project: "chairpulse",
        agentId: "growth",
        tokenEnv: "OPENAI_API_KEY",
      });

      // Register the 7 tools into a mock Pi ExtensionAPI harness to invoke their real execute() handlers
      const registeredTools = new Map<
        string,
        {
          execute: (
            id: string,
            params: unknown,
            signal?: AbortSignal
          ) => Promise<{ content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> }>;
        }
      >();
      const fakePi = {
        registerTool(def: { name: string; execute: never }) {
          registeredTools.set(def.name, def as never);
        },
      };
      const extEnv = {
        [CRBN_WORKSPACE_BRIDGE_ENV]: encodeCrbnWorkspaceBridgeConfig(resolvedBridge!),
        OPENAI_API_KEY: bearerToken,
      };
      registerCrbnWorkspaceTools(
        fakePi as never,
        decodeCrbnWorkspaceBridgeConfig(extEnv[CRBN_WORKSPACE_BRIDGE_ENV])!,
        extEnv,
        () => {}
      );
      expect(Array.from(registeredTools.keys()).sort()).toEqual([
        "bash",
        "blackboard",
        "crbn_demo",
        "crbn_engineering",
        "crbn_leads",
        "crbn_media",
        "crbn_release",
        "crbn_research",
        "edit",
        "find",
        "grep",
        "ls",
        "read",
        "write",
      ]);

      // 3. BEFORE laptop connects: calling `read` must fast-fail with clean offline error in <1s
      const t0 = Date.now();
      let offlineErr: Error | null = null;
      try {
        await registeredTools.get("read")!.execute("call-0", { path: "package.json" });
      } catch (err) {
        offlineErr = err as Error;
      }
      expect(offlineErr).not.toBeNull();
      expect(offlineErr!.message).toContain("offline");
      expect(Date.now() - t0).toBeLessThan(1500);

      // 4. Connect laptop outbound WebSocket tunnel
      const connected = await tunnelManager.ensureConnected({
        gatewayBaseUrl: gw.url,
        bearerToken,
        projectPath: workspaceDir,
        projectName: "chairpulse",
      });
      expect(connected).toBe(true);

      // 5. Execute all 7 tools over Agenta Extension -> HTTP -> crbn-gateway -> WebSocket -> Laptop disk!
      const lsRes = await registeredTools.get("ls")!.execute("call-1", {});
      expect(lsRes.content[0]?.text).toContain("package.json");
      expect(lsRes.content[0]?.text).not.toContain(".env\n");

      const grepRes = await registeredTools.get("grep")!.execute("call-2", {
        pattern: "Dental Chairs",
      });
      expect(grepRes.content[0]?.text).toContain("src/components/Hero.tsx:2:");

      const findRes = await registeredTools.get("find")!.execute("call-3", {
        pattern: "*.tsx",
      });
      expect(findRes.content[0]?.text).toContain("src/components/Hero.tsx");

      // Write + multi-edit a deliverable directly onto the laptop's `company/artifacts/growth/` folder
      await registeredTools.get("write")!.execute("call-4", {
        path: "company/artifacts/growth/launch-plan.md",
        content: "# Launch Plan\nChannel: Reddit\nTarget: 50 clinics\n",
      });
      await registeredTools.get("edit")!.execute("call-5", {
        path: "company/artifacts/growth/launch-plan.md",
        edits: [
          { oldText: "Channel: Reddit", newText: "Channel: Reddit + ProductHunt" },
          { oldText: "Target: 50 clinics", newText: "Target: 100 clinics" },
        ],
      });

      const localDiskContent = await fs.readFile(
        path.join(workspaceDir, "company", "artifacts", "growth", "launch-plan.md"),
        "utf-8"
      );
      expect(localDiskContent).toContain("Channel: Reddit + ProductHunt");
      expect(localDiskContent).toContain("Target: 100 clinics");

      // Vision `read` on a PNG screenshot returns multimodal image base64 block
      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      await fs.mkdir(path.join(workspaceDir, "company", "screenshots"), { recursive: true });
      await fs.writeFile(
        path.join(workspaceDir, "company", "screenshots", "desktop-home.png"),
        pngBytes
      );
      const imgRead = await registeredTools.get("read")!.execute("call-6", {
        path: "company/screenshots/desktop-home.png",
      });
      expect(imgRead.content.some((b) => b.type === "image" && b.mimeType === "image/png")).toBe(
        true
      );

      // `bash` runs directly in the laptop workspace
      const bashRes = await registeredTools.get("bash")!.execute("call-7", {
        command: "cat company/PRODUCT_TRUTH.json",
      });
      expect(JSON.parse(bashRes.content[0]?.text || "{}").product_name.toLowerCase()).toBe(
        "chairpulse"
      );

      // Verify virtual `.tools/bin` ls, bash `.tools/bin` directory resolution, `read` CLI guidance, and `--help` across all 7 CLIs
      const lsToolsRoot = await registeredTools.get("ls")!.execute("call-tools-root", {
        path: ".tools",
      });
      expect(lsToolsRoot.content[0]?.text).toBe("bin/");
      const lsToolsBin = await registeredTools.get("ls")!.execute("call-tools-bin", {
        path: ".tools/bin",
      });
      expect(lsToolsBin.content[0]?.text).toContain("blackboard");
      expect(lsToolsBin.content[0]?.text).toContain("crbn-research");

      const bashLsToolsBin = await registeredTools.get("bash")!.execute("call-bash-tools-bin", {
        command: "ls -la .tools/bin",
      });
      expect(bashLsToolsBin.content[0]?.text).toContain("blackboard");

      for (const cli of [
        "blackboard",
        "crbn-leads",
        "crbn-research",
        "crbn-demo",
        "crbn-media",
        "crbn-release",
        "crbn-engineering",
      ]) {
        const helpRes = await registeredTools.get("bash")!.execute(`call-help-${cli}`, {
          command: `.tools/bin/${cli} --help`,
        });
        expect(helpRes.content[0]?.text).toContain("Usage:");
      }

      // 6. Disconnect laptop -> next call immediately fast-fails offline again
      tunnelManager.disconnectProject(workspaceDir);
      for (let attempt = 0; attempt < 100; attempt++) {
        const hz = (await (await fetch(`${gw.url}/healthz`)).json()) as {
          connectedWorkspaces?: number;
        };
        if (hz.connectedWorkspaces === 0) break;
      }
      let afterDisconnectErr: Error | null = null;
      try {
        await registeredTools.get("ls")!.execute("call-8", {});
      } catch (err) {
        afterDisconnectErr = err as Error;
      }
      expect(afterDisconnectErr).not.toBeNull();
      expect(afterDisconnectErr!.message).toContain("offline");
    } finally {
      tunnelManager.closeAll();
      gw.stop();
    }
  });
});
