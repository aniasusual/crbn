import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createCrbnGatewayApp, startCrbnGatewayServer } from "../src/server";

describe("crbn-gateway — Security Boundaries, LLM Spend Metering & Budget Cap Enforcement", () => {
  let tempDir = "";

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-gw-test-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("1. blocks Host-header spoofing and browser-Origin drive-by requests on /admin/tenants/* even when adminKey is unset", async () => {
    const app = createCrbnGatewayApp({
      dataDir: tempDir,
      enableRefresher: false,
      adminKey: "",
    });
    try {
      // Remote peer IP spoofing Host: localhost -> 401
      const remoteHostSpoof = await app.fetch(
        new Request("http://localhost:8090/admin/tenants/t1/sync", {
          method: "POST",
          headers: {
            Host: "localhost:8090",
            "Content-Type": "application/json",
            "X-Crbn-Admin-Client": "attacker",
          },
          body: JSON.stringify({ credentials: [] }),
        }),
        "203.0.113.45"
      );
      expect(remoteHostSpoof.status).toBe(401);

      // Local peer IP (127.0.0.1) WITH browser Origin header (CSRF/drive-by fetch) -> 403 and zero wildcard CORS
      const driveByFetch = await app.fetch(
        new Request("http://127.0.0.1:8090/admin/tenants/t1/sync", {
          method: "POST",
          headers: {
            Origin: "https://evil.example",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ credentials: [] }),
        }),
        "127.0.0.1"
      );
      expect(driveByFetch.status).toBe(403);
      expect(driveByFetch.headers.get("access-control-allow-origin")).toBeNull();

      // Legitimate local backend sync (127.0.0.1, no Origin, JSON body) -> 200
      const okLocalSync = await app.fetch(
        new Request("http://127.0.0.1:8090/admin/tenants/t1/sync", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Crbn-Admin-Client": "crbn-backend",
          },
          body: JSON.stringify({ credentials: [] }),
        }),
        "127.0.0.1"
      );
      expect(okLocalSync.status).toBe(200);
    } finally {
      app.close();
    }
  });

  test("2. meters streaming & non-streaming LLM usage per agent via CRBN_AGENT_IDENTITY, flushes over /ws/workspace, and enforces 429 budget caps", async () => {
    const upstreamMock = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const body = (await req.json()) as {
          stream?: boolean;
          stream_options?: { include_usage?: boolean };
          messages?: Array<{ content?: string }>;
        };
        const sysText = String(body.messages?.[0]?.content || "");
        const isProductTurn = sysText.includes('"role":"product"');
        const usage = isProductTurn
          ? { prompt_tokens: 2000, completion_tokens: 500, total_tokens: 2500 }
          : { prompt_tokens: 1200, completion_tokens: 300, total_tokens: 1500 };
        const replyText = isProductTurn ? "PRD drafted." : "Launch ready.";
        if (body.stream) {
          expect(body.stream_options?.include_usage).toBe(true);
          const encoder = new TextEncoder();
          const sse = new ReadableStream<Uint8Array>({
            start(ctrl) {
              ctrl.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    id: "chatcmpl-stream-1",
                    object: "chat.completion.chunk",
                    model: "gpt-4o",
                    choices: [{ index: 0, delta: { role: "assistant", content: replyText }, finish_reason: null }],
                  })}\n\n`
                )
              );
              ctrl.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    id: "chatcmpl-stream-1",
                    object: "chat.completion.chunk",
                    model: "gpt-4o",
                    choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                    usage,
                  })}\n\n`
                )
              );
              ctrl.enqueue(encoder.encode("data: [DONE]\n\n"));
              ctrl.close();
            },
          });
          return new Response(sse, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        return Response.json({
          id: "chatcmpl-batch-1",
          object: "chat.completion",
          model: "gpt-4o",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: replyText },
              finish_reason: "stop",
            },
          ],
          usage,
        });
      },
    });

    const gw = await startCrbnGatewayServer({
      port: 0,
      hostname: "127.0.0.1",
      dataDir: tempDir,
      adminKey: "gw-secret",
      enableRefresher: false,
    });

    try {
      const syncRes = await fetch(`${gw.url}/admin/tenants/proj-uuid-1/sync`, {
        method: "POST",
        headers: {
          Authorization: "Bearer gw-secret",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          credentials: [],
          customProviders: {
            paidcloud: {
              baseUrl: `http://127.0.0.1:${upstreamMock.port}/v1`,
              apiKey: "sk-test-123",
              api: "openai-completions",
              models: [
                {
                  id: "gpt-4o",
                  name: "GPT-4o",
                  contextWindow: 128000,
                  maxTokens: 16384,
                  cost: { input: 2.5, output: 10, cacheRead: 1.25, cacheWrite: 2.5 },
                },
              ],
            },
          },
        }),
      });
      expect(syncRes.status).toBe(200);
      const { bearerToken } = (await syncRes.json()) as { bearerToken: string };

      // 1) Fire non-streaming turn BEFORE workspace WebSocket connects (proves buffering + CRBN_AGENT_IDENTITY parsing)
      const batchRes = await fetch(`${gw.url}/p/chairpulse/v1/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "paidcloud/gpt-4o",
          stream: false,
          messages: [
            {
              role: "system",
              content:
                'You are Product PM.\n<!-- CRBN_AGENT_IDENTITY: {"project":"chairpulse","role":"product"} -->',
            },
            { role: "user", content: "Draft PRD" },
          ],
        }),
      });
      expect(batchRes.status).toBe(200);
      await batchRes.json();

      // 2) Connect workspace WebSocket -> receives buffered product llm_usage immediately
      const receivedUsage: Array<Record<string, unknown>> = [];
      const wsUrl = `${gw.url.replace("http://", "ws://")}/ws/workspace?project=chairpulse&token=${encodeURIComponent(bearerToken)}`;
      const ws = new WebSocket(wsUrl);
      ws.addEventListener("message", (ev) => {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        if (msg.type === "llm_usage") {
          receivedUsage.push(msg);
        }
      });
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener("open", () => resolve(), { once: true });
        ws.addEventListener("error", (e) => reject(e), { once: true });
      });

      // 3) Fire streaming SSE turn as Growth agent (with NO x-crbn-agent header, only AGENTS.md identity comment)
      const streamRes = await fetch(`${gw.url}/p/chairpulse/v1/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "paidcloud/gpt-4o",
          stream: true,
          messages: [
            {
              role: "system",
              content:
                'You are Growth Lead.\n<!-- CRBN_AGENT_IDENTITY: {"project":"chairpulse","role":"growth"} -->',
            },
            { role: "user", content: "Write launch thread" },
          ],
        }),
      });
      expect(streamRes.status).toBe(200);
      const streamText = await streamRes.text();
      expect(streamText).toContain("Launch ready.");

      for (let i = 0; i < 40 && receivedUsage.length < 2; i++) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(receivedUsage.length).toBe(2);
      expect(receivedUsage[0]?.agentId).toBe("product");
      expect(receivedUsage[0]?.totalTokens).toBe(2500);
      expect(Number(receivedUsage[0]?.costUsd)).toBeGreaterThan(0);
      expect(receivedUsage[1]?.agentId).toBe("growth");
      expect(receivedUsage[1]?.totalTokens).toBe(1500);
      expect(Number(receivedUsage[1]?.costUsd)).toBeGreaterThan(0);

      // 4) Backend pushes budget_policy_sync { blocked: true } -> next paid inference returns 429
      ws.send(
        JSON.stringify({
          type: "budget_policy_sync",
          project: "chairpulse",
          blocked: true,
          reason: "Daily company spend $12.50 exceeds daily_spend_cap_usd ($10.00); upgraded to Red-Gate.",
        })
      );
      await new Promise((r) => setTimeout(r, 30));

      const cappedRes = await fetch(`${gw.url}/p/chairpulse/v1/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "paidcloud/gpt-4o",
          messages: [{ role: "user", content: "One more turn" }],
        }),
      });
      expect(cappedRes.status).toBe(429);
      const cappedJson = (await cappedRes.json()) as { error?: { code?: string; message?: string } };
      expect(cappedJson.error?.code).toBe("daily_spend_cap_exceeded");
      expect(cappedJson.error?.message).toContain("daily_spend_cap_usd");

      ws.close();
    } finally {
      gw.stop();
      upstreamMock.stop(true);
    }
  });
});
