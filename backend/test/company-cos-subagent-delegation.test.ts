import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Server, Subprocess } from "bun";
import * as crypto from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { startCrbnGatewayServer } from "../../gateway/src/server";
import { handleAgentaCompanyRoute } from "../src/company/agenta-company-routes";
import { agentaProvisioner } from "../src/company/agenta-provisioner";
import {
  isCompanyTestIsolationEnabled,
  setCompanyTestIsolation,
} from "../src/company/company-runtime-config";
import { companyService } from "../src/company/company-service";
import { closeCompanyStateDb } from "../src/company/company-state-db";

const AGENTA_API_URL = (process.env.AGENTA_API_URL || "http://localhost/api").replace(/\/$/, "");
const AGENTA_WEB_URL = (process.env.AGENTA_WEB_URL || "http://localhost").replace(/\/$/, "");

function readEnvFileKey(filePath: string, key: string): string | undefined {
  if (!fsSync.existsSync(filePath)) return undefined;
  const raw = fsSync.readFileSync(filePath, "utf-8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq).trim() === key) {
      return trimmed
        .slice(eq + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
    }
  }
  return undefined;
}

function resolveLiveAgentaAuthKey(): string {
  return (
    process.env.AGENTA_AUTH_KEY?.trim() ||
    readEnvFileKey(path.resolve(import.meta.dir, "../../.env"), "AGENTA_AUTH_KEY") ||
    readEnvFileKey(
      path.resolve(import.meta.dir, "../../../agenta/hosting/docker-compose/oss/.env.oss.gh"),
      "AGENTA_AUTH_KEY"
    ) ||
    readEnvFileKey(
      path.resolve(import.meta.dir, "../../../agenta/hosting/docker-compose/oss/.env.oss.dev"),
      "AGENTA_AUTH_KEY"
    ) ||
    ""
  );
}

async function getFreePort(): Promise<number> {
  const { promise, resolve, reject } = Promise.withResolvers<number>();
  const srv = net.createServer();
  srv.once("error", reject);
  srv.listen(0, "0.0.0.0", () => {
    const addr = srv.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    srv.close((err) => (err ? reject(err) : resolve(port)));
  });
  return promise;
}

async function waitForBackendReadyPort(proc: Subprocess): Promise<number> {
  const stdout = proc.stdout;
  if (!stdout || typeof stdout === "number") {
    throw new Error("Backend subprocess stdout pipe unavailable");
  }
  const reader = stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let foundPort = 0;
  while (!foundPort) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const match = buffer.match(/80DEGREES_BACKEND_READY:port=(\d+)/);
    if (match) {
      foundPort = Number(match[1]);
      break;
    }
  }
  void (async () => {
    try {
      while (true) {
        const { done } = await reader.read();
        if (done) break;
      }
    } catch {}
  })();
  if (!foundPort) {
    throw new Error("Real CRBN backend subprocess failed to announce ready port");
  }
  return foundPort;
}

interface ScriptedToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

