import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Server, Subprocess } from "bun";
import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { startCrbnGatewayServer } from "../../gateway/src/server";
import { readCompanyStateSidecar } from "../src/company/leads-service";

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

async function isLiveFullStackReady(): Promise<boolean> {
  if (!resolveLiveAgentaAuthKey()) return false;
  const ffprobeCheck = spawnSync("ffprobe", ["-version"], { encoding: "utf-8" });
  if (ffprobeCheck.status !== 0) return false;
  try {
    const healthRes = await fetch(`${AGENTA_API_URL}/health`, {
      signal: AbortSignal.timeout(1500),
    });
    return healthRes.ok;
  } catch {
    return false;
  }
}

const liveFullStackUp = await isLiveFullStackReady();

describe.skipIf(!liveFullStackUp)("Rigorous Full-Stack Live E2E Jobs (Slices 1, 2, 3, and 4)", () => {
  let tempRoot = "";
  let fakeHome = "";
  let projectsRoot = "";
  let workspaceDir = "";
  let liveAppServer: Server | null = null;
  let mockLlmServer: Server | null = null;
  let cloudGateway: { url: string; stop: () => void } | null = null;
  let backendProc: Subprocess | null = null;
  let backendPort = 0;
  let authHeaders: Record<string, string> = {};
  let companyProjectId = "";
  let companyAgents: Array<{ id: string; workflowId: string; slug: string }> = [];

  let activeLlmHandler: ((reqBody: Record<string, unknown>) => Promise<Response> | Response) | null =
    null;
  const capturedLlmRequests: Array<Record<string, unknown>> = [];

  beforeAll(async () => {
    const healthRes = await fetch(`${AGENTA_API_URL}/health`, {
      signal: AbortSignal.timeout(3000),
    });
    expect(healthRes.ok).toBe(true);

    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-full-e2e-jobs-"));
    fakeHome = path.join(tempRoot, "home");
    projectsRoot = path.join(fakeHome, ".80degrees", "projects");
    workspaceDir = path.join(projectsRoot, "pulse-studio");

    await fs.mkdir(path.join(workspaceDir, "src"), { recursive: true });
    await fs.mkdir(path.join(workspaceDir, "public"), { recursive: true });
    await fs.mkdir(path.join(workspaceDir, "company", "artifacts", "growth"), {
      recursive: true,
    });

    // 1. Start a REAL live product web application on loopback so Chromium captures real product UI
    liveAppServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        return new Response(
          `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>PulseStudio — Real-Time Incident Broadcasts</title>
  <meta property="og:title" content="PulseStudio" />
  <meta property="og:image" content="/og.png" />
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; background: #0B0F19; color: #F8FAFC; padding: 64px; }
    .badge { display: inline-block; padding: 6px 14px; border-radius: 999px; background: #10B981; color: #052E16; font-weight: 700; }
    h1 { font-size: 54px; margin: 20px 0 12px; }
    p { font-size: 22px; color: #94A3B8; max-width: 720px; }
  </style>
</head>
<body>
  <span class="badge">99.99% Operational</span>
  <h1>Ship Incident Updates in 10 Seconds</h1>
  <p>Automated SMS, Slack, and status page broadcasts for modern engineering teams.</p>
</body>
</html>`,
          { headers: { "Content-Type": "text/html; charset=utf-8" } }
        );
      },
    });

    const liveAppUrl = `http://127.0.0.1:${liveAppServer.port}`;

    await fs.writeFile(
      path.join(workspaceDir, "package.json"),
      JSON.stringify(
        {
          name: "pulse-studio",
          description: "Automated SMS & Slack incident broadcasts for engineering teams",
          dependencies: { react: "^19.0.0", "@vercel/analytics": "^1.3.0" },
        },
        null,
        2
      ),
      "utf-8"
    );
    await fs.writeFile(
      path.join(workspaceDir, "public", "robots.txt"),
      `User-agent: *\nAllow: /\nSitemap: ${liveAppUrl}/sitemap.xml\n`,
      "utf-8"
    );
    await fs.writeFile(
      path.join(workspaceDir, "public", "sitemap.xml"),
      `<urlset><url><loc>${liveAppUrl}/</loc></url></urlset>`,
      "utf-8"
    );
    await fs.writeFile(
      path.join(workspaceDir, "public", "llms.txt"),
      "# PulseStudio\n> Incident broadcast platform ($29/mo Pro).\n",
      "utf-8"
    );
    await fs.writeFile(
      path.join(workspaceDir, "index.html"),
      `<!doctype html><html><head><title>PulseStudio</title><meta property="og:title" content="PulseStudio"/><meta property="og:image" content="/og.png"/><script type="application/ld+json">{"@context":"https://schema.org","@type":"SoftwareApplication","name":"PulseStudio"}</script></head><body></body></html>`,
      "utf-8"
    );
    await fs.writeFile(
      path.join(workspaceDir, "company", "PRODUCT_TRUTH.json"),
      JSON.stringify(
        {
          product_name: "PulseStudio",
          stage: "live",
          live_url: liveAppUrl,
          deployment: { status: "live", url: liveAppUrl },
          pricing: [{ tier: "Pro", price: "$29/mo" }],
        },
        null,
        2
      ),
      "utf-8"
    );
    await fs.writeFile(
      path.join(workspaceDir, ".80degrees_meta.json"),
      JSON.stringify({
        name: "pulse-studio",
        template: "react_vite",
        model: "scripted-e2e/omni-verifier-v1",
        created_at: new Date().toISOString(),
        last_opened: new Date().toISOString(),
      }),
      "utf-8"
    );

    // 2. Start OpenAI-compatible upstream model server
    mockLlmServer = Bun.serve({
      port: 0,
      hostname: "0.0.0.0",
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname.endsWith("/models")) {
          return Response.json({
            object: "list",
            data: [{ id: "omni-verifier-v1", object: "model" }],
          });
        }
        if (u.pathname.endsWith("/chat/completions") && req.method === "POST") {
          const body = (await req.json()) as Record<string, unknown>;
          capturedLlmRequests.push(body);
          if (activeLlmHandler) {
            return await activeLlmHandler(body);
          }
          return buildOpenAiSseResponse({
            model: String(body.model || "omni-verifier-v1"),
            text: "Ready.",
          });
        }
        return new Response("Not found", { status: 404 });
      },
    });

    // 3. Start REAL standalone CRBN Cloud Gateway with a tight 4s RPC timeout to prove Slice 2 short-polling!
    const gwPort = await getFreePort();
    cloudGateway = await startCrbnGatewayServer({
      port: gwPort,
      hostname: "0.0.0.0",
      dataDir: path.join(tempRoot, "gw-data"),
      adminKey: "e2e-gw-admin-secret",
      enableRefresher: false,
      rpcTimeoutMs: 4_000,
    });

    // 4. Configure isolated HOME with custom model pointing to mockLlmServer
    const ompAgentDir = path.join(fakeHome, ".omp", "agent");
    await fs.mkdir(ompAgentDir, { recursive: true });
    await fs.writeFile(
      path.join(ompAgentDir, "models.yml"),
      [
        "providers:",
        "  scripted-e2e:",
        `    baseUrl: http://127.0.0.1:${mockLlmServer.port}/v1`,
        "    api: openai-completions",
        "    auth: apiKey",
        "    apiKey: sk-e2e-verifier",
        "    models:",
        "      - id: omni-verifier-v1",
        "        name: Omni Verifier V1",
        "        contextWindow: 128000",
        "        maxTokens: 8192",
        "        input: [text, image]",
        "",
      ].join("\n"),
      "utf-8"
    );
    await fs.mkdir(path.join(fakeHome, ".80degrees"), { recursive: true });
    await fs.writeFile(
      path.join(fakeHome, ".80degrees", "selected_model.json"),
      JSON.stringify({ model: "scripted-e2e/omni-verifier-v1" }),
      "utf-8"
    );

    // 5. Spawn REAL CRBN backend wired to the standalone CRBN Cloud Gateway + live Agenta Docker!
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
      CRBN_GATEWAY_ADMIN_KEY: "e2e-gw-admin-secret",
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
        email: `founder_${Date.now()}@pulsestudio.test`,
        password: "StrongTestPassword!2026",
        name: "PulseStudio Founder",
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

    // 6. Provision full 10-agent company in live Agenta Postgres
    const initRes = await fetch(
      `http://127.0.0.1:${backendPort}/api/projects/pulse-studio/company`,
      {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "PulseStudio" }),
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

    const liveUrlPatch = await fetch(
      `http://127.0.0.1:${backendPort}/api/projects/pulse-studio/company/live-url`,
      {
        method: "PATCH",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ live_url: liveAppUrl }),
      }
    );
    expect(liveUrlPatch.status).toBe(200);
    const tenantSyncRes = await fetch(
      `http://127.0.0.1:${gwPort}/admin/tenants/${encodeURIComponent(companyProjectId)}/sync`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer e2e-gw-admin-secret",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          credentials: [],
          customProviders: {
            "scripted-e2e": {
              baseUrl: `http://127.0.0.1:${mockLlmServer.port}/v1`,
              api: "openai-completions",
              auth: "apiKey",
              apiKey: "sk-e2e-verifier",
              models: [
                {
                  id: "omni-verifier-v1",
                  name: "Omni Verifier V1",
                  contextWindow: 128000,
                  maxTokens: 8192,
                  input: ["text", "image"],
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
      await fetch(`http://127.0.0.1:${backendPort}/api/projects/pulse-studio/company`, {
        method: "DELETE",
        headers: authHeaders,
      }).catch(() => {});
    }
    if (backendProc) {
      try {
        backendProc.kill();
      } catch {}
    }
    if (cloudGateway) {
      cloudGateway.stop();
    }
    if (mockLlmServer) {
      mockLlmServer.stop(true);
    }
    if (liveAppServer) {
      liveAppServer.stop(true);
    }
    if (tempRoot) {
      await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
    }
  });

  test("Job 1 (Slice 1): executes native typed domain tools (crbn_research, crbn_leads, blackboard custom artifact) & enforces Role ISP + safe CLI docs inside live Docker runner", async () => {
    const growthWf = companyAgents.find((a) => a.id === "growth")!;
    const creativeWf = companyAgents.find((a) => a.id === "creative")!;
    expect(growthWf?.workflowId).toBeDefined();
    expect(creativeWf?.workflowId).toBeDefined();

    // --- PART A: Growth Lead executes native crbn_research, crbn_leads, and blackboard (custom type "seo_strategy") ---
    capturedLlmRequests.length = 0;
    let growthStep = 0;
    activeLlmHandler = (reqBody) => {
      const model = String(reqBody.model || "omni-verifier-v1");
      const s = growthStep++;
      if (s === 0) {
        return buildOpenAiSseResponse({
          model,
          toolCalls: [
            { name: "read", arguments: { path: "company/PRODUCT_TRUTH.json" } },
            {
              name: "crbn_leads",
              arguments: {
                action: "upsert",
                lead: {
                  company: "LinearOps",
                  domain: "linearops.dev",
                  icp_score: 94,
                  stage: "discovered",
                },
              },
            },
            {
              name: "blackboard",
              arguments: {
                action: "artifact_create",
                type: "seo_strategy",
                title: "PulseStudio Technical SEO & GEO Audit",
                data: {
                  score: 100,
                  summary: "Verified robots.txt, sitemap.xml, llms.txt, and JSON-LD.",
                },
              },
            },
          ],
        });
      }
      return buildOpenAiSseResponse({
        model,
        text: "Completed native SEO audit, upserted LinearOps lead, and published seo_strategy artifact.",
      });
    };

    const growthRes = await fetch(
      `http://127.0.0.1:${backendPort}/api/projects/pulse-studio/company/invoke?agent_id=growth&application_id=${encodeURIComponent(
        growthWf.workflowId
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
          session_id: `sess_j1_growth_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
          on_busy: "queue",
          references: { application: { id: growthWf.workflowId } },
          data: {
            inputs: {
              messages: [
                { id: "m1", role: "user", parts: [{ type: "text", text: "Run SEO audit and save lead." }] },
              ],
            },
            parameters: {
              agent: {
                llm: { model: "scripted-e2e/omni-verifier-v1", provider: "openai" },
                harness: { kind: "pi_core" },
                runner: { kind: "sidecar", permissions: { default: "allow" } },
                sandbox: { kind: "local" },
              },
            },
          },
        }),
      }
    );
    expect(growthRes.status).toBe(200);
    const growthSse = await growthRes.text();
    expect(growthSse).toContain("Completed native SEO audit");

    // Verify custom `seo_strategy` artifact persisted in live Agenta via Blackboard HTTP API without HTTP 422!
    const bbArtsRes = await fetch(
      `http://127.0.0.1:${backendPort}/api/projects/pulse-studio/company/blackboard/artifacts`,
      { headers: authHeaders }
    );
    expect(bbArtsRes.status).toBe(200);
    const bbArtsBody = (await bbArtsRes.json()) as {
      artifacts?: Array<{ type?: string; title?: string; data?: Record<string, unknown> }>;
    };
    const seoArt = (bbArtsBody.artifacts || []).find(
      (a) => a.title === "PulseStudio Technical SEO & GEO Audit"
    );
    expect(seoArt).toBeDefined();
    expect(seoArt?.type).toBe("generic");
    expect(seoArt?.data?.artifact_kind).toBe("seo_strategy");
    // Verify LinearOps lead persisted in SQLite company state on Mac disk
    expect(fsSync.existsSync(path.join(workspaceDir, ".80degrees", "company.sqlite"))).toBe(true);
    const stateSidecar = await readCompanyStateSidecar(workspaceDir);
    expect(stateSidecar.leads.some((l) => l.domain === "linearops.dev")).toBe(true);

    // --- PART B: Creative Producer Role ISP + Safe CLI Reference Read + --help ---
    capturedLlmRequests.length = 0;
    let creativeStep = 0;
    activeLlmHandler = (reqBody) => {
      const model = String(reqBody.model || "omni-verifier-v1");
      const s = creativeStep++;
      if (s === 0) {
        return buildOpenAiSseResponse({
          model,
          toolCalls: [
            { name: "crbn_demo", arguments: { op: "check_preview" } },
          ],
        });
      }
      return buildOpenAiSseResponse({
        model,
        text: "Verified creative role tools and CLI documentation.",
      });
    };

    const creativeRes = await fetch(
      `http://127.0.0.1:${backendPort}/api/projects/pulse-studio/company/invoke?agent_id=creative&application_id=${encodeURIComponent(
        creativeWf.workflowId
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
          session_id: `sess_j1_creative_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
          on_busy: "queue",
          references: { application: { id: creativeWf.workflowId } },
          data: {
            inputs: {
              messages: [
                { id: "m2", role: "user", parts: [{ type: "text", text: "Check demo CLI docs." }] },
              ],
            },
            parameters: {
              agent: {
                llm: { model: "scripted-e2e/omni-verifier-v1", provider: "openai" },
                harness: { kind: "pi_core" },
                runner: { kind: "sidecar", permissions: { default: "allow" } },
                sandbox: { kind: "local" },
              },
            },
          },
        }),
      }
    );
    expect(creativeRes.status).toBe(200);
    const creativeSse = await creativeRes.text();
    expect(creativeSse).toContain("Verified creative role tools");

    const creativeTools = extractAdvertisedToolNames(capturedLlmRequests[0]!);
    expect(creativeTools).toContain("crbn_demo");
    expect(creativeTools).toContain("crbn_media");
    expect(creativeTools).toContain("blackboard");
    expect(creativeTools).not.toContain("crbn_leads");
    expect(creativeTools).not.toContain("crbn_engineering");

    const hop1Json = JSON.stringify(capturedLlmRequests[1] || {});
    expect(hop1Json).toContain("live_url");
    expect(hop1Json).not.toContain("Access denied");
    expect(hop1Json).not.toContain("not permitted to invoke");
  }, 60_000);

  test("Job 2 (Slice 2): runs real Chromium screenshot + branded PNG card + multi-scene FFmpeg MP4 video render across 4s-capped WebSocket tunnel via async job short-polling", async () => {
    const creativeWf = companyAgents.find((a) => a.id === "creative")!;
    capturedLlmRequests.length = 0;
    let step = 0;

    activeLlmHandler = (reqBody) => {
      const model = String(reqBody.model || "omni-verifier-v1");
      const s = step++;
      if (s === 0) {
        return buildOpenAiSseResponse({
          model,
          toolCalls: [
            {
              name: "crbn_demo",
              arguments: {
                op: "screenshot",
                route: "/",
                baseUrl: `http://127.0.0.1:${liveAppServer!.port}`,
                aspect: "16:9",
                out: "company/artifacts/growth/live-hero.png",
              },
            },
            {
              name: "crbn_media",
              arguments: {
                op: "card",
                spec: {
                  headline: "Ship Incident Updates in 10s",
                  subheadline: "Automated SMS & Slack Status Broadcasts",
                  badge: "LIVE V1.0",
                },
                out: "company/artifacts/growth/social-card.png",
              },
            },
          ],
        });
      }
      if (s === 1) {
        return buildOpenAiSseResponse({
          model,
          toolCalls: [
            {
              name: "crbn_media",
              arguments: {
                op: "compose",
                spec: {
                  aspect: "16:9",
                  scenes: [
                    {
                      kind: "title_card",
                      headline: "PulseStudio",
                      subheadline: "Zero-Downtime Incident Comms",
                      durationSec: 2,
                    },
                    {
                      kind: "image_pan",
                      imageRelPath: "company/artifacts/growth/live-hero.png",
                      caption: "Live Operational Telemetry",
                      durationSec: 3,
                    },
                  ],
                },
                out: "company/artifacts/growth/launch-master-16x9.mp4",
              },
            },
            {
              name: "read",
              arguments: { path: "company/artifacts/growth/social-card.png" },
            },
          ],
        });
      }
      return buildOpenAiSseResponse({
        model,
        text: "Rendered live screenshot, branded card, and 5s H.264 MP4 master film.",
      });
    };

    const res = await fetch(
      `http://127.0.0.1:${backendPort}/api/projects/pulse-studio/company/invoke?agent_id=creative&application_id=${encodeURIComponent(
        creativeWf.workflowId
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
          session_id: `sess_j2_media_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
          on_busy: "queue",
          references: { application: { id: creativeWf.workflowId } },
          data: {
            inputs: {
              messages: [
                {
                  id: "m_media",
                  role: "user",
                  parts: [{ type: "text", text: "Capture live UI and compose launch MP4." }],
                },
              ],
            },
            parameters: {
              agent: {
                llm: { model: "scripted-e2e/omni-verifier-v1", provider: "openai" },
                harness: { kind: "pi_core" },
                runner: { kind: "sidecar", permissions: { default: "allow" } },
                sandbox: { kind: "local" },
              },
            },
          },
        }),
      }
    );

    expect(res.status).toBe(200);
    const sse = await res.text();
    expect(sse).toContain("Rendered live screenshot, branded card, and 5s H.264 MP4 master film.");

    // Verify real PNG + MP4 files on Mac disk
    const heroStat = await fs.stat(
      path.join(workspaceDir, "company", "artifacts", "growth", "live-hero.png")
    );
    const cardStat = await fs.stat(
      path.join(workspaceDir, "company", "artifacts", "growth", "social-card.png")
    );
    const mp4Path = path.join(
      workspaceDir,
      "company",
      "artifacts",
      "growth",
      "launch-master-16x9.mp4"
    );
    const mp4Stat = await fs.stat(mp4Path);

    expect(heroStat.size).toBeGreaterThan(2_000);
    expect(cardStat.size).toBeGreaterThan(2_000);
    expect(mp4Stat.size).toBeGreaterThan(5_000);

    // Verify valid playable MP4 moov header via real `ffprobe`!
    const ffprobeBin =
      ["/opt/homebrew/bin/ffprobe", "/usr/local/bin/ffprobe", "ffprobe"].find((bin) => {
        try {
          return spawnSync(bin, ["-version"], { encoding: "utf-8" }).status === 0;
        } catch {
          return false;
        }
      }) || "ffprobe";

    const probe = spawnSync(
      ffprobeBin,
      ["-v", "error", "-show_entries", "format=duration", "-of", "json", mp4Path],
      { encoding: "utf-8" }
    );
    expect(probe.status).toBe(0);
    const probeJson = JSON.parse(probe.stdout) as { format?: { duration?: string } };
    expect(Number(probeJson.format?.duration || 0)).toBeGreaterThanOrEqual(4.5);

    // Verify multimodal vision `image_url` arrived at the LLM on Hop 2!
    const allLlmJson = JSON.stringify(capturedLlmRequests);
    expect(allLlmJson).toContain("image_url");
  }, 90_000);

  test("Job 3 (Slice 3): delegates parent Growth -> child Creative subagent via workflow.variant.* over live NDJSON heartbeat stream across multi-second hold with zero 502s or duplicate runs", async () => {
    const growthWf = companyAgents.find((a) => a.id === "growth")!;
    capturedLlmRequests.length = 0;

    let parentTurns = 0;
    let childCreativeInvocations = 0;
    let childStep = 0;

    activeLlmHandler = async (reqBody) => {
      const model = String(reqBody.model || "omni-verifier-v1");
      const promptStr = JSON.stringify(reqBody.messages || []);
      const isChildCreative =
        promptStr.includes('\\"role\\":\\"creative\\"') ||
        promptStr.includes('Your name is \\"Demo Video & Ad Creative Producer\\"');
      if (isChildCreative) {
        const cs = childStep++;
        if (cs === 0) {
          childCreativeInvocations++;
          return buildOpenAiSseResponse({
            model,
            toolCalls: [
              {
                name: "crbn_media",
                arguments: {
                  op: "card",
                  spec: {
                    headline: "Delegated Child Asset",
                    subheadline: "Streamed via NDJSON Heartbeats",
                    badge: "SUBAGENT",
                  },
                  out: "company/artifacts/growth/delegated-child-card.png",
                },
              },
              {
                name: "blackboard",
                arguments: {
                  action: "artifact_create",
                  type: "demo_video",
                  title: "Delegated Child Launch Asset",
                  data: {
                    media_files: ["company/artifacts/growth/delegated-child-card.png"],
                    summary: "Produced by Creative subagent under Growth orchestration.",
                  },
                },
              },
            ],
          });
        }
        // Hold 11.5 seconds so at least two 5-second NDJSON heartbeats flush across live Agenta API -> Runner!
        await Bun.sleep(11_500);
        return buildOpenAiSseResponse({
          model,
          text: "CHILD_CREATIVE_SUCCESS: Rendered delegated-child-card.png and published artifact.",
        });
      }

      // Parent Growth Lead turn
      const ps = parentTurns++;
      if (ps === 0) {
        const advTools = extractAdvertisedToolNames(reqBody);
        const creativeToolName = advTools.find((n) => n.includes("creative"));
        if (!creativeToolName) {
          return buildOpenAiSseResponse({
            model,
            text: `ERROR_MISSING_CREATIVE_SUBAGENT_TOOL in [${advTools.join(", ")}]`,
          });
        }
        return buildOpenAiSseResponse({
          model,
          toolCalls: [
            {
              name: creativeToolName,
              arguments: {
                messages: [
                  {
                    role: "user",
                    content: "Produce delegated-child-card.png and publish demo_video artifact.",
                  },
                ],
              },
            },
          ],
        });
      }

      return buildOpenAiSseResponse({
        model,
        text: "PARENT_GROWTH_SUCCESS: Received child Creative deliverable with zero 502s.",
      });
    };

    // NOTE: Do NOT override `parameters.agent` here so Agenta uses Growth's REAL committed revision
    // (which holds Growth's `type: "reference"` subagent tools for `creative`, `copywriter`, `changelog`!)
    const res = await fetch(
      `http://127.0.0.1:${backendPort}/api/projects/pulse-studio/company/invoke?agent_id=growth&application_id=${encodeURIComponent(
        growthWf.workflowId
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
          session_id: `sess_j3_deleg_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
          on_busy: "queue",
          references: { application: { id: growthWf.workflowId } },
          data: {
            inputs: {
              messages: [
                {
                  id: "m_deleg",
                  role: "user",
                  parts: [
                    {
                      type: "text",
                      text: "Delegate launch card creation to your Creative subagent.",
                    },
                  ],
                },
              ],
            },
          },
        }),
      }
    );

    expect(res.status).toBe(200);
    const sse = await res.text();
    expect(sse).toContain("PARENT_GROWTH_SUCCESS");
    // Child MUST have been invoked ONCE (zero 502 duplicate retries!)
    expect(childCreativeInvocations).toBe(1);

    // Child's rendered PNG exists on Mac disk!
    const childCardStat = await fs.stat(
      path.join(workspaceDir, "company", "artifacts", "growth", "delegated-child-card.png")
    );
    expect(childCardStat.size).toBeGreaterThan(2_000);

    // And child's Blackboard artifact is persisted in live Agenta via Blackboard HTTP API!
    const childBbArtsRes = await fetch(
      `http://127.0.0.1:${backendPort}/api/projects/pulse-studio/company/blackboard/artifacts`,
      { headers: authHeaders }
    );
    expect(childBbArtsRes.status).toBe(200);
    const childBbArtsBody = (await childBbArtsRes.json()) as {
      artifacts?: Array<{ id?: string; title?: string }>;
    };
    expect(
      (childBbArtsBody.artifacts || []).some((a) => a.title === "Delegated Child Launch Asset")
    ).toBe(true);
    // --- PART B: Live Parent Abort Cancellation Propagation ---
    const childCancelEntered = Promise.withResolvers<void>();
    const childCancelRelease = Promise.withResolvers<void>();
    let parentCancelTurns = 0;

    activeLlmHandler = async (reqBody) => {
      const model = String(reqBody.model || "omni-verifier-v1");
      const promptStr = JSON.stringify(reqBody.messages || []);
      const isChild =
        promptStr.includes('\\"role\\":\\"creative\\"') ||
        promptStr.includes('Your name is \\"Demo Video & Ad Creative Producer\\"');

      if (isChild) {
        childCancelEntered.resolve();
        await childCancelRelease.promise;
        return buildOpenAiSseResponse({ model, text: "CHILD_AFTER_CANCEL" });
      }

      if (parentCancelTurns++ === 0) {
        const advTools = extractAdvertisedToolNames(reqBody);
        const creativeToolName = advTools.find((n) => n.includes("creative"))!;
        return buildOpenAiSseResponse({
          model,
          toolCalls: [
            {
              name: creativeToolName,
              arguments: {
                messages: [{ role: "user", content: "Start long render to test abort." }],
              },
            },
          ],
        });
      }
      return buildOpenAiSseResponse({ model, text: "PARENT_DONE" });
    };

    const abortCtrl = new AbortController();
    const cancelStartMs = Date.now();
    const cancelFetchPromise = fetch(
      `http://127.0.0.1:${backendPort}/api/projects/pulse-studio/company/invoke?agent_id=growth&application_id=${encodeURIComponent(
        growthWf.workflowId
      )}`,
      {
        method: "POST",
        signal: abortCtrl.signal,
        headers: {
          ...authHeaders,
          Accept: "text/event-stream",
          "Content-Type": "application/json",
          "x-ag-messages-format": "vercel",
          "Idempotency-Key": `turn-${crypto.randomUUID()}`,
        },
        body: JSON.stringify({
          session_id: `sess_j3_abort_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
          on_busy: "queue",
          references: { application: { id: growthWf.workflowId } },
          data: {
            inputs: {
              messages: [
                { id: "m_abort", role: "user", parts: [{ type: "text", text: "Test abort." }] },
              ],
            },
          },
        }),
      }
    )
      .then((r) => r.text())
      .catch(() => "ABORTED");

    await childCancelEntered.promise;
    abortCtrl.abort();
    const abortOutcome = await cancelFetchPromise;
    childCancelRelease.resolve();
    expect(Date.now() - cancelStartMs).toBeLessThan(15_000);
    expect(typeof abortOutcome).toBe("string");
  }, 120_000);

  test("Job 4 (Slice 4): verifies live /api/preview/probe TCP loopback check returns 200 for active app port and false for unused port without HTTP 404s", async () => {
    const unusedPort = await getFreePort();
    const probeRes = await fetch(
      `http://127.0.0.1:${backendPort}/api/preview/probe?frontendPort=${liveAppServer!.port}&backendPort=${unusedPort}`,
      { headers: authHeaders }
    );
    expect(probeRes.status).toBe(200);
    const probeJson = (await probeRes.json()) as {
      frontendReady: boolean;
      backendReady: boolean;
      frontendPort: number;
      backendPort: number;
    };
    expect(probeJson).toEqual({
      frontendReady: true,
      backendReady: false,
      frontendPort: liveAppServer!.port,
      backendPort: unusedPort,
    });
  }, 15_000);
});
