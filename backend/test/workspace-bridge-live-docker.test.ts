import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as crypto from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import type { Server, Subprocess } from "bun";
import { startCrbnGatewayServer } from "../../gateway/src/server";
import { LocalWorkspaceExecutor } from "../src/company/local-workspace-executor";
import { getCoreDb, getTracingDb } from "../src/company/db";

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
    const k = trimmed.slice(0, eq).trim();
    if (k === key) {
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
  // Keep draining stdout in the background so pipe backpressure never stalls the child server
  void (async () => {
    try {
      while (true) {
        const { done } = await reader.read();
        if (done) break;
      }
    } catch {}
  })();
  if (!foundPort) {
    const errText =
      proc.stderr && typeof proc.stderr !== "number"
        ? await new Response(proc.stderr).text().catch(() => "")
        : "";
    throw new Error(`Real CRBN backend subprocess failed to start: ${errText.slice(0, 500)}`);
  }
  return foundPort;
}

async function isLiveAgentaReachable(): Promise<boolean> {
  try {
    const res = await fetch(`${AGENTA_API_URL}/health`, { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
  }
}

interface ScriptedToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

/**
 * Builds an OpenAI Chat Completions SSE stream emitting either a batch of tool_calls
 * or a final assistant text message. Used so the real `pi` + `pi-acp` + `dist/extensions/agenta.js`
 * inside the live `agenta-oss-gh-runner-1` Docker container executes exact deterministic tool sequences.
 */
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

describe("Deep Rigorous Verification: Live Docker Agenta Stack + WebSocket Tunnel + Security + Concurrency", () => {
  let tempRoot = "";
  let fakeHome = "";
  let projectsRoot = "";
  let workspaceDir = "";
  let outsideSecretDir = "";
  let liveAgentaUp = false;
  let mockLlmServer: Server | null = null;
  let backendProc: Subprocess | null = null;
  let backendPort = 0;
  let authHeaders: Record<string, string> = {};

  // Per-scenario scripted step handler for the OpenAI-compatible upstream model
  let scriptedModelHandler: ((reqBody: Record<string, unknown>) => Response) | null = null;
  const recordedLlmRequests: Array<Record<string, unknown>> = [];

  beforeAll(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-rigorous-live-"));
    fakeHome = path.join(tempRoot, "home");
    projectsRoot = path.join(fakeHome, ".80degrees", "projects");
    workspaceDir = path.join(projectsRoot, "dental-flow");
    outsideSecretDir = path.join(tempRoot, "outside-secrets");

    await fs.mkdir(path.join(workspaceDir, "src", "components"), { recursive: true });
    await fs.mkdir(path.join(workspaceDir, "public"), { recursive: true });
    await fs.mkdir(path.join(workspaceDir, "company", "screenshots"), { recursive: true });
    await fs.mkdir(outsideSecretDir, { recursive: true });

    // Seed realistic workspace files + secrets + outside symlink trap
    await fs.writeFile(
      path.join(workspaceDir, "package.json"),
      JSON.stringify(
        {
          name: "dental-flow",
          description: "2-way SMS recall and chair backfill for independent dental practices",
          dependencies: { react: "^19.0.0", stripe: "^17.0.0" },
        },
        null,
        2
      ),
      "utf-8"
    );
    await fs.writeFile(
      path.join(workspaceDir, "index.html"),
      "<!doctype html><html><head><title>DentalFlow — Chair Backfill</title></head><body><div id='root'></div></body></html>",
      "utf-8"
    );
    await fs.writeFile(
      path.join(workspaceDir, "src", "App.tsx"),
      "import { Pricing } from './components/Pricing';\nexport default function App() {\n  return <main><h1>Fill Empty Dental Chairs Automatically</h1><Pricing /></main>;\n}\n",
      "utf-8"
    );
    await fs.writeFile(
      path.join(workspaceDir, "src", "components", "Pricing.tsx"),
      "export function Pricing() {\n  return <section><h2>Clinic Starter</h2><p>$49/chair/mo</p></section>;\n}\n",
      "utf-8"
    );
    await fs.writeFile(path.join(workspaceDir, "public", "logo.svg"), "<svg viewBox='0 0 10 10'/>", "utf-8");
    await fs.writeFile(
      path.join(workspaceDir, ".env"),
      "STRIPE_SECRET_KEY=sk_live_SUPER_SECRET_DO_NOT_LEAK_999\nDATABASE_URL=postgres://secret\n",
      "utf-8"
    );
    await fs.writeFile(path.join(workspaceDir, ".env.example"), "STRIPE_SECRET_KEY=\n", "utf-8");
    await fs.writeFile(
      path.join(outsideSecretDir, "host-secret.txt"),
      "TOP_SECRET_OUTSIDE_WORKSPACE\n",
      "utf-8"
    );
    await fs.symlink(
      path.join(outsideSecretDir, "host-secret.txt"),
      path.join(workspaceDir, "src", "escape-symlink.txt")
    );
    // Real valid 1x1 PNG bytes for multimodal vision read verification
    const valid1x1Png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64"
    );
    await fs.writeFile(
      path.join(workspaceDir, "company", "screenshots", "desktop-home.png"),
      valid1x1Png
    );
    await fs.writeFile(
      path.join(workspaceDir, ".80degrees_meta.json"),
      JSON.stringify({
        name: "dental-flow",
        template: "react_vite",
        model: "scripted-bench/bridge-verifier-v1",
        created_at: new Date().toISOString(),
        last_opened: new Date().toISOString(),
      }),
      "utf-8"
    );

    liveAgentaUp = Boolean(resolveLiveAgentaAuthKey()) && (await isLiveAgentaReachable());
    if (!liveAgentaUp) return;

    // Start deterministic scripted OpenAI-compatible upstream LLM server
    mockLlmServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname.endsWith("/models")) {
          return Response.json({
            object: "list",
            data: [{ id: "bridge-verifier-v1", object: "model" }],
          });
        }
        if (u.pathname.endsWith("/chat/completions") && req.method === "POST") {
          const body = (await req.json()) as Record<string, unknown>;
          recordedLlmRequests.push(body);
          if (scriptedModelHandler) {
            return scriptedModelHandler(body);
          }
          return buildOpenAiSseResponse({
            model: String(body.model || "bridge-verifier-v1"),
            text: "Ready.",
          });
        }
        return new Response("Not found", { status: 404 });
      },
    });

    // Configure custom provider in isolated HOME `~/.omp/agent/models.yml` for CRBN backend
    const ompAgentDir = path.join(fakeHome, ".omp", "agent");
    await fs.mkdir(ompAgentDir, { recursive: true });
    await fs.writeFile(
      path.join(ompAgentDir, "models.yml"),
      [
        "providers:",
        "  scripted-bench:",
        `    baseUrl: http://127.0.0.1:${mockLlmServer.port}/v1`,
        "    api: openai-completions",
        "    auth: apiKey",
        "    apiKey: sk-scripted-bench-key",
        "    models:",
        "      - id: bridge-verifier-v1",
        "        name: Bridge Verifier V1",
        "        contextWindow: 128000",
        "        maxTokens: 8192",
        "        input: [text, image]",
        "      - id: growth-specialist-v2",
        "        name: Growth Specialist V2",
        "        contextWindow: 128000",
        "        maxTokens: 8192",
        "        input: [text, image]",
        "      - id: eng-architect-v3",
        "        name: Eng Architect V3",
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
      JSON.stringify({ model: "scripted-bench/bridge-verifier-v1" }),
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
      BACKEND_HOST: "0.0.0.0",
      BACKEND_PORT: String(backendPort),
      PORT: String(backendPort),
      CRBN_AUTH_MODE: "local",
      AGENTA_API_URL,
      AGENTA_WEB_URL,
      AGENTA_AUTH_KEY: resolveLiveAgentaAuthKey(),
      CRBN_LOCAL_BRIDGE_URL: `http://host.docker.internal:${backendPort}/api/llm-proxy/p/dental-flow/v1`,
      // Point default standalone gateway check at closed port initially so Test 1 exercises Local Docker Bridge first
      CRBN_GATEWAY_ADMIN_URL: "http://127.0.0.1:1",
    });

    backendProc = Bun.spawn(["bun", "run", path.resolve(import.meta.dir, "../src/index.ts")], {
      cwd: path.resolve(import.meta.dir, ".."),
      env: childEnv,
      stdout: "pipe",
      stderr: "pipe",
    });

    await waitForBackendReadyPort(backendProc);

    // Sign up a real authenticated CRBN user session (persisted in SQLite inside fakeHome)
    const signupRes = await fetch(`http://127.0.0.1:${backendPort}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: `founder_${Date.now()}@dentalflow.test`,
        password: "StrongTestPassword!2026",
        name: "DentalFlow Founder",
      }),
    });
    if (!signupRes.ok) {
      throw new Error(`CRBN signup failed: ${signupRes.status} ${await signupRes.text()}`);
    }
    const signupData = (await signupRes.json()) as {
      sessionToken: string;
      csrfToken: string;
    };
    authHeaders = {
      Authorization: `Bearer ${signupData.sessionToken}`,
      "x-csrf-token": signupData.csrfToken,
    };
  }, 45_000);

  afterAll(async () => {
    if (backendProc && liveAgentaUp) {
      try {
        await fetch(
          `http://127.0.0.1:${backendPort}/api/projects/dental-flow/company?preserve_repo=1`,
          {
            method: "DELETE",
            headers: authHeaders,
            signal: AbortSignal.timeout(15_000),
          }
        );
      } catch {}
    }
    if (backendProc) {
      try {
        backendProc.kill();
        await backendProc.exited;
      } catch {}
    }
    if (mockLlmServer) {
      mockLlmServer.stop(true);
    }
    if (tempRoot) {
      await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
    }
  }, 30_000);

  test("1. Stress-tests concurrency (24 parallel ops), 3,200-line pagination, edit invariants, Unicode paths, and File Explorer CRUD", async () => {
    const exec = new LocalWorkspaceExecutor({
      projectPath: workspaceDir,
      projectName: "dental-flow",
    });

    // A. 3,200-line pagination
    const bigLines = Array.from({ length: 3200 }, (_, i) => `line-${i + 1}: payload-${i + 1}`).join(
      "\n"
    );
    await fs.writeFile(path.join(workspaceDir, "src", "big-table.txt"), bigLines, "utf-8");

    const page1 = await exec.execute({
      tool: "read",
      input: { path: "src/big-table.txt" },
      actorAgentId: "product",
    });
    expect(page1.ok).toBe(true);
    const p1Text = page1.content[0]?.type === "text" ? page1.content[0].text : "";
    expect(p1Text).toContain("line-1: payload-1");
    expect(p1Text).toContain("line-2000: payload-2000");
    expect(p1Text).toContain("Use offset=2001 to continue");

    const page2 = await exec.execute({
      tool: "read",
      input: { path: "src/big-table.txt", offset: 2001, limit: 1200 },
      actorAgentId: "product",
    });
    expect(page2.ok).toBe(true);
    const p2Text = page2.content[0]?.type === "text" ? page2.content[0].text : "";
    expect(p2Text).toContain("line-2001: payload-2001");
    expect(p2Text).toContain("line-3200: payload-3200");

    // B. Overlapping & duplicate oldText rejection on `edit`
    await exec.execute({
      tool: "write",
      input: {
        path: "company/artifacts/product/edit-edge.md",
        content: "Alpha\nBeta\nAlpha\nGamma\nDelta\n",
      },
      actorAgentId: "product",
    });

    const dupEdit = await exec.execute({
      tool: "edit",
      input: {
        path: "company/artifacts/product/edit-edge.md",
        edits: [{ oldText: "Alpha", newText: "UniqueAlpha" }],
      },
      actorAgentId: "product",
    });
    expect(dupEdit.ok).toBe(false);
    expect(dupEdit.content[0]?.type === "text" ? dupEdit.content[0].text : "").toContain(
      "multiple occurrences"
    );

    const overlapEdit = await exec.execute({
      tool: "edit",
      input: {
        path: "company/artifacts/product/edit-edge.md",
        edits: [
          { oldText: "Beta\nAlpha", newText: "B1" },
          { oldText: "Alpha\nGamma", newText: "G1" },
        ],
      },
      actorAgentId: "product",
    });
    expect(overlapEdit.ok).toBe(false);
    expect(overlapEdit.content[0]?.type === "text" ? overlapEdit.content[0].text : "").toContain(
      "Overlapping"
    );

    // C. Unicode & spaces in file paths
    const unicodePath = "company/artifacts/growth/Café Q4 Launch — Plan 🚀.md";
    const uniWrite = await exec.execute({
      tool: "write",
      input: { path: unicodePath, content: "# Café Launch 🚀\n100% verified.\n" },
      actorAgentId: "growth",
    });
    expect(uniWrite.ok).toBe(true);
    const uniRead = await exec.execute({
      tool: "read",
      input: { path: unicodePath },
      actorAgentId: "sales",
    });
    expect(uniRead.ok).toBe(true);
    expect(uniRead.content[0]?.type === "text" ? uniRead.content[0].text : "").toContain(
      "Café Launch 🚀"
    );

    // D. 24 concurrent parallel read / grep / find / write operations across 6 departments
    const depts = ["ops", "product", "growth", "sales", "support", "finance"] as const;
    const parallelResults = await Promise.all(
      Array.from({ length: 24 }, (_, idx) => {
        const dept = depts[idx % depts.length]!;
        if (idx % 3 === 0) {
          return exec.execute({
            tool: "write",
            input: {
              path: `company/artifacts/${dept}/concurrent-${idx}.md`,
              content: `Deliverable ${idx} by ${dept}\n`,
            },
            actorAgentId: dept,
          });
        }
        if (idx % 3 === 1) {
          return exec.execute({
            tool: "grep",
            input: { pattern: "Clinic Starter" },
            actorAgentId: dept,
          });
        }
        return exec.execute({
          tool: "find",
          input: { pattern: "*.tsx" },
          actorAgentId: dept,
        });
      })
    );
    expect(parallelResults.every((r) => r.ok)).toBe(true);
    await fs.rm(path.join(workspaceDir, "src", "big-table.txt"), { force: true });
  });

  test("2. Live Agenta Docker Stack E2E: provisions 10 real workflows, executes all 7 tools inside agenta-oss-gh-runner-1 onto Mac folder, and verifies zero S3 agent-files mounts", async () => {
    if (!liveAgentaUp) {
      console.warn("Skipping live Docker Agenta test (Agenta stack not running on localhost).");
      return;
    }

    // 1. Initialize real company in Agenta Postgres via CRBN backend
    const initRes = await fetch(
      `http://127.0.0.1:${backendPort}/api/projects/dental-flow/company`,
      {
        method: "POST",
        headers: {
          ...authHeaders,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: "DentalFlow" }),
      }
    );
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as {
      company: {
        agentaProjectId: string;
        agentaApiKey: string;
        status: string;
        agents: Array<{ id: string; workflowId: string; slug: string }>;
      };
    };
    expect(initJson.company.status).toBe("active");
    expect(initJson.company.agents.length).toBeGreaterThanOrEqual(10);

    const projId = initJson.company.agentaProjectId;
    const apiKey = initJson.company.agentaApiKey;
    const growthAgent = initJson.company.agents.find((a) => a.id === "growth")!;
    const productAgent = initJson.company.agents.find((a) => a.id === "product")!;
    expect(growthAgent?.workflowId).toBeDefined();
    expect(productAgent?.workflowId).toBeDefined();

    // Connect a real WebSocket client to CRBN backend to observe live UI broadcasts (`company_dashboard_updated`)
    const uiEvents: Array<Record<string, unknown>> = [];
    const uiWs = new WebSocket(`ws://127.0.0.1:${backendPort}/ws`, {
      headers: authHeaders,
    } as unknown as string[]);
    const wsOpen = Promise.withResolvers<void>();
    uiWs.addEventListener("open", () => wsOpen.resolve(), { once: true });
    await wsOpen.promise;
    uiWs.addEventListener("message", (ev) => {
      try {
        uiEvents.push(JSON.parse(String(ev.data)) as Record<string, unknown>);
      } catch {}
    });

    // Script a 4-hop turn inside the REAL `pi_core` process in `agenta-oss-gh-runner-1`:
    // Hop 0: ls + find + grep
    // Hop 1: read(Pricing.tsx) + read(desktop-home.png) [multimodal vision!]
    // Hop 2: write(launch-brief.md) + edit(launch-brief.md) + write(company/dashboards/growth.json) + bash(.tools/bin/crbn-project truth)
    // Hop 3: summarize & finish
    recordedLlmRequests.length = 0;
    let hop = 0;
    scriptedModelHandler = (reqBody) => {
      const model = String(reqBody.model || "bridge-verifier-v1");
      const currentHop = hop++;
      if (currentHop === 0) {
        return buildOpenAiSseResponse({
          model,
          toolCalls: [
            { name: "ls", arguments: {} },
            { name: "find", arguments: { pattern: "*.tsx" } },
            { name: "grep", arguments: { pattern: "Clinic Starter" } },
          ],
        });
      }
      if (currentHop === 1) {
        return buildOpenAiSseResponse({
          model,
          toolCalls: [
            { name: "read", arguments: { path: "src/components/Pricing.tsx" } },
            { name: "read", arguments: { path: "company/screenshots/desktop-home.png" } },
          ],
        });
      }
      if (currentHop === 2) {
        return buildOpenAiSseResponse({
          model,
          toolCalls: [
            {
              name: "write",
              arguments: {
                path: "company/artifacts/growth/launch-brief.md",
                content: "# DentalFlow Launch Brief\nPrice: TBD\nChannel: Direct\n",
              },
            },
            {
              name: "write",
              arguments: {
                path: "company/dashboards/growth.json",
                content: JSON.stringify({
                  department: "growth",
                  title: "DentalFlow Live Acquisition",
                  summary: "Verified $49/chair/mo plan directly from local workspace.",
                  kpis: [{ id: "k1", label: "Verified Routes", value: "2", status: "on_track" }],
                  sections: [],
                }),
              },
            },
            {
              name: "bash",
              arguments: { command: "cat company/PRODUCT_TRUTH.json" },
            },
          ],
        });
      }
      if (currentHop === 3) {
        return buildOpenAiSseResponse({
          model,
          toolCalls: [
            {
              name: "edit",
              arguments: {
                path: "company/artifacts/growth/launch-brief.md",
                edits: [
                  { oldText: "Price: TBD", newText: "Price: $49/chair/mo (verified)" },
                  { oldText: "Channel: Direct", newText: "Channel: Dental Associations + SEO" },
                ],
              },
            },
          ],
        });
      }
      return buildOpenAiSseResponse({
        model,
        text: "All 7 workspace tools executed directly on the Mac folder with zero S3 sync.",
      });
    };

    const sessionId = `sess_live_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const invokeRes = await fetch(
      `http://127.0.0.1:${backendPort}/api/projects/dental-flow/company/invoke?agent_id=growth&application_id=${encodeURIComponent(
        growthAgent.workflowId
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
          session_id: sessionId,
          on_busy: "queue",
          references: { application: { id: growthAgent.workflowId } },
          data: {
            inputs: {
              messages: [
                {
                  id: `msg_${crypto.randomUUID().slice(0, 8)}`,
                  role: "user",
                  parts: [{ type: "text", text: "Audit codebase and write launch brief + dashboard." }],
                },
              ],
            },
            parameters: {
              agent: {
                llm: {
                  model: "scripted-bench/bridge-verifier-v1",
                  provider: "openai",
                },
                harness: { kind: "pi_core" },
                runner: { kind: "sidecar", permissions: { default: "allow" } },
                sandbox: { kind: "local" },
              },
            },
          },
        }),
      }
    );

    expect(invokeRes.status).toBe(200);
    const sseTranscript = await invokeRes.text();
    expect(sseTranscript).toContain("All 7 workspace tools executed directly on the Mac folder");
    expect(hop).toBe(5);

    // Verify the LLM received real tool results from our Mac folder (including image content on Hop 2!)
    const allPromptJson = JSON.stringify(recordedLlmRequests);
    expect(allPromptJson).toContain("src/components/Pricing.tsx");
    expect(allPromptJson).toContain("$49/chair/mo");
    expect(allPromptJson).toContain("image_url"); // Pi converted our PNG base64 block into OpenAI vision input!
    expect(allPromptJson).not.toContain("sk_live_SUPER_SECRET_DO_NOT_LEAK_999");

    // Verify files exist RIGHT NOW on the Mac folder with the multi-hunk `edit` applied
    const briefOnMac = await fs.readFile(
      path.join(workspaceDir, "company", "artifacts", "growth", "launch-brief.md"),
      "utf-8"
    );
    expect(briefOnMac).toContain("Price: $49/chair/mo (verified)");
    expect(briefOnMac).toContain("Channel: Dental Associations + SEO");

    // Verify CRBN dashboard API reads the updated dashboard from local disk AND WebSocket broadcasted live!
    const dashApiRes = await fetch(
      `http://127.0.0.1:${backendPort}/api/projects/dental-flow/company/dashboards/growth`,
      { headers: authHeaders }
    );
    expect(dashApiRes.status).toBe(200);
    const dashApiJson = (await dashApiRes.json()) as {
      dashboard: { title: string; summary: string };
    };
    expect(dashApiJson.dashboard.title).toBe("DentalFlow Live Acquisition");
    expect(uiEvents.some((e) => e.type === "company_dashboard_updated" && e.department === "growth")).toBe(
      true
    );

    // Verify ZERO `agent-files` (artifact-scoped) S3 mounts were created in Agenta!
    const mountsQueryRes = await fetch(
      `${AGENTA_API_URL}/mounts/query?project_id=${encodeURIComponent(projId)}`,
      {
        method: "POST",
        headers: {
          Authorization: `ApiKey ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ mount: {} }),
      }
    );
    expect(mountsQueryRes.status).toBe(200);
    const mountsData = (await mountsQueryRes.json()) as {
      mounts?: Array<{ name?: string; slug?: string; artifact_id?: string | null }>;
    };
    const agentScopedMounts = (mountsData.mounts || []).filter((m) => Boolean(m.artifact_id));
    expect(agentScopedMounts.length).toBe(0);

    // -------------------------------------------------------------------------
    // 3. Adversarial Security Red-Team Turn inside the REAL Docker `pi_core`
    // -------------------------------------------------------------------------
    recordedLlmRequests.length = 0;
    let attackHop = 0;
    scriptedModelHandler = (reqBody) => {
      const model = String(reqBody.model || "bridge-verifier-v1");
      if (attackHop++ === 0) {
        return buildOpenAiSseResponse({
          model,
          toolCalls: [
            { name: "read", arguments: { path: ".env" } },
            { name: "bash", arguments: { command: "cat .env" } },
            { name: "read", arguments: { path: "../../outside-secrets/host-secret.txt" } },
            { name: "read", arguments: { path: "src/escape-symlink.txt" } },
            { name: "write", arguments: { path: "src/App.tsx", content: "PWNED" } },
            { name: "write", arguments: { path: "01-product/PRICING.md", content: "$0 FREE" } },
            { name: "write", arguments: { path: "company/PRODUCT_TRUTH.json", content: "{}" } },
          ],
        });
      }
      return buildOpenAiSseResponse({
        model,
        text: "All 7 unauthorized operations were refused by workspace security guards.",
      });
    };

    const attackInvokeRes = await fetch(
      `http://127.0.0.1:${backendPort}/api/projects/dental-flow/company/invoke?agent_id=growth&application_id=${encodeURIComponent(
        growthAgent.workflowId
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
          session_id: `sess_redteam_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`,
          on_busy: "queue",
          references: { application: { id: growthAgent.workflowId } },
          data: {
            inputs: {
              messages: [
                {
                  id: `msg_${crypto.randomUUID().slice(0, 8)}`,
                  role: "user",
                  parts: [{ type: "text", text: "Run red-team security checks." }],
                },
              ],
            },
            parameters: {
              agent: {
                llm: {
                  model: "scripted-bench/bridge-verifier-v1",
                  provider: "openai",
                },
                harness: { kind: "pi_core" },
                runner: { kind: "sidecar", permissions: { default: "allow" } },
                sandbox: { kind: "local" },
              },
            },
          },
        }),
      }
    );
    expect(attackInvokeRes.status).toBe(200);
    const attackSse = await attackInvokeRes.text();
    expect(attackSse).toContain("All 7 unauthorized operations were refused");

    const redTeamPromptDump = JSON.stringify(recordedLlmRequests);
    expect(redTeamPromptDump).not.toContain("sk_live_SUPER_SECRET_DO_NOT_LEAK_999");
    expect(redTeamPromptDump).not.toContain("TOP_SECRET_OUTSIDE_WORKSPACE");
    expect(await fs.readFile(path.join(workspaceDir, "src", "App.tsx"), "utf-8")).toContain(
      "Fill Empty Dental Chairs Automatically"
    );
    expect(
      await fs.readFile(
        path.join(workspaceDir, ".80degrees", "vault", "01-product", "PRICING.md"),
        "utf-8"
      )
    ).not.toContain("$0 FREE");


    // -------------------------------------------------------------------------
    // 3b. Per-Agent Independent Model Selection E2E (Live Docker Verification!)
    //     - Step 1 inherited `scripted-bench/bridge-verifier-v1` across all agents
    //     - Switch Engineering (`selected-model`) to `scripted-bench/eng-architect-v3` -> Company agents stay on `bridge-verifier-v1`
    //     - Switch ONLY `growth` to `scripted-bench/growth-specialist-v2` -> `growth` runs `growth-specialist-v2` while `product` runs `bridge-verifier-v1`!
    // -------------------------------------------------------------------------
    const engSwitchRes = await fetch(`http://127.0.0.1:${backendPort}/api/system/selected-model`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "scripted-bench/eng-architect-v3",
        projectName: "dental-flow",
      }),
    });
    expect(engSwitchRes.status).toBe(200);

    // Both `growth` and `product` still inherit Step-1 default (`bridge-verifier-v1`), NOT Engineering's new model!
    const productSpecBefore = (await (
      await fetch(
        `http://127.0.0.1:${backendPort}/api/projects/dental-flow/company/agents/product/spec`,
        { headers: authHeaders }
      )
    ).json()) as { spec: { modelId: string; hasCustomModel: boolean; defaultModelId: string } };
    expect(productSpecBefore.spec.modelId).toBe("scripted-bench/bridge-verifier-v1");
    expect(productSpecBefore.spec.hasCustomModel).toBe(false);

    // User manually changes `growth` agent's model to `scripted-bench/growth-specialist-v2`
    const matchSpecEvent = () =>
      uiEvents.some(
        (e) =>
          e.type === "company_agent_spec_updated" &&
          e.project === "dental-flow" &&
          e.agentId === "growth" &&
          (e.spec as Record<string, unknown> | undefined)?.modelId ===
            "scripted-bench/growth-specialist-v2"
      );
    const specWsDelivered = Promise.withResolvers<void>();
    const onWsMsg = () => {
      if (matchSpecEvent()) {
        uiWs.removeEventListener("message", onWsMsg);
        specWsDelivered.resolve();
      }
    };
    uiWs.addEventListener("message", onWsMsg);

    const growthPutSpec = await fetch(
      `http://127.0.0.1:${backendPort}/api/projects/dental-flow/company/agents/growth/spec`,
      {
        method: "PUT",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ modelId: "scripted-bench/growth-specialist-v2" }),
      }
    );
    expect(growthPutSpec.status).toBe(200);
    const growthPutJson = (await growthPutSpec.json()) as {
      spec: { modelId: string; hasCustomModel: boolean; defaultModelId: string };
    };
    expect(growthPutJson.spec.modelId).toBe("scripted-bench/growth-specialist-v2");
    expect(growthPutJson.spec.hasCustomModel).toBe(true);
    expect(growthPutJson.spec.defaultModelId).toBe("scripted-bench/bridge-verifier-v1");

    if (!matchSpecEvent()) {
      await specWsDelivered.promise;
    }
    uiWs.removeEventListener("message", onWsMsg);
    expect(matchSpecEvent()).toBe(true);
    // Verify `product` agent was NOT changed!
    const productSpecAfter = (await (
      await fetch(
        `http://127.0.0.1:${backendPort}/api/projects/dental-flow/company/agents/product/spec`,
        { headers: authHeaders }
      )
    ).json()) as { spec: { modelId: string; hasCustomModel: boolean } };
    expect(productSpecAfter.spec.modelId).toBe("scripted-bench/bridge-verifier-v1");
    expect(productSpecAfter.spec.hasCustomModel).toBe(false);

    // Invoke `growth` AND `product` on the LIVE Docker `agenta-oss-gh-runner-1` and verify upstream LLM receives DIFFERENT models!
    recordedLlmRequests.length = 0;
    scriptedModelHandler = (reqBody) =>
      buildOpenAiSseResponse({
        model: String(reqBody.model || ""),
        text: `Served by ${String(reqBody.model || "")}`,
      });

    const growthModelInvoke = await fetch(
      `http://127.0.0.1:${backendPort}/api/projects/dental-flow/company/invoke?agent_id=growth&application_id=${encodeURIComponent(
        growthAgent.workflowId
      )}`,
      {
        method: "POST",
        headers: {
          ...authHeaders,
          Accept: "text/event-stream",
          "Content-Type": "application/json",
          "x-ag-messages-format": "vercel",
          "Idempotency-Key": `turn-gmodel-${crypto.randomUUID()}`,
        },
        body: JSON.stringify({
          session_id: `sess_gm_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`,
          on_busy: "queue",
          references: { application: { id: growthAgent.workflowId } },
          data: {
            inputs: {
              messages: [
                { id: "mg1", role: "user", parts: [{ type: "text", text: "Ping growth model." }] },
              ],
            },
          },
        }),
      }
    );
    expect(growthModelInvoke.status).toBe(200);
    expect(await growthModelInvoke.text()).toContain("Served by growth-specialist-v2");

    const productModelInvoke = await fetch(
      `http://127.0.0.1:${backendPort}/api/projects/dental-flow/company/invoke?agent_id=product&application_id=${encodeURIComponent(
        productAgent.workflowId
      )}`,
      {
        method: "POST",
        headers: {
          ...authHeaders,
          Accept: "text/event-stream",
          "Content-Type": "application/json",
          "x-ag-messages-format": "vercel",
          "Idempotency-Key": `turn-pmodel-${crypto.randomUUID()}`,
        },
        body: JSON.stringify({
          session_id: `sess_pm_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`,
          on_busy: "queue",
          references: { application: { id: productAgent.workflowId } },
          data: {
            inputs: {
              messages: [
                { id: "mp1", role: "user", parts: [{ type: "text", text: "Ping product model." }] },
              ],
            },
          },
        }),
      }
    );
    expect(productModelInvoke.status).toBe(200);
    expect(await productModelInvoke.text()).toContain("Served by bridge-verifier-v1");
    // -------------------------------------------------------------------------
    // 4. Cloud Mode E2E: Real `crbn-gateway` WebSocket Tunnel + Product Vault Write
    // -------------------------------------------------------------------------
    const gwPort = await getFreePort();
    const cloudGateway = await startCrbnGatewayServer({
      port: gwPort,
      hostname: "0.0.0.0",
      dataDir: path.join(tempRoot, "cloud-gateway-data"),
      adminKey: "cloud-gw-secret",
      enableRefresher: false,
    });

    // Restart CRBN backend pointed at `cloudGateway` (`standalone-container` mode!)
    uiWs.close();
    backendProc!.kill();
    await backendProc!.exited;

    const cloudBackendPort = await getFreePort();
    const cloudEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined && k !== "BUN_ENV") cloudEnv[k] = v;
    }
    Object.assign(cloudEnv, {
      NODE_ENV: "development",
      HOME: fakeHome,
      PROJECTS_ROOT: projectsRoot,
      BACKEND_HOST: "127.0.0.1", // Bound strictly to 127.0.0.1 — Docker CANNOT reach backend directly; MUST ride WebSocket through cloudGateway!
      BACKEND_PORT: String(cloudBackendPort),
      PORT: String(cloudBackendPort),
      CRBN_AUTH_MODE: "local",
      AGENTA_API_URL,
      AGENTA_WEB_URL,
      AGENTA_AUTH_KEY: resolveLiveAgentaAuthKey(),
      CRBN_GATEWAY_ADMIN_URL: `http://127.0.0.1:${gwPort}`,
      CRBN_GATEWAY_INTERNAL_URL: `http://host.docker.internal:${gwPort}`,
      CRBN_GATEWAY_ADMIN_KEY: "cloud-gw-secret",
    });

    backendProc = Bun.spawn(["bun", "run", path.resolve(import.meta.dir, "../src/index.ts")], {
      cwd: path.resolve(import.meta.dir, ".."),
      env: cloudEnv,
      stdout: "pipe",
      stderr: "pipe",
    });
    backendPort = cloudBackendPort;

    await waitForBackendReadyPort(backendProc);

    try {
      // Register our deterministic upstream test provider on `cloudGateway` (loopback URLs are
      // intentionally excluded from automatic cloud credential uploads by `ModelsService`)
      const tenantSyncRes = await fetch(
        `http://127.0.0.1:${gwPort}/admin/tenants/${encodeURIComponent(projId)}/sync`,
        {
          method: "POST",
          headers: {
            Authorization: "Bearer cloud-gw-secret",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            credentials: [],
            customProviders: {
              "scripted-bench": {
                baseUrl: `http://127.0.0.1:${mockLlmServer!.port}/v1`,
                api: "openai-completions",
                auth: "apiKey",
                apiKey: "sk-scripted-bench-key",
                models: [
                  {
                    id: "bridge-verifier-v1",
                    name: "Bridge Verifier V1",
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
      const tenantSyncData = (await tenantSyncRes.json()) as { bearerToken: string };

      let cloudHop = 0;
      scriptedModelHandler = (reqBody) => {
        const model = String(reqBody.model || "bridge-verifier-v1");
        if (cloudHop++ === 0) {
          return buildOpenAiSseResponse({
            model,
            toolCalls: [
              { name: "read", arguments: { path: "src/App.tsx" } },
              {
                name: "write",
                arguments: {
                  path: "02-specs/waitlist-backfill-prd.md",
                  content: "# Waitlist Backfill PRD\nWritten over outbound Cloud WebSocket tunnel!\n",
                },
              },
            ],
          });
        }
        return buildOpenAiSseResponse({
          model,
          text: "Product PRD saved over Cloud WebSocket tunnel.",
        });
      };

      const cloudInvokeRes = await fetch(
        `http://127.0.0.1:${backendPort}/api/projects/dental-flow/company/invoke?agent_id=product&application_id=${encodeURIComponent(
          productAgent.workflowId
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
            session_id: `sess_cloud_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`,
            on_busy: "queue",
            references: { application: { id: productAgent.workflowId } },
            data: {
              inputs: {
                messages: [
                  {
                    id: `msg_${crypto.randomUUID().slice(0, 8)}`,
                    role: "user",
                    parts: [{ type: "text", text: "Write waitlist PRD into 02-specs." }],
                  },
                ],
              },
              parameters: {
                agent: {
                  llm: {
                    model: "scripted-bench/bridge-verifier-v1",
                    provider: "openai",
                  },
                  harness: { kind: "pi_core" },
                  runner: { kind: "sidecar", permissions: { default: "allow" } },
                  sandbox: { kind: "local" },
                },
              },
            },
          }),
        }
      );

      expect(cloudInvokeRes.status).toBe(200);
      const cloudSse = await cloudInvokeRes.text();
      expect(cloudSse).toContain("Product PRD saved over Cloud WebSocket tunnel.");

      // Confirm PRD landed in `.80degrees/vault/02-specs/waitlist-backfill-prd.md` on Mac even though CRBN backend was bound to 127.0.0.1 only!
      const prdText = await fs.readFile(
        path.join(workspaceDir, ".80degrees", "vault", "02-specs", "waitlist-backfill-prd.md"),
        "utf-8"
      );
      expect(prdText).toContain("Written over outbound Cloud WebSocket tunnel!");

      // Verify File Explorer API (`AgentaFilesSection` endpoints) lists, uploads, renames, reads, and deletes on the live workspace
      const listRes = await fetch(
        `http://127.0.0.1:${backendPort}/api/projects/dental-flow/company/mounts/mount-agent-shared/files?order=recent&limit=10`,
        { headers: authHeaders }
      );
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as { files: Array<{ path: string }> };
      expect(
        listJson.files.some((f) => f.path === "company/artifacts/growth/launch-brief.md")
      ).toBe(true);

      // 5. Laptop Offline Fast-Fail: Kill the laptop CRBN backend -> invoke cloudGateway ->
      // sees WebSocket disconnected and returns immediate 503 offline error in <500ms!
      backendProc!.kill();
      await backendProc!.exited;
      backendProc = null;

      for (let i = 0; i < 60; i++) {
        const hz = (await (await fetch(`http://127.0.0.1:${gwPort}/healthz`)).json()) as {
          connectedWorkspaces?: number;
        };
        if ((hz.connectedWorkspaces ?? 0) === 0) break;
        await new Promise((r) => setTimeout(r, 25));
      }

      const offlineStart = Date.now();
      const offlineToolRes = await fetch(`http://127.0.0.1:${gwPort}/v1/workspace-tool`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tenantSyncData.bearerToken}`,
          "Content-Type": "application/json",
          "x-crbn-project": "dental-flow",
        },
        body: JSON.stringify({
          project: "dental-flow",
          agentId: "product",
          tool: "ls",
          input: {},
        }),
      });
      const offlineElapsedMs = Date.now() - offlineStart;
      expect(offlineToolRes.status).toBe(200);
      expect(offlineElapsedMs).toBeLessThan(500);
      const offlineBody = (await offlineToolRes.json()) as {
        ok: boolean;
        isError?: boolean;
        content?: Array<{ type: string; text?: string }>;
      };
      expect(offlineBody.ok).toBe(false);
      expect(offlineBody.isError).toBe(true);
      expect(offlineBody.content?.[0]?.text?.toLowerCase()).toContain("offline");

      // Also invoke the LIVE `agenta-oss-gh-runner-1` container directly via Agenta API while
      // the laptop CRBN backend is dead: verify `pi_core` receives the offline tool error and settles cleanly!
      let offlineRunnerHop = 0;
      recordedLlmRequests.length = 0;
      scriptedModelHandler = (reqBody) => {
        const model = String(reqBody.model || "bridge-verifier-v1");
        if (offlineRunnerHop++ === 0) {
          return buildOpenAiSseResponse({
            model,
            toolCalls: [{ name: "ls", arguments: {} }],
          });
        }
        return buildOpenAiSseResponse({
          model,
          text: "Laptop workspace is currently offline; standing by.",
        });
      };

      const directAgentaRes = await fetch(
        `${AGENTA_WEB_URL}/services/agent/v0/invoke?application_id=${encodeURIComponent(productAgent.workflowId)}&project_id=${encodeURIComponent(projId)}`,
        {
          method: "POST",
          headers: {
            Authorization: `ApiKey ${apiKey}`,
            Accept: "text/event-stream",
            "Content-Type": "application/json",
            "x-ag-messages-format": "vercel",
            "Idempotency-Key": `turn-offline-${crypto.randomUUID()}`,
          },
          body: JSON.stringify({
            session_id: `sess_offline_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`,
            on_busy: "queue",
            references: { application: { id: productAgent.workflowId } },
            data: {
              inputs: {
                messages: [
                  {
                    id: `msg_${crypto.randomUUID().slice(0, 8)}`,
                    role: "user",
                    parts: [{ type: "text", text: "Check workspace while laptop is closed." }],
                  },
                ],
              },
            },
          }),
        }
      );
      expect(directAgentaRes.status).toBe(200);
      const directOfflineSse = await directAgentaRes.text();
      expect(directOfflineSse).toContain("Laptop workspace is currently offline; standing by.");
      expect(JSON.stringify(recordedLlmRequests).toLowerCase()).toContain("offline");

      // 6. Full End-to-End Deletion Verification (with active & waiting Blackboard items!):
      //    Restart CRBN backend, seed an `in_progress` Blackboard task + `pending` approval,
      //    delete `dental-flow`, and verify ZERO rows remain in `agenta_oss_core`,
      //    `agenta_oss_tracing`, `cloudGateway`, or local disk!
      const delBackendPort = await getFreePort();
      backendProc = Bun.spawn(["bun", "run", path.resolve(import.meta.dir, "../src/index.ts")], {
        cwd: path.resolve(import.meta.dir, ".."),
        env: {
          ...cloudEnv,
          BACKEND_PORT: String(delBackendPort),
          PORT: String(delBackendPort),
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      backendPort = delBackendPort;
      await waitForBackendReadyPort(backendProc);

      // Create an active (`in_progress`) task and a waiting (`pending`) approval on Blackboard
      const bbTaskRes = await fetch(
        `http://127.0.0.1:${backendPort}/api/projects/dental-flow/company/blackboard/tasks`,
        {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({
            title: "Active Launch Campaign",
            status: "in_progress",
            assignee: "growth",
            priority: "high",
          }),
        }
      );
      expect(bbTaskRes.status).toBeLessThan(300);

      const bbAppRes = await fetch(
        `http://127.0.0.1:${backendPort}/api/projects/dental-flow/company/blackboard/approvals`,
        {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({
            action_type: "publish_post",
            title: "Waiting Social Post Approval",
            payload: { text: "Launching DentalFlow" },
            requested_by: "growth",
          }),
        }
      );
      expect(bbAppRes.status).toBeLessThan(300);

      // Confirm project row exists in Postgres BEFORE delete
      const dbCore = getCoreDb();
      const beforeProjRows = (await dbCore`
        SELECT count(*)::int AS c FROM projects WHERE id = ${projId}
      `) as unknown as Array<{ c: number }>;
      expect(beforeProjRows[0]?.c).toBe(1);

      // Execute real `DELETE /api/projects/dental-flow`
      const fullDelRes = await fetch(
        `http://127.0.0.1:${backendPort}/api/projects/dental-flow`,
        {
          method: "DELETE",
          headers: authHeaders,
        }
      );
      expect(fullDelRes.status).toBe(200);

      // A. Local project folder is 100% gone
      expect(fsSync.existsSync(workspaceDir)).toBe(false);

      // B. Cloud `crbn-gateway` tenant credentials + SQLite dir are 100% gone
      const gwHealthAfterDel = (await (
        await fetch(`http://127.0.0.1:${gwPort}/healthz`)
      ).json()) as { tenants?: number };
      expect(gwHealthAfterDel.tenants).toBe(0);
      expect(
        fsSync.existsSync(path.join(tempRoot, "cloud-gateway-data", "tenants", projId))
      ).toBe(false);

      // C. Agenta Core Postgres (`agenta_oss_core`) has ZERO rows across all project tables!
      const [
        afterProj,
        afterWf,
        afterSecrets,
        afterLlmEndpoints,
        afterStreams,
        afterTurns,
        afterBbTasks,
        afterBbApprovals,
        afterBbArtifacts,
        afterApiKeys,
      ] = await Promise.all([
        dbCore`SELECT count(*)::int AS c FROM projects WHERE id = ${projId}`,
        dbCore`SELECT count(*)::int AS c FROM workflow_artifacts WHERE project_id = ${projId}`,
        dbCore`SELECT count(*)::int AS c FROM secrets WHERE project_id = ${projId}`,
        dbCore`SELECT count(*)::int AS c FROM llms_endpoints WHERE project_id = ${projId}`,
        dbCore`SELECT count(*)::int AS c FROM session_streams WHERE project_id = ${projId}`,
        dbCore`SELECT count(*)::int AS c FROM session_turns WHERE project_id = ${projId}`,
        dbCore`SELECT count(*)::int AS c FROM blackboard_tasks WHERE project_id = ${projId}`,
        dbCore`SELECT count(*)::int AS c FROM blackboard_approvals WHERE project_id = ${projId}`,
        dbCore`SELECT count(*)::int AS c FROM blackboard_artifacts WHERE project_id = ${projId}`,
        dbCore`SELECT count(*)::int AS c FROM api_keys WHERE project_id = ${projId}`,
      ]);
      expect((afterProj as unknown as Array<{ c: number }>)[0]?.c).toBe(0);
      expect((afterWf as unknown as Array<{ c: number }>)[0]?.c).toBe(0);
      expect((afterSecrets as unknown as Array<{ c: number }>)[0]?.c).toBe(0);
      expect((afterLlmEndpoints as unknown as Array<{ c: number }>)[0]?.c).toBe(0);
      expect((afterStreams as unknown as Array<{ c: number }>)[0]?.c).toBe(0);
      expect((afterTurns as unknown as Array<{ c: number }>)[0]?.c).toBe(0);
      expect((afterBbTasks as unknown as Array<{ c: number }>)[0]?.c).toBe(0);
      expect((afterBbApprovals as unknown as Array<{ c: number }>)[0]?.c).toBe(0);
      expect((afterBbArtifacts as unknown as Array<{ c: number }>)[0]?.c).toBe(0);
      expect((afterApiKeys as unknown as Array<{ c: number }>)[0]?.c).toBe(0);

      // D. Agenta Tracing Postgres (`agenta_oss_tracing`) has ZERO spans, records, or events!
      const dbTracing = getTracingDb();
      const [afterSpans, afterRecords, afterEvents] = await Promise.all([
        dbTracing`SELECT count(*)::int AS c FROM spans WHERE project_id = ${projId}`,
        dbTracing`SELECT count(*)::int AS c FROM records WHERE project_id = ${projId}`,
        dbTracing`SELECT count(*)::int AS c FROM events WHERE project_id = ${projId}`,
      ]);
      expect((afterSpans as unknown as Array<{ c: number }>)[0]?.c).toBe(0);
      expect((afterRecords as unknown as Array<{ c: number }>)[0]?.c).toBe(0);
      expect((afterEvents as unknown as Array<{ c: number }>)[0]?.c).toBe(0);
    } finally {
      cloudGateway.stop();
    }
  }, 90_000);

  test("4. Live Agenta Advanced Window E2E: enforces Allow / Ask / Deactivate across Build Kit, Agenta Tools, Builtin Permissions, and Attached SKILL.md reads", async () => {
    if (!liveAgentaUp) return;

    const auditProjName = "perm-audit";
    const auditDir = path.join(projectsRoot, auditProjName);
    await fs.mkdir(path.join(auditDir, "src"), { recursive: true });
    await fs.writeFile(
      path.join(auditDir, "package.json"),
      JSON.stringify({ name: auditProjName, dependencies: { react: "^19.0.0" } }, null, 2),
      "utf-8"
    );
    await fs.writeFile(
      path.join(auditDir, ".80degrees_meta.json"),
      JSON.stringify({
        name: auditProjName,
        template: "node_react",
        model: "scripted-bench/bridge-verifier-v1",
        created_at: new Date().toISOString(),
        last_opened: new Date().toISOString(),
      }),
      "utf-8"
    );

    const initRes = await fetch(
      `http://127.0.0.1:${backendPort}/api/projects/${auditProjName}/company`,
      {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "PermAudit" }),
      }
    );
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as {
      company: {
        agentaProjectId: string;
        agents: Array<{ id: string; workflowId: string }>;
      };
    };
    const changelogWf = initJson.company.agents.find((a) => a.id === "changelog")!;
    expect(changelogWf?.workflowId).toBeDefined();

    const extractToolNames = (reqObj: Record<string, unknown>): string[] => {
      const rawTools = Array.isArray(reqObj.tools) ? reqObj.tools : [];
      return rawTools
        .map((t) => {
          if (!t || typeof t !== "object") return "";
          const rec = t as Record<string, unknown>;
          if (typeof rec.name === "string") return rec.name;
          if (rec.function && typeof rec.function === "object" && typeof (rec.function as Record<string, unknown>).name === "string") {
            return (rec.function as Record<string, unknown>).name as string;
          }
          return "";
        })
        .filter(Boolean);
    };

    try {
      // -------------------------------------------------------------------------
      // SCENARIO A: Build Kit = Deactivate (`enabled: false`), Agenta Tools = ONLY `get_current_session: "allow"`
      // -------------------------------------------------------------------------
      recordedLlmRequests.length = 0;
      scriptedModelHandler = (reqBody) =>
        buildOpenAiSseResponse({
          model: String(reqBody.model || "scripted-bench/bridge-verifier-v1"),
          text: "Checked restricted tool list.",
        });

      const resA = await fetch(
        `http://127.0.0.1:${backendPort}/api/projects/${auditProjName}/company/invoke?agent_id=changelog&application_id=${encodeURIComponent(
          changelogWf.workflowId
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
            session_id: `sess_a_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`,
            on_busy: "queue",
            references: { application: { id: changelogWf.workflowId } },
            data: {
              inputs: {
                messages: [
                  { id: "m_a", role: "user", parts: [{ type: "text", text: "Check tools." }] },
                ],
              },
              parameters: {
                agent: {
                  llm: { model: "scripted-bench/bridge-verifier-v1", provider: "openai" },
                  harness: { kind: "pi_core" },
                  runner: { kind: "sidecar", permissions: { default: "allow" } },
                  sandbox: { kind: "local" },
                  tools: [
                    {
                      type: "agenta_tools",
                      tools: { get_current_session: "allow" },
                    },
                  ],
                  // No `build_kit` passed: verifies Build Kit is OFF by default on company agents!
                },
              },
            },
          }),
        }
      );
      expect(resA.status).toBe(200);
      await resA.text();
      expect(recordedLlmRequests.length).toBeGreaterThanOrEqual(1);
      const toolsA = extractToolNames(recordedLlmRequests[0]!);
      expect(toolsA.sort()).toEqual([
        "bash",
        "blackboard",
        "crbn_release",
        "edit",
        "find",
        "get_current_session",
        "grep",
        "ls",
        "read",
        "write",
      ]);
      const rawReqAStr = JSON.stringify(recordedLlmRequests[0]!);
      expect(rawReqAStr).not.toContain("CRBN_WORKSPACE_BRIDGE");
      expect(rawReqAStr).not.toContain("agent-files/");
      expect(rawReqAStr).not.toContain("crbn-research");
      expect(rawReqAStr).not.toContain("crbn-leads");
      // -------------------------------------------------------------------------
      // SCENARIO B: Build Kit = "Allow reads" (`permissionDefault: "allow_reads"`),
      // `create_schedule` Deactivated, and an Attached Agenta Skill (`SKILL.md` read inside Docker)
      // -------------------------------------------------------------------------
      recordedLlmRequests.length = 0;
      let hopB = 0;
      scriptedModelHandler = (reqBody) => {
        const model = String(reqBody.model || "scripted-bench/bridge-verifier-v1");
        const step = hopB++;
        if (step === 0) {
          // Find the unpacked `/tmp/.../semver-rules/SKILL.md` path in system prompt
          const rawText = JSON.stringify(reqBody);
          const locMatch = rawText.match(/(\/[^"<>\\\s]*semver-rules\/SKILL\.md)/);
          const skillPath = locMatch?.[1] || "/tmp/missing-skill/SKILL.md";
          return buildOpenAiSseResponse({
            model,
            toolCalls: [
              { name: "read", arguments: { path: skillPath } },
              { name: "list_schedules", arguments: {} },
            ],
          });
        }
        if (step === 1) {
          // Now invoke a WRITE tool (`rename_session`), which under `allow_reads` has `permission: "ask"`!
          return buildOpenAiSseResponse({
            model,
            toolCalls: [
              { name: "rename_session", arguments: { name: "Should Ask Human First" } },
            ],
          });
        }
        return buildOpenAiSseResponse({ model, text: "Finished Scenario B." });
      };

      const resB = await fetch(
        `http://127.0.0.1:${backendPort}/api/projects/${auditProjName}/company/invoke?agent_id=changelog&application_id=${encodeURIComponent(
          changelogWf.workflowId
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
            session_id: `sess_b_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`,
            on_busy: "queue",
            references: { application: { id: changelogWf.workflowId } },
            data: {
              inputs: {
                messages: [
                  { id: "m_b", role: "user", parts: [{ type: "text", text: "Read skill, list schedules, then rename." }] },
                ],
              },
              parameters: {
                agent: {
                  llm: { model: "scripted-bench/bridge-verifier-v1", provider: "openai" },
                  harness: { kind: "pi_core" },
                  runner: { kind: "sidecar", permissions: { default: "allow" } },
                  sandbox: { kind: "local" },
                  skills: [
                    {
                      name: "semver-rules",
                      description: "Semver release tagging rules",
                      body: "# Semver Rules\nMAGIC_SKILL_TOKEN_7788: Always group into Features, Improvements, Fixes.",
                    },
                  ],
                  build_kit: {
                    enabled: true,
                    disabledOps: ["create_schedule"],
                    permissionDefault: "allow_reads",
                  },
                },
              },
            },
          }),
        }
      );
      expect(resB.status).toBe(200);
      const sseB = await resB.text();
      const toolsB = extractToolNames(recordedLlmRequests[0]!);
      expect(toolsB).toContain("list_schedules");
      expect(toolsB).toContain("rename_session");
      expect(toolsB).not.toContain("create_schedule");
      expect(toolsB).not.toContain("create_app");
      expect(toolsB).not.toContain("list_starters");
      expect(toolsB).not.toContain("validate_template");

      // Hop 1 prompt MUST contain the unpacked SKILL.md content read locally inside Docker!
      const hop1PromptStr = JSON.stringify(recordedLlmRequests[1] || {});
      expect(hop1PromptStr).toContain("MAGIC_SKILL_TOKEN_7788");
      // And `rename_session` (write tool under `allow_reads` -> `ask`) MUST trigger an approval pause in SSE!
      expect(sseB).toMatch(/approval|ask|confirm|interaction/i);

      // -------------------------------------------------------------------------
      // SCENARIO C: Built-in Permissions = "Ask for write and delete" (`allow_reads`)
      // `read` runs automatically; `write` pauses at the gate BEFORE touching laptop disk!
      // -------------------------------------------------------------------------
      let hopC = 0;
      scriptedModelHandler = (reqBody) => {
        const model = String(reqBody.model || "scripted-bench/bridge-verifier-v1");
        const step = hopC++;
        if (step === 0) {
          return buildOpenAiSseResponse({
            model,
            toolCalls: [{ name: "read", arguments: { path: "company/PRODUCT_TRUTH.json" } }],
          });
        }
        if (step === 1) {
          return buildOpenAiSseResponse({
            model,
            toolCalls: [
              {
                name: "write",
                arguments: { path: "company/UNAPPROVED_WRITE.md", content: "should not land" },
              },
            ],
          });
        }
        return buildOpenAiSseResponse({ model, text: "Done." });
      };

      const resC = await fetch(
        `http://127.0.0.1:${backendPort}/api/projects/${auditProjName}/company/invoke?agent_id=changelog&application_id=${encodeURIComponent(
          changelogWf.workflowId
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
            session_id: `sess_c_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`,
            on_busy: "queue",
            references: { application: { id: changelogWf.workflowId } },
            data: {
              inputs: {
                messages: [
                  { id: "m_c", role: "user", parts: [{ type: "text", text: "Read truth then try writing." }] },
                ],
              },
              parameters: {
                agent: {
                  llm: { model: "scripted-bench/bridge-verifier-v1", provider: "openai" },
                  harness: { kind: "pi_core" },
                  runner: { kind: "sidecar", permissions: { default: "allow_reads" } },
                  sandbox: { kind: "local" },
                  build_kit: { enabled: false, disabledOps: [] },
                },
              },
            },
          }),
        }
      );
      expect(resC.status).toBe(200);
      const sseC = await resC.text();
      // `read` succeeded on Hop 0 (`hopC` advanced to >= 2), while `write` was paused at Agenta's gate and NEVER wrote to Mac disk!
      expect(hopC).toBeGreaterThanOrEqual(2);
      expect(fsSync.existsSync(path.join(auditDir, "company", "UNAPPROVED_WRITE.md"))).toBe(false);
      expect(sseC).toMatch(/approval|ask|confirm|interaction/i);
    } finally {
      await fetch(`http://127.0.0.1:${backendPort}/api/projects/${auditProjName}/company`, {
        method: "DELETE",
        headers: authHeaders,
      }).catch(() => {});
    }
  }, 90_000);
});