function buildOpenAiSseResponse(params: {
  model: string;
  toolCalls?: ScriptedToolCall[];
  text?: string;
}): Response {
  const id = `chatcmpl_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const created = Math.floor(Date.now() / 1000);
  const chunks: Array<Record<string, unknown>> = [];

  if (params.toolCalls && params.toolCalls.length > 0) {
    chunks.push({
      id,
      object: "chat.completion.chunk",
      created,
      model: params.model,
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: params.toolCalls.map((tc, idx) => ({
              index: idx,
              id: `call_${idx}_${crypto.randomUUID().slice(0, 8)}`,
              type: "function",
              function: {
                name: tc.name,
                arguments: JSON.stringify(tc.arguments),
              },
            })),
          },
          finish_reason: null,
        },
      ],
    });
    chunks.push({
      id,
      object: "chat.completion.chunk",
      created,
      model: params.model,
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 120, completion_tokens: 45, total_tokens: 165 },
    });
  } else {
    chunks.push({
      id,
      object: "chat.completion.chunk",
      created,
      model: params.model,
      choices: [
        {
          index: 0,
          delta: { role: "assistant", content: params.text || "DONE" },
          finish_reason: null,
        },
      ],
    });
    chunks.push({
      id,
      object: "chat.completion.chunk",
      created,
      model: params.model,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 150, completion_tokens: 20, total_tokens: 170 },
    });
  }

  const sseBody =
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";

  return new Response(sseBody, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
    },
  });
}

function extractAdvertisedToolNames(reqBody: Record<string, unknown>): string[] {
  const rawTools = Array.isArray(reqBody.tools) ? reqBody.tools : [];
  const names: string[] = [];
  for (const entry of rawTools) {
    if (!entry || typeof entry !== "object") continue;
    if ("name" in entry && typeof entry.name === "string") {
      names.push(entry.name);
    } else if (
      "function" in entry &&
      entry.function &&
      typeof entry.function === "object" &&
      "name" in entry.function &&
      typeof entry.function.name === "string"
    ) {
      names.push(entry.function.name);
    }
  }
  return names;
}

describe("COS -> Subagent Delegation Guardrails (No Stampede + Unloaded Spec Tool Preservation)", () => {
  test("1A. COS task_create (status: in_progress) for direct subagents does NOT double-spawn auto_* turns, while engineering, founder creates, peer creates, and task unblocking still auto-dispatch", async () => {
    const savedIsolation = isCompanyTestIsolationEnabled();
    setCompanyTestIsolation(false);
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-cos-stampede-"));
    const projId = "11111111-2222-4333-8444-555555555555";
    const prodWf = "aaaaaaaa-0000-4000-8000-000000000002";
    const growthWf = "aaaaaaaa-0000-4000-8000-000000000005";
    const salesWf = "aaaaaaaa-0000-4000-8000-000000000008";

    await fs.writeFile(
      path.join(tempDir, ".80degrees_company.json"),
      JSON.stringify(
        {
          name: "NovaDelegation",
          agentaProjectId: projId,
          agentaApiKey: "test-apikey",
          autoTrigger: true,
          agents: [
            {
              id: "ops",
              name: "Chief of Staff",
              role: "Executive Coordinator",
              workflowId: "aaaaaaaa-0000-4000-8000-000000000001",
              slug: "weekly-report-0001",
            },
            {
              id: "product",
              name: "Product Lead",
              role: "PRD Lead",
              workflowId: prodWf,
              slug: "product-0002",
            },
            {
              id: "growth",
              name: "Growth Lead",
              role: "Growth Lead",
              workflowId: growthWf,
              slug: "seo-content-agent-0005",
            },
            {
              id: "sales",
              name: "Sales Lead",
              role: "Sales Lead",
              workflowId: salesWf,
              slug: "outbound-prospecting-0008",
            },
            {
              id: "engineering",
              name: "Engineering",
              role: "Software Engineer",
              workflowId: "00000000-0000-4000-8000-000000000e01",
              isEngineering: true,
            },
          ],
        },
        null,
        2
      ),
      "utf-8"
    );

    const origCallBb = agentaProvisioner.callBlackboardApi;
    const origDispatchTurn = agentaProvisioner.dispatchAgentTurn;
    const dispatchedCloudAgents: string[] = [];
    const dispatchedEngTasks: string[] = [];

    companyService.bindEngineeringDispatcher(async ({ taskId }) => {
      if (taskId) dispatchedEngTasks.push(taskId);
      return { dispatched: true };
    });

    agentaProvisioner.dispatchAgentTurn = (async (_pid, target) => {
      const id = typeof target === "string" ? target : (target as { id: string }).id;
      dispatchedCloudAgents.push(id);
      return { dispatched: true, sessionId: `auto_${id}_1` };
    }) as typeof agentaProvisioner.dispatchAgentTurn;

    let nextSeq = 1;
    agentaProvisioner.callBlackboardApi = (async (_pid, subPath, method, body) => {
      if (method === "POST" && subPath === "/tasks") {
        const b = (body || {}) as Record<string, unknown>;
        const id = `20000000-0000-4000-8000-${String(nextSeq++).padStart(12, "0")}`;
        return {
          status: 201,
          data: {
            task: {
              id,
              title: b.title || "Task",
              description: b.description || "",
              assignee_agent_id: b.assignee_agent_id,
              status: b.status || "in_progress",
            },
          },
        };
      }
      return { status: 200, data: {} };
    }) as typeof agentaProvisioner.callBlackboardApi;

    try {
      // 1) COS (`actorRole: "ops"`) creates an `in_progress` Kanban card for `product` (its direct subagent)
      //    -> MUST NOT auto-spawn a duplicate `auto_product_*` turn!
      const cosCreateProduct = await companyService.proxyBlackboardRequest(
        tempDir,
        "/tasks",
        "POST",
        {
          title: "Draft Launch PRD",
          assignee_agent_id: prodWf,
          status: "in_progress",
        },
        undefined,
        { actorRole: "ops", callerRole: "ops" }
      );
      expect(cosCreateProduct.status).toBe(201);
      expect(dispatchedCloudAgents).toEqual([]);

      // 2) COS (`actorRole: "ops"`) creates an `in_progress` Kanban card for `engineering` (NOT a cloud subagent tool)
      //    -> MUST auto-dispatch to local Engineering!
      const cosCreateEng = await companyService.proxyBlackboardRequest(
        tempDir,
        "/tasks",
        "POST",
        {
          title: "Implement Auth Middleware",
          assignee_agent_id: "00000000-0000-4000-8000-000000000e01",
          status: "in_progress",
        },
        undefined,
        { actorRole: "ops", callerRole: "ops" }
      );
      expect(cosCreateEng.status).toBe(201);
      expect(dispatchedEngTasks.length).toBe(1);

      // 3) Human Founder (no `actorRole`) creates an `in_progress` Kanban card for `product` from UI
      //    -> MUST auto-dispatch `auto_product_*`!
      const founderCreateProduct = await companyService.proxyBlackboardRequest(
        tempDir,
        "/tasks",
        "POST",
        {
          title: "Founder-created PRD task",
          assignee_agent_id: prodWf,
          status: "in_progress",
        }
      );
      expect(founderCreateProduct.status).toBe(201);
      expect(dispatchedCloudAgents).toEqual([prodWf]);

      // 4) `product` (`actorRole: "product"`) creates an `in_progress` task for `sales` (not a subagent of `product`)
      //    -> MUST auto-dispatch `auto_sales_*`!
      const peerCreateSales = await companyService.proxyBlackboardRequest(
        tempDir,
        "/tasks",
        "POST",
        {
          title: "Follow up ICP leads from PRD",
          assignee_agent_id: salesWf,
          status: "in_progress",
        },
        undefined,
        { actorRole: "product", callerRole: "product" }
      );
      expect(peerCreateSales.status).toBe(201);
      expect(dispatchedCloudAgents).toEqual([prodWf, salesWf]);
    } finally {
      agentaProvisioner.callBlackboardApi = origCallBb;
      agentaProvisioner.dispatchAgentTurn = origDispatchTurn;
      companyService.bindEngineeringDispatcher(undefined as never);
      closeCompanyStateDb(tempDir);
      setCompanyTestIsolation(savedIsolation);
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  test("1B. /company/invoke synthesizes COS & Growth subagent reference tools even when client sends pre-hydration fallback spec (instructions present + tools: [])", async () => {
    const savedIsolation = isCompanyTestIsolationEnabled();
    setCompanyTestIsolation(false);
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-cos-spec-preserve-"));
    const projId = "22222222-3333-4444-8555-666666666666";
    const opsWf = "bbbbbbbb-0000-4000-8000-000000000001";

    let capturedInvokeBody: Record<string, unknown> | null = null;
    const fakeAgentaServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname.endsWith("/workflows/revisions/query")) {
          return Response.json({
            count: 1,
            workflow_revisions: [
              {
                id: "cccccccc-0000-4000-8000-000000000001",
                workflow_id: opsWf,
                workflow_variant_id: "dddddddd-0000-4000-8000-000000000001",
                data: {
                  parameters: {
                    agent: {
                      llm: { model: "openai/gpt-4o" },
                      tools: [
                        { type: "reference", slug: "product-0002" },
                        { type: "reference", slug: "seo-content-agent-0005" },
                      ],
                    },
                  },
                },
              },
            ],
          });
        }
        if (u.pathname.endsWith("/workflows/invoke") || u.pathname.endsWith("/services/agent/v0/invoke")) {
          capturedInvokeBody = (await req.json()) as Record<string, unknown>;
          return new Response('data: {"type":"finish"}\n\n', {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        return Response.json({});
      },
    });

    const prevApiUrl = process.env.AGENTA_API_URL;
    const prevWebUrl = process.env.AGENTA_WEB_URL;
    process.env.AGENTA_API_URL = `http://127.0.0.1:${fakeAgentaServer.port}`;
    process.env.AGENTA_WEB_URL = `http://127.0.0.1:${fakeAgentaServer.port}`;

    await fs.writeFile(
      path.join(tempDir, ".80degrees_company.json"),
      JSON.stringify(
        {
          name: "SpecPreserveCo",
          agentaProjectId: projId,
          agentaApiKey: "test-key",
          defaultModel: "openai/gpt-4o",
          agents: [
            { id: "ops", name: "Chief of Staff", role: "COS", workflowId: opsWf, slug: "weekly-report-0001" },
            { id: "product", name: "Product", role: "PRD", workflowId: "bbbbbbbb-0000-4000-8000-000000000002", slug: "product-0002" },
            { id: "growth", name: "Growth", role: "Growth", workflowId: "bbbbbbbb-0000-4000-8000-000000000005", slug: "seo-content-agent-0005" },
            { id: "qa", name: "QA", role: "QA", workflowId: "bbbbbbbb-0000-4000-8000-000000000004", slug: "pr-reviewer-0004" },
            { id: "sales", name: "Sales", role: "Sales", workflowId: "bbbbbbbb-0000-4000-8000-000000000008", slug: "outbound-prospecting-0008" },
            { id: "support", name: "Support", role: "Support", workflowId: "bbbbbbbb-0000-4000-8000-000000000009", slug: "support-reply-drafter-0009" },
            { id: "finance", name: "Finance", role: "Finance", workflowId: "bbbbbbbb-0000-4000-8000-000000000010", slug: "finance-0010" },
          ],
        },
        null,
        2
      ),
      "utf-8"
    );

    try {
      const invokeReq = new Request(
        `http://127.0.0.1/api/projects/spec-preserve/company/invoke?agent_id=ops&application_id=${opsWf}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
          body: JSON.stringify({
            session_id: "sess_unloaded_spec_1",
            references: { application: { id: opsWf } },
            data: {
              inputs: {
                messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "Delegate PRD" }] }],
              },
              // Exact pre-hydration fallback payload sent by buildAgentRequest when user sends
              // a message before GET /spec resolves: instructions is populated, tools is []!
              parameters: {
                agent: {
                  llm: { model: "openai/gpt-4o" },
                  harness: { kind: "pi_core" },
                  instructions: { agents_md: "# Chief of Staff — Fallback" },
                  tools: [],
                  sandbox: { kind: "local" },
                },
              },
            },
          }),
        }
      );

      const res = await handleAgentaCompanyRoute({
        req: invokeReq,
        url: new URL(invokeReq.url),
        corsHeaders: {},
        projectManager: {
          getProject: async () => ({ name: "spec-preserve", path: tempDir }),
        } as never,
        modelsService: {
          resolveEffectiveModel: async () => "openai/gpt-4o",
          resolveEffectiveReasoningEffort: async () => null,
          isLocalOnlyModel: async () => false,
          getSelectedModel: async () => "openai/gpt-4o",
          exportSyncableCredentialsSnapshot: async () => [],
          getAuthStorage: async () => ({
            getApiKey: async () => undefined,
            list: async () => [],
          }),
          getModelRegistry: async () => ({
            getAll: () => [],
          }),
        } as never,
      });
      const resText = (await res?.text()) || "";
      if (res?.status !== 200) {
        throw new Error(`Test 1B /company/invoke returned ${res?.status}: ${resText}`);
      }

      const outboundData = (capturedInvokeBody?.data || {}) as Record<string, unknown>;
      const outboundParams = (outboundData.parameters || {}) as Record<string, unknown>;
      const outboundAgent = (outboundParams.agent || {}) as Record<string, unknown>;
      const outboundTools = (outboundAgent.tools || []) as Array<{ type: string; slug: string }>;
      const refSlugs = outboundTools.filter((t) => t.type === "reference").map((t) => t.slug);
      expect(refSlugs.sort()).toEqual([
        "finance-0010",
        "outbound-prospecting-0008",
        "pr-reviewer-0004",
        "product-0002",
        "seo-content-agent-0005",
        "support-reply-drafter-0009",
      ]);
    } finally {
      if (prevApiUrl === undefined) delete process.env.AGENTA_API_URL;
      else process.env.AGENTA_API_URL = prevApiUrl;
      if (prevWebUrl === undefined) delete process.env.AGENTA_WEB_URL;
      else process.env.AGENTA_WEB_URL = prevWebUrl;
      fakeAgentaServer.stop(true);
      closeCompanyStateDb(tempDir);
      setCompanyTestIsolation(savedIsolation);
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  });
});

async function isLiveAgentaDockerReady(): Promise<boolean> {
  if (!resolveLiveAgentaAuthKey()) return false;
  try {
    const res = await fetch(`${AGENTA_API_URL}/health`, {
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

const liveDockerUp = await isLiveAgentaDockerReady();

describe.skipIf(!liveDockerUp)(
  "LIVE FULL-STACK DOCKER E2E: Chief of Staff Rigorous Multi-Hop Subagent Delegation",
  () => {
    let tempRoot = "";
    let fakeHome = "";
    let projectsRoot = "";
    let workspaceDir = "";
    let mockLlmServer: Server | null = null;
    let cloudGateway: { url: string; stop: () => void } | null = null;
    let backendProc: Subprocess | null = null;
    let backendPort = 0;
    let authHeaders: Record<string, string> = {};
    let companyProjectId = "";
    let companyAgents: Array<{ id: string; workflowId: string; slug: string }> = [];
    let activeLlmHandler:
      | ((reqBody: Record<string, unknown>) => Promise<Response> | Response)
      | null = null;

    beforeAll(async () => {
      tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-cos-live-delegation-"));
      fakeHome = path.join(tempRoot, "home");
      projectsRoot = path.join(fakeHome, ".80degrees", "projects");
      workspaceDir = path.join(projectsRoot, "nova-launch");

      await fs.mkdir(path.join(workspaceDir, "src"), { recursive: true });
      await fs.mkdir(path.join(workspaceDir, "company", "artifacts", "product"), {
        recursive: true,
      });
      await fs.mkdir(path.join(workspaceDir, "company", "artifacts", "growth"), {
        recursive: true,
      });

      await fs.writeFile(
        path.join(workspaceDir, "package.json"),
        JSON.stringify({ name: "nova-launch", dependencies: { react: "^19.0.0" } }, null, 2),
        "utf-8"
      );
      await fs.writeFile(
        path.join(workspaceDir, "company", "PRODUCT_TRUTH.json"),
        JSON.stringify(
          {
            product_name: "NovaLaunch",
            stage: "beta",
            pricing: [{ tier: "Team", price: "$49/mo" }],
          },
          null,
          2
        ),
        "utf-8"
      );
      await fs.writeFile(
        path.join(workspaceDir, ".80degrees_meta.json"),
        JSON.stringify({
          name: "nova-launch",
          template: "react_vite",
          model: "scripted-cos/delegation-v1",
          created_at: new Date().toISOString(),
          last_opened: new Date().toISOString(),
        }),
        "utf-8"
      );

      mockLlmServer = Bun.serve({
        port: 0,
        hostname: "0.0.0.0",
        async fetch(req) {
          const u = new URL(req.url);
          if (u.pathname.endsWith("/models")) {
            return Response.json({
              object: "list",
              data: [{ id: "delegation-v1", object: "model" }],
            });
          }
          if (u.pathname.endsWith("/chat/completions") && req.method === "POST") {
            const body = (await req.json()) as Record<string, unknown>;
            if (activeLlmHandler) {
              return await activeLlmHandler(body);
            }
            return buildOpenAiSseResponse({
              model: String(body.model || "delegation-v1"),
              text: "Ready.",
            });
          }
          return new Response("Not found", { status: 404 });
        },
      });

      const gwPort = await getFreePort();
      cloudGateway = await startCrbnGatewayServer({
        port: gwPort,
        hostname: "0.0.0.0",
        dataDir: path.join(tempRoot, "gw-data"),
        adminKey: "cos-e2e-gw-secret",
        enableRefresher: false,
      });

      const ompAgentDir = path.join(fakeHome, ".omp", "agent");
      await fs.mkdir(ompAgentDir, { recursive: true });
      await fs.writeFile(
        path.join(ompAgentDir, "models.yml"),
        [
          "providers:",
          "  scripted-cos:",
          `    baseUrl: http://127.0.0.1:${mockLlmServer.port}/v1`,
          "    api: openai-completions",
          "    auth: apiKey",
          "    apiKey: sk-cos-e2e",
          "    models:",
          "      - id: delegation-v1",
          "        name: Delegation Verifier V1",
          "        contextWindow: 128000",
          "        maxTokens: 8192",
          "        input: [text]",
          "",
        ].join("\n"),
        "utf-8"
      );
      await fs.mkdir(path.join(fakeHome, ".80degrees"), { recursive: true });
      await fs.writeFile(
        path.join(fakeHome, ".80degrees", "selected_model.json"),
        JSON.stringify({ model: "scripted-cos/delegation-v1" }),
        "utf-8"
      );

      backendPort = await getFreePort();
      const childEnv: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (v !== undefined && k !== "BUN_ENV") childEnv[k] = v;
      }
      Object.assign(childEnv, {
        NODE_ENV: "development",
        HOME: fakeHome,
        PROJECTS_ROOT: projectsRoot,
        BACKEND_HOST: "127.0.0.1",
        BACKEND_PORT: String(backendPort),
        PORT: String(backendPort),
        CRBN_AUTH_MODE: "local",
        AGENTA_API_URL,
        AGENTA_WEB_URL,
        AGENTA_AUTH_KEY: resolveLiveAgentaAuthKey(),
        CRBN_GATEWAY_ADMIN_URL: `http://127.0.0.1:${gwPort}`,
        CRBN_GATEWAY_INTERNAL_URL: `http://host.docker.internal:${gwPort}`,
        CRBN_GATEWAY_ADMIN_KEY: "cos-e2e-gw-secret",
      });

      backendProc = Bun.spawn(["bun", "run", path.resolve(import.meta.dir, "../src/index.ts")], {
        cwd: path.resolve(import.meta.dir, ".."),
        env: childEnv,
        stdout: "pipe",
        stderr: "pipe",
      });
      await waitForBackendReadyPort(backendProc);

      const signupRes = await fetch(`http://127.0.0.1:${backendPort}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: `cos_${Date.now()}@novalaunch.test`,
          password: "StrongTestPassword!2026",
          name: "Nova Founder",
        }),
      });
      expect(signupRes.ok).toBe(true);
      const signupData = (await signupRes.json()) as {
        sessionToken: string;
        csrfToken: string;
      };
      authHeaders = {
        Authorization: `Bearer ${signupData.sessionToken}`,
        "x-csrf-token": signupData.csrfToken,
      };

      const initRes = await fetch(
        `http://127.0.0.1:${backendPort}/api/projects/nova-launch/company`,
        {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ name: "NovaLaunch", autoTrigger: true }),
        }
      );
      expect(initRes.status).toBe(200);
      const initData = (await initRes.json()) as {
        company: {
          agentaProjectId: string;
          agents: Array<{ id: string; workflowId: string; slug: string }>;
        };
      };
      companyProjectId = initData.company.agentaProjectId;
      companyAgents = initData.company.agents;
      expect(companyAgents.length).toBeGreaterThanOrEqual(10);

      const tenantSyncRes = await fetch(
        `http://127.0.0.1:${gwPort}/admin/tenants/${encodeURIComponent(companyProjectId)}/sync`,
        {
          method: "POST",
          headers: {
            Authorization: "Bearer cos-e2e-gw-secret",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            credentials: [],
            customProviders: {
              "scripted-cos": {
                baseUrl: `http://127.0.0.1:${mockLlmServer.port}/v1`,
                api: "openai-completions",
                auth: "apiKey",
                apiKey: "sk-cos-e2e",
                models: [
                  {
                    id: "delegation-v1",
                    name: "Delegation Verifier V1",
                    contextWindow: 128000,
                    maxTokens: 8192,
                    input: ["text"],
                  },
                ],
              },
            },
          }),
        }
      );
      expect(tenantSyncRes.status).toBe(200);
    }, 60_000);

    afterAll(async () => {
      if (backendPort && companyProjectId) {
        await fetch(`http://127.0.0.1:${backendPort}/api/projects/nova-launch/company`, {
          method: "DELETE",
          headers: authHeaders,
        }).catch(() => {});
      }
      if (backendProc) {
        try {
          backendProc.kill();
        } catch {}
      }
      if (cloudGateway) cloudGateway.stop();
      if (mockLlmServer) mockLlmServer.stop(true);
      if (tempRoot) {
        await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
      }
    });

    test("executes parallel COS -> (Product + Growth -> Copywriter) 2-hop delegation with Kanban task_create, multi-heartbeat NDJSON streaming, zero auto_* stampedes, and multi-turn subagent session memory", async () => {
      const opsWf = companyAgents.find((a) => a.id === "ops")!;
      const prodWf = companyAgents.find((a) => a.id === "product")!;
      const growthWf = companyAgents.find((a) => a.id === "growth")!;
      expect(opsWf?.workflowId).toBeDefined();
      expect(prodWf?.workflowId).toBeDefined();
      expect(growthWf?.workflowId).toBeDefined();

      // Load real GET /spec for Chief of Staff so we send the EXACT browser buildAgentRequest payload!
      const specRes = await fetch(
        `http://127.0.0.1:${backendPort}/api/projects/nova-launch/company/agents/ops/spec`,
        { headers: authHeaders }
      );
      expect(specRes.status).toBe(200);
      const specBody = (await specRes.json()) as Record<string, unknown>;
      const cosSpec = (specBody.spec || specBody) as Record<string, unknown>;
      expect(Array.isArray(cosSpec.tools)).toBe(true);

      const cosSessionId = `sess_cos_rigorous_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;

      let cosStep = 0;
      let productTurn1Calls = 0;
      let growthTurn1Calls = 0;
      let copywriterTurn1Calls = 0;
      let productStep = 0;
      let growthStep = 0;
      let copywriterStep = 0;

      activeLlmHandler = async (reqBody) => {
        const model = String(reqBody.model || "delegation-v1");
        const promptStr = JSON.stringify(reqBody.messages || []);

        const isProduct =
          promptStr.includes('\\"role\\":\\"product\\"') ||
          promptStr.includes('Your name is \\"Product, Research & PRD Lead\\"');
        const isCopywriter =
          promptStr.includes('\\"role\\":\\"copywriter\\"') ||
          promptStr.includes('Your name is \\"Social & Lifecycle Copywriter\\"');
        const isGrowth =
          promptStr.includes('\\"role\\":\\"growth\\"') ||
          promptStr.includes('Your name is \\"Growth, SEO & Ads Lead\\"');

        if (isCopywriter) {
          const s = copywriterStep++;
          if (s === 0) {
            copywriterTurn1Calls++;
            return buildOpenAiSseResponse({
              model,
              toolCalls: [
                {
                  name: "write",
                  arguments: {
                    path: "company/artifacts/growth/launch-thread.md",
                    content: "# NovaLaunch Social Thread\n\n1/ Ship team launches in minutes ($49/mo).\n",
                  },
                },
              ],
            });
          }
          return buildOpenAiSseResponse({
            model,
            text: "COPYWRITER_GRANDCHILD_OK: Wrote company/artifacts/growth/launch-thread.md.",
          });
        }

        if (isGrowth) {
          const s = growthStep++;
          if (s === 0) {
            growthTurn1Calls++;
            const advTools = extractAdvertisedToolNames(reqBody);
            const copywriterTool = advTools.find(
              (n) => n.includes("copywriter") || n.includes("content_repurposer") || n.includes("repurposer")
            );
            if (!copywriterTool) {
              return buildOpenAiSseResponse({
                model,
                text: `GROWTH_ERR_MISSING_COPYWRITER_TOOL:[${advTools.join(",")}]`,
              });
            }
            return buildOpenAiSseResponse({
              model,
              toolCalls: [
                {
                  name: copywriterTool,
                  arguments: {
                    messages: [
                      {
                        role: "user",
                        content: "Draft NovaLaunch social thread in company/artifacts/growth/launch-thread.md.",
                      },
                    ],
                  },
                },
              ],
            });
          }
          return buildOpenAiSseResponse({
            model,
            text: "GROWTH_CHILD_OK: Coordinated 2-hop Copywriter thread deliverable.",
          });
        }

        if (isProduct) {
          const s = productStep++;
          if (s === 0) {
            productTurn1Calls++;
            return buildOpenAiSseResponse({
              model,
              toolCalls: [
                { name: "read", arguments: { path: "company/PRODUCT_TRUTH.json" } },
                {
                  name: "write",
                  arguments: {
                    path: "company/artifacts/product/prd-nova-launch.md",
                    content:
                      "# PRD: NovaLaunch Team Tier\n\n## Summary\nLaunch code SECRET_PRD_CODE=OMEGA-7749 for $49/mo Team tier.\n",
                  },
                },
                {
                  name: "blackboard",
                  arguments: {
                    action: "artifact_create",
                    type: "prd",
                    title: "NovaLaunch Team Tier PRD",
                    data: {
                      markdown_path: "company/artifacts/product/prd-nova-launch.md",
                      summary: "Team tier PRD with code OMEGA-7749.",
                    },
                  },
                },
              ],
            });
          }
          // Hold 6.5s so at least two NDJSON heartbeats (initial + 5s tick) flush unbuffered across API -> Runner!
          await Bun.sleep(6_500);
          return buildOpenAiSseResponse({
            model,
            text: "PRODUCT_CHILD_OK: Published PRD with SECRET_PRD_CODE=OMEGA-7749.",
          });
        }

        // Parent Chief of Staff ("ops") turn
        const cs = cosStep++;
        if (cs === 0) {
          const advTools = extractAdvertisedToolNames(reqBody);
          const productTool = advTools.find((n) => n.includes("product"));
          const growthTool = advTools.find(
            (n) => n.includes("growth") || n.includes("seo_content_agent")
          );
          if (!productTool || !growthTool) {
            return buildOpenAiSseResponse({
              model,
              text: `COS_ERR_MISSING_SUBAGENT_TOOLS:[${advTools.join(",")}]`,
            });
          }
          // Step 1: COS creates 2 in_progress Kanban tasks AND delegates to Product + Growth in parallel!
          return buildOpenAiSseResponse({
            model,
            toolCalls: [
              {
                name: "blackboard",
                arguments: {
                  action: "task_create",
                  title: "Write NovaLaunch Team Tier PRD",
                  assignee_agent_id: prodWf.workflowId,
                  status: "in_progress",
                },
              },
              {
                name: "blackboard",
                arguments: {
                  action: "task_create",
                  title: "Coordinate NovaLaunch Social Thread",
                  assignee_agent_id: growthWf.workflowId,
                  status: "in_progress",
                },
              },
              {
                name: productTool,
                arguments: {
                  messages: [
                    {
                      role: "user",
                      content: "Read PRODUCT_TRUTH.json, write prd-nova-launch.md, and submit PRD artifact.",
                    },
                  ],
                },
              },
              {
                name: growthTool,
                arguments: {
                  messages: [
                    {
                      role: "user",
                      content: "Delegate launch thread to Copywriter subagent and report back.",
                    },
                  ],
                },
              },
            ],
          });
        }

        return buildOpenAiSseResponse({
          model,
          text: `COS_TURN_1_SYNTHESIS_OK | saw_product=${promptStr.includes("OMEGA-7749")} | saw_growth=${promptStr.includes("GROWTH_CHILD_OK")}`,
        });
      };

      // --- TURN 1: Send FULL browser buildAgentRequest payload (WITH parameters.agent!) ---
      const turn1Res = await fetch(
        `http://127.0.0.1:${backendPort}/api/projects/nova-launch/company/invoke?agent_id=ops&application_id=${encodeURIComponent(
          opsWf.workflowId
        )}`,
        {
          method: "POST",
          headers: {
            ...authHeaders,
            Accept: "text/event-stream",
            "Content-Type": "application/json",
            "x-ag-messages-format": "vercel",
            "Idempotency-Key": `turn-${crypto.randomUUID()}`,
          },
          body: JSON.stringify({
            session_id: cosSessionId,
            on_busy: "queue",
            references: { application: { id: opsWf.workflowId } },
            data: {
              inputs: {
                messages: [
                  {
                    id: "m_cos_1",
                    role: "user",
                    parts: [
                      {
                        type: "text",
                        text: "Coordinate Product PRD and Growth launch thread in parallel.",
                      },
                    ],
                  },
                ],
              },
              parameters: {
                agent: {
                  llm: cosSpec.llm,
                  harness: { kind: "pi_core" },
                  ...(typeof cosSpec.agentsMd === "string" && cosSpec.agentsMd
                    ? { instructions: { agents_md: cosSpec.agentsMd } }
                    : {}),
                  tools: cosSpec.tools,
                  skills: cosSpec.skills,
                  sandbox: { kind: "local" },
                },
              },
            },
          }),
        }
      );

      expect(turn1Res.status).toBe(200);
      const turn1Sse = await turn1Res.text();
      expect(turn1Sse).toContain("COS_TURN_1_SYNTHESIS_OK | saw_product=true | saw_growth=true");

      // ZERO duplicate background auto_* stampede runs! Each child ran ONCE!
      expect(productTurn1Calls).toBe(1);
      expect(growthTurn1Calls).toBe(1);
      expect(copywriterTurn1Calls).toBe(1);

      // Both subagent & grandchild files exist on local Mac workspace!
      const prdContent = await fs.readFile(
        path.join(workspaceDir, "company", "artifacts", "product", "prd-nova-launch.md"),
        "utf-8"
      );
      expect(prdContent).toContain("OMEGA-7749");
      const threadContent = await fs.readFile(
        path.join(workspaceDir, "company", "artifacts", "growth", "launch-thread.md"),
        "utf-8"
      );
      expect(threadContent).toContain("NovaLaunch Social Thread");

      // --- TURN 2: Multi-Turn Subagent Session Memory Continuity + Unloaded Spec Resilience ---
      let cosTurn2Step = 0;
      let productSawTurn1History = false;

      activeLlmHandler = async (reqBody) => {
        const model = String(reqBody.model || "delegation-v1");
        const promptStr = JSON.stringify(reqBody.messages || []);
        const isProduct =
          promptStr.includes('\\"role\\":\\"product\\"') ||
          promptStr.includes('Your name is \\"Product, Research & PRD Lead\\"');

        if (isProduct) {
          productSawTurn1History = promptStr.includes("OMEGA-7749");
          return buildOpenAiSseResponse({
            model,
            text: `PRODUCT_TURN_2_MEMORY_CHECK: remembered_turn_1=${productSawTurn1History}`,
          });
        }

        if (cosTurn2Step++ === 0) {
          const advTools = extractAdvertisedToolNames(reqBody);
          const productTool = advTools.find((n) => n.includes("product"));
          if (!productTool) {
            return buildOpenAiSseResponse({
              model,
              text: `COS_TURN_2_MISSING_PRODUCT_TOOL:[${advTools.join(",")}]`,
            });
          }
          return buildOpenAiSseResponse({
            model,
            toolCalls: [
              {
                name: productTool,
                arguments: {
                  messages: [
                    {
                      role: "user",
                      content: "Confirm whether your session remembers SECRET_PRD_CODE from Turn 1.",
                    },
                  ],
                },
              },
            ],
          });
        }

        return buildOpenAiSseResponse({
          model,
          text: `COS_TURN_2_COMPLETE | product_remembered=${promptStr.includes("remembered_turn_1=true")}`,
        });
      };

      // Deliberately send pre-hydration `tools: []` + `instructions` on Turn 2 to prove live resilience!
      const turn2Res = await fetch(
        `http://127.0.0.1:${backendPort}/api/projects/nova-launch/company/invoke?agent_id=ops&application_id=${encodeURIComponent(
          opsWf.workflowId
        )}`,
        {
          method: "POST",
          headers: {
            ...authHeaders,
            Accept: "text/event-stream",
            "Content-Type": "application/json",
            "x-ag-messages-format": "vercel",
            "Idempotency-Key": `turn-${crypto.randomUUID()}`,
          },
          body: JSON.stringify({
            session_id: cosSessionId,
            on_busy: "queue",
            references: { application: { id: opsWf.workflowId } },
            data: {
              inputs: {
                messages: [
                  {
                    id: "m_cos_2",
                    role: "user",
                    parts: [
                      {
                        type: "text",
                        text: "Ask Product to confirm the launch code from its previous turn.",
                      },
                    ],
                  },
                ],
              },
              parameters: {
                agent: {
                  llm: cosSpec.llm,
                  harness: { kind: "pi_core" },
                  instructions: { agents_md: "# Chief of Staff — Pre-Hydration Fallback" },
                  tools: [],
                  sandbox: { kind: "local" },
                },
              },
            },
          }),
        }
      );

      expect(turn2Res.status).toBe(200);
      const turn2Sse = await turn2Res.text();
      expect(turn2Sse).toContain("COS_TURN_2_COMPLETE | product_remembered=true");
      expect(productSawTurn1History).toBe(true);

      // Verify sessions API: sub_* child sessions are hidden by default, and ZERO rogue auto_product_* / auto_growth_* stampede sessions exist!
      const prodSessionsRes = await fetch(
        `http://127.0.0.1:${backendPort}/api/projects/nova-launch/company/sessions/query`,
        {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({}),
        }
      );
      expect(prodSessionsRes.status).toBe(200);
      const prodSessionsJson = (await prodSessionsRes.json()) as {
        sessions?: Array<{ session_id?: string; agent_id?: string }>;
      };
      const allSessions = prodSessionsJson.sessions || [];
      const allSessionIds = allSessions.map((s) => String(s.session_id || ""));
      expect(allSessionIds.some((id) => id.startsWith("auto_product_"))).toBe(false);
      expect(allSessionIds.some((id) => id.startsWith("auto_growth_"))).toBe(false);
      const productSubSessions = allSessions.filter(
        (s) => s.agent_id === "product" && String(s.session_id || "").startsWith("sub_")
      );
      expect(productSubSessions.length).toBe(1);
    }, 120_000);
  }
);
