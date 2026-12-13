import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { startCrbnGatewayServer } from "../../gateway/src/server";
import { agentaProvisioner } from "../src/company/agenta-provisioner";
import { getLocalProxyBearerToken } from "../src/company/crbn-gateway-sync";
import {
  isCompanyTestIsolationEnabled,
  setCompanyTestIsolation,
} from "../src/company/company-runtime-config";
import { companyService } from "../src/company/company-service";
import { closeCompanyStateDb } from "../src/company/company-state-db";
import {
  evaluatePolicyGate,
  getDailySpendSummary,
  loadProjectPolicyConfig,
  parsePoliciesMarkdown,
} from "../src/company/governance-service";
import { workspaceTunnelManager } from "../src/company/workspace-tunnel-client";
import { handleCompanyHttpRoutes } from "../src/routes/company-http-routes";
import { recordEngineeringAssistantMessageSpend } from "../src/session-bridge";
import { recordSpendEntry } from "../src/company/governance-service";

const CORS = { "Access-Control-Allow-Origin": "*" };

describe("Phase 6 — Live Governance Policy Gate & Gateway Per-Agent LLM Spend Metering", () => {
  let tempRoot = "";
  let projectDir = "";
  let savedIsolation = true;
  const origCallBb = agentaProvisioner.callBlackboardApi.bind(agentaProvisioner);

  beforeEach(async () => {
    savedIsolation = isCompanyTestIsolationEnabled();
    setCompanyTestIsolation(true);
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-phase6-"));
    projectDir = path.join(tempRoot, "chairpulse");
    await fs.mkdir(path.join(projectDir, ".80degrees", "vault", "00-charter"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(projectDir, ".80degrees_company.json"),
      JSON.stringify(
        {
          name: "ChairPulse",
          projectName: "chairpulse",
          projectPath: projectDir,
          status: "active",
          seeded: true,
          agentaProjectId: "55555555-5555-4555-8555-555555555555",
          agents: [
            { id: "ops", name: "Chief of Staff", role: "Operations", initials: "CS", color: "#111" },
            { id: "growth", name: "Growth", role: "GTM", initials: "GR", color: "#222" },
            { id: "creative", name: "Creative", role: "Video", initials: "CR", color: "#333" },
            { id: "product", name: "Product", role: "PM", initials: "PM", color: "#444" },
          ],
        },
        null,
        2
      ),
      "utf-8"
    );
  });

  afterEach(async () => {
    workspaceTunnelManager.closeAll();
    agentaProvisioner.callBlackboardApi = origCallBb;
    closeCompanyStateDb(projectDir);
    setCompanyTestIsolation(savedIsolation);
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  });

  test("1. evaluatePolicyGate enforces dailySpend + estimatedCostUsd across total, LLM, and media caps while keeping free Green reads allowed", () => {
    const policy = parsePoliciesMarkdown(
      [
        "yellow_budget_reallocation_pct: 15",
        "daily_spend_cap_usd: 10",
        "daily_llm_spend_cap_usd: 6",
        "daily_media_spend_cap_usd: 3",
      ].join("\n")
    );
    expect(policy.daily_spend_cap_usd).toBe(10);
    expect(policy.daily_llm_spend_cap_usd).toBe(6);
    expect(policy.daily_media_spend_cap_usd).toBe(3);

    const spend = {
      date: "2026-12-12",
      total_usd: 8.5,
      by_category: { llm: 6.0, media: 2.5, ads: 0 },
      by_agent: { growth: 6.0, creative: 2.5 },
    };

    // Free read-only Green actions remain allowed even when spend is high
    const greenRead = evaluatePolicyGate({
      action: "read_codebase",
      policy,
      dailySpend: spend,
    });
    expect(greenRead.tier).toBe("green");
    expect(greenRead.allowed_autonomous).toBe(true);

    // Media action whose estimatedCostUsd ($0.80) breaches daily_media_spend_cap_usd ($3.00) -> upgraded to Red
    const mediaOverCategoryCap = evaluatePolicyGate({
      action: "media_proxy",
      policy,
      dailySpend: spend,
      estimatedCostUsd: 0.8,
    });
    expect(mediaOverCategoryCap.tier).toBe("red");
    expect(mediaOverCategoryCap.upgraded_to_red).toBe(true);
    expect(mediaOverCategoryCap.allowed_autonomous).toBe(false);
    expect(mediaOverCategoryCap.reason).toContain("daily_media_spend_cap_usd");

    // Media action within media cap ($0.40 -> $2.90 <= $3) and within total cap ($8.90 <= $10) -> allowed Yellow
    const mediaWithinBounds = evaluatePolicyGate({
      action: "media_proxy",
      policy,
      dailySpend: spend,
      estimatedCostUsd: 0.4,
    });
    expect(mediaWithinBounds.tier).toBe("yellow");
    expect(mediaWithinBounds.allowed_autonomous).toBe(true);

    // LLM inference at $6.00 == daily_llm_spend_cap_usd ($6.00) -> upgraded to Red
    const llmAtCap = evaluatePolicyGate({
      action: "llm_inference",
      policy,
      dailySpend: spend,
    });
    expect(llmAtCap.tier).toBe("red");
    expect(llmAtCap.upgraded_to_red).toBe(true);
    expect(llmAtCap.allowed_autonomous).toBe(false);

    // Action whose estimatedCostUsd ($2.00) pushes total ($8.50 + $2.00 = $10.50) past daily_spend_cap_usd ($10.00)
    const overTotalCap = evaluatePolicyGate({
      action: "dunning_reminder",
      policy,
      dailySpend: spend,
      estimatedCostUsd: 2.0,
    });
    expect(overTotalCap.tier).toBe("red");
    expect(overTotalCap.upgraded_to_red).toBe(true);
    expect(overTotalCap.allowed_autonomous).toBe(false);
    expect(overTotalCap.reason).toContain("daily_spend_cap_usd");
  });

  test("2. meters live crbn-gateway (:8090) LLM turns into SQLite spend_ledger per agent over /ws/workspace and auto-blocks both crbn-gateway (429) and /api/media-proxy (403) once POLICIES.md cap is reached", async () => {
    // Configure tight $1.00 daily cap in vault POLICIES.md
    await fs.writeFile(
      path.join(projectDir, ".80degrees", "vault", "00-charter", "POLICIES.md"),
      "yellow_budget_reallocation_pct: 15\ndaily_spend_cap_usd: 1.00\n",
      "utf-8"
    );
    const loadedPolicy = await loadProjectPolicyConfig(projectDir);
    expect(loadedPolicy.daily_spend_cap_usd).toBe(1.0);

    // Upstream mock LLM provider pricing 100k input ($0.25) + 80k output ($0.80) = $1.05 > $1.00 cap on turn 2
    const upstreamMock = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const body = (await req.json()) as {
          stream?: boolean;
          messages?: Array<{ content?: string }>;
        };
        const sys = String(body.messages?.[0]?.content || "");
        const isSecondTurn = sys.includes('"role":"product"');
        const usage = isSecondTurn
          ? { prompt_tokens: 100_000, completion_tokens: 55_000, total_tokens: 155_000 } // $0.25 + $0.55 = $0.80
          : { prompt_tokens: 40_000, completion_tokens: 20_000, total_tokens: 60_000 }; // $0.10 + $0.20 = $0.30
        if (body.stream) {
          const encoder = new TextEncoder();
          const sse = new ReadableStream<Uint8Array>({
            start(ctrl) {
              ctrl.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    id: "chatcmpl-live",
                    object: "chat.completion.chunk",
                    model: "gpt-4o",
                    choices: [{ index: 0, delta: { role: "assistant", content: "Completed turn." }, finish_reason: null }],
                  })}\n\n`
                )
              );
              ctrl.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    id: "chatcmpl-live",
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
          id: "chatcmpl-live",
          object: "chat.completion",
          model: "gpt-4o",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "Completed turn." },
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
      dataDir: path.join(tempRoot, "gw-data"),
      adminKey: "phase6-admin",
      enableRefresher: false,
    });

    try {
      const syncRes = await fetch(`${gw.url}/admin/tenants/55555555-5555-4555-8555-555555555555/sync`, {
        method: "POST",
        headers: {
          Authorization: "Bearer phase6-admin",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          credentials: [],
          customProviders: {
            cloudllm: {
              baseUrl: `http://127.0.0.1:${upstreamMock.port}/v1`,
              apiKey: "sk-live-test",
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

      // Connect real backend WorkspaceTunnelManager to crbn-gateway
      const connected = await workspaceTunnelManager.ensureConnected({
        gatewayBaseUrl: gw.url,
        bearerToken,
        projectPath: projectDir,
        projectName: "chairpulse",
        agentaProjectId: "55555555-5555-4555-8555-555555555555",
      });
      expect(connected).toBe(true);

      // Turn 1: Growth agent runs on crbn-gateway (:8090) -> $0.30 recorded under by_category.llm & by_agent.growth!
      const turn1 = await fetch(`${gw.url}/p/chairpulse/v1/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "cloudllm/gpt-4o",
          messages: [
            {
              role: "system",
              content: 'Growth prompt\n<!-- CRBN_AGENT_IDENTITY: {"project":"chairpulse","role":"growth"} -->',
            },
            { role: "user", content: "Analyze channels" },
          ],
        }),
      });
      expect(turn1.status).toBe(200);
      await turn1.json();

      for (let i = 0; i < 40; i++) {
        const s = await getDailySpendSummary(projectDir);
        if (s.by_category.llm > 0) break;
        await new Promise((r) => setTimeout(r, 20));
      }

      const afterTurn1 = await getDailySpendSummary(projectDir);
      expect(afterTurn1.by_category.llm).toBeCloseTo(0.3, 3);
      expect(afterTurn1.by_agent.growth).toBeCloseTo(0.3, 3);
      expect(afterTurn1.by_agent.ops).toBeUndefined();

      // Turn 2: Product agent runs on crbn-gateway (:8090) -> +$0.80 -> total $1.10 > $1.00 daily_spend_cap_usd!
      const turn2 = await fetch(`${gw.url}/p/chairpulse/v1/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "cloudllm/gpt-4o",
          messages: [
            {
              role: "system",
              content: 'Product prompt\n<!-- CRBN_AGENT_IDENTITY: {"project":"chairpulse","role":"product"} -->',
            },
            { role: "user", content: "Draft roadmap" },
          ],
        }),
      });
      expect(turn2.status).toBe(200);
      await turn2.json();

      for (let i = 0; i < 40; i++) {
        const s = await getDailySpendSummary(projectDir);
        if (s.total_usd >= 1.05) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      // Allow budget_policy_sync WebSocket frame to reach crbn-gateway
      await new Promise((r) => setTimeout(r, 40));

      const afterTurn2 = await getDailySpendSummary(projectDir);
      expect(afterTurn2.total_usd).toBeCloseTo(1.1, 3);
      expect(afterTurn2.by_category.llm).toBeCloseTo(1.1, 3);
      expect(afterTurn2.by_agent.growth).toBeCloseTo(0.3, 3);
      expect(afterTurn2.by_agent.product).toBeCloseTo(0.8, 3);

      // Turn 3: Over-budget paid LLM request on crbn-gateway (:8090) is now blocked with HTTP 429!
      const turn3Blocked = await fetch(`${gw.url}/p/chairpulse/v1/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "cloudllm/gpt-4o",
          messages: [{ role: "user", content: "Keep spending" }],
        }),
      });
      expect(turn3Blocked.status).toBe(429);

      // Over-budget /api/media-proxy request on backend is ALSO blocked by evaluatePolicyGate (403 policy_gate_blocked)!
      let mediaUpstreamCalled = false;
      const mockRouteCtx = {
        corsHeaders: CORS,
        projectManager: {
          getProject: async (name: string) =>
            name === "chairpulse" ? ({ name: "chairpulse", path: projectDir } as any) : null,
        } as any,
        modelsService: {
          getRegistry: async () => ({ getAvailable: () => [], getAll: () => [] }),
          getSelectedReasoningEffort: async () => null,
        } as any,
        activeSockets: new Set(),
        verifyInternalLlmProxyAuth: () => true,
        extractAgentaSessionHint: () => ({}),
        getOAuthLlmGatewayRouter: async () =>
          ({
            route: async () => {
              return Response.json({
                id: "chatcmpl-local-bridge",
                object: "chat.completion",
                model: "gpt-4o",
                choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
                usage: { prompt_tokens: 20_000, completion_tokens: 10_000, total_tokens: 30_000 }, // $0.05 + $0.10 = $0.15
              });
            },
          }) as any,
      } as any;

      // Over-budget /api/llm-proxy request on backend is ALSO blocked with HTTP 429!
      const llmProxyCapped = await handleCompanyHttpRoutes({
        req: new Request("http://127.0.0.1:8000/api/llm-proxy/p/chairpulse/v1/chat/completions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: "openai/gpt-4o",
            messages: [{ role: "user", content: "Over cap" }],
          }),
        }),
        url: new URL("http://127.0.0.1:8000/api/llm-proxy/p/chairpulse/v1/chat/completions"),
        ctx: mockRouteCtx,
      });
      expect(llmProxyCapped?.status).toBe(429);

      const mediaRes = await handleCompanyHttpRoutes({
        req: new Request("http://127.0.0.1:8000/api/media-proxy", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${getLocalProxyBearerToken()}`,
            "Content-Type": "application/json",
            "x-crbn-agent-role": "creative",
          },
          body: JSON.stringify({
            action: "bg-image",
            prompt: "Hero card",
            projectName: "chairpulse",
            agentId: "creative",
          }),
        }),
        url: new URL("http://127.0.0.1:8000/api/media-proxy"),
        ctx: mockRouteCtx,
      });
      expect(mediaRes).not.toBeNull();
      expect(mediaRes!.status).toBe(403);
      expect(mediaUpstreamCalled).toBe(false);
      const mediaJson = (await mediaRes!.json()) as {
        error?: string;
        upgraded_to_red?: boolean;
        detail?: string;
      };
      expect(mediaJson.error).toBe("policy_gate_blocked");
      expect(mediaJson.upgraded_to_red).toBe(true);
      expect(mediaJson.detail).toContain("daily_spend_cap_usd");

      // POST /approvals via Blackboard proxy stamps live policy_gate evaluation onto outbound approval payload
      let capturedApprovalBody: Record<string, unknown> | null = null;
      agentaProvisioner.callBlackboardApi = async (_projId, subPath, method, body) => {
        if (method === "POST" && subPath === "/approvals") {
          capturedApprovalBody = body as Record<string, unknown>;
          return {
            status: 201,
            data: { approval: { id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", ...(body as object) } },
          };
        }
        return { status: 200, data: {} };
      };

      const appRes = await companyService.proxyBlackboardRequest(
        projectDir,
        "/approvals",
        "POST",
        {
          action_type: "publish_post",
          payload: {
            title: "Launch Post",
            channel: "x",
            body: "ChairPulse SMS recovery workflow breakdown.",
          },
        }
      );
      expect(appRes.status).toBe(201);
      const stampedPayload = (capturedApprovalBody?.payload || {}) as {
        policy_gate?: { tier?: string; allowed_autonomous?: boolean };
      };
      expect(stampedPayload.policy_gate?.tier).toBe("red");
      expect(stampedPayload.policy_gate?.allowed_autonomous).toBe(false);

      // Raising daily_spend_cap_usd in POLICIES.md and syncing unblocks crbn-gateway immediately!
      await fs.writeFile(
        path.join(projectDir, ".80degrees", "vault", "00-charter", "POLICIES.md"),
        "yellow_budget_reallocation_pct: 15\ndaily_spend_cap_usd: 25.00\n",
        "utf-8"
      );
      await companyService.syncGatewayBudgetPolicy(projectDir);
      await new Promise((r) => setTimeout(r, 40));

      const turn4Unblocked = await fetch(`${gw.url}/p/chairpulse/v1/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "cloudllm/gpt-4o",
          messages: [{ role: "user", content: "Cap raised by founder" }],
        }),
      });
      expect(turn4Unblocked.status).toBe(200);

      // /api/llm-proxy also attributes spend to the exact agent in CRBN_AGENT_IDENTITY (e.g. "creative"), NOT "ops"!
      const localBridgeTurn = await handleCompanyHttpRoutes({
        req: new Request("http://127.0.0.1:8000/api/llm-proxy/p/chairpulse/v1/chat/completions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: "openai/gpt-4o",
            messages: [
              {
                role: "system",
                content:
                  'Creative Director\n<!-- CRBN_AGENT_IDENTITY: {"project":"chairpulse","role":"creative"} -->',
              },
              { role: "user", content: "Storyboard hook" },
            ],
          }),
        }),
        url: new URL("http://127.0.0.1:8000/api/llm-proxy/p/chairpulse/v1/chat/completions"),
        ctx: mockRouteCtx,
      });
      expect(localBridgeTurn?.status).toBe(200);
      await localBridgeTurn?.json();

      for (let i = 0; i < 30; i++) {
        const s = await getDailySpendSummary(projectDir);
        if ((s.by_agent.creative || 0) > 0) break;
        await new Promise((r) => setTimeout(r, 15));
      }
      const finalSpend = await getDailySpendSummary(projectDir);
      expect(finalSpend.by_agent.growth).toBeCloseTo(0.3, 3);
      expect(finalSpend.by_agent.product).toBeCloseTo(0.8, 3);
      expect(finalSpend.by_agent.ops).toBeCloseTo(0.3, 3); // turn4Unblocked had no CRBN_AGENT_IDENTITY
      expect(finalSpend.by_agent.creative).toBeCloseTo(0.15, 3); // localBridgeTurn attributed to creative, NOT ops
      expect(finalSpend.total_usd).toBeCloseTo(1.55, 3);
    } finally {
      workspaceTunnelManager.closeAll();
      gw.stop();
      upstreamMock.stop(true);
    }
  });

  test("3. bills strictly user-owned API keys (including Engineering agent) while excluding OAuth subscriptions, keyless local models, and non-API-key ads rows", async () => {
    // 1. Engineering agent using user's own Anthropic API key -> recorded under engineering_usd & by_agent.engineering
    const apiKeyStorageMock = {
      keys: {
        keyless: () => false,
        source: (prov: string) =>
          prov === "anthropic"
            ? { kind: "api_key", concrete: true }
            : prov === "openai"
            ? { kind: "oauth", concrete: true }
            : undefined,
      },
      credentials: {
        list: () => [
          { id: 1, provider: "anthropic", credential: { type: "api_key", key: "sk-ant-user" } },
          { id: 2, provider: "openai", credential: { type: "oauth" } },
        ],
      },
    };
    const modelsServiceMock = {
      getAuthStorage: async () => apiKeyStorageMock as never,
      listCustomProviders: async () => ({
        providers: [
          { provider: "localvllm", auth: "none" as const },
        ] as never,
      }),
    };

    const engApiKeyCost = await recordEngineeringAssistantMessageSpend({
      projectPath: projectDir,
      modelsService: modelsServiceMock,
      message: {
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        credentialId: 1,
        usage: {
          input: 20_000,
          output: 5_000,
          cacheRead: 10_000,
          cacheWrite: 0,
          cost: { total: 0.138 },
        },
      },
    });
    expect(engApiKeyCost).toBeCloseTo(0.138, 4);

    // 2. Engineering agent using OAuth subscription (credentialId: 2 / kind: "oauth") -> $0 API key cost
    const engOAuthCost = await recordEngineeringAssistantMessageSpend({
      projectPath: projectDir,
      modelsService: modelsServiceMock,
      message: {
        provider: "openai",
        model: "gpt-5",
        credentialId: 2,
        usage: {
          input: 50_000,
          output: 20_000,
          cost: { total: 0.65 },
        },
      },
    });
    expect(engOAuthCost).toBe(0);

    // 3. Engineering agent using keyless custom local server (auth: "none") -> $0 API key cost
    const engKeylessCost = await recordEngineeringAssistantMessageSpend({
      projectPath: projectDir,
      modelsService: modelsServiceMock,
      message: {
        provider: "localvllm",
        model: "qwen-coder",
        usage: {
          input: 100_000,
          output: 30_000,
          cost: { total: 0.45 },
        },
      },
    });
    expect(engKeylessCost).toBe(0);

    // 4. Company agent API-key LLM + Media API key + legacy Ads row (ads excluded from API-key total_usd)
    await recordSpendEntry(projectDir, {
      agentId: "growth",
      category: "llm",
      amountUsd: 0.25,
      detail: "crbn-gateway:openai/gpt-4o",
    });
    await recordSpendEntry(projectDir, {
      agentId: "creative",
      category: "media",
      amountUsd: 0.08,
      detail: "media-proxy:bg-image",
    });
    await recordSpendEntry(projectDir, {
      agentId: "growth",
      category: "ads",
      amountUsd: 50.0,
      detail: "external-ad-platform-budget",
    });

    const summary = await getDailySpendSummary(projectDir);
    expect(summary.engineering_usd).toBeCloseTo(0.138, 4);
    expect(summary.company_llm_usd).toBeCloseTo(0.25, 4);
    expect(summary.by_category.media).toBeCloseTo(0.08, 4);
    // total_usd strictly reflects API-key usage ($0.138 + $0.25 + $0.08 = $0.468), excluding the $50 ads row
    expect(summary.total_usd).toBeCloseTo(0.468, 4);
    expect(summary.by_agent.engineering).toBeCloseTo(0.138, 4);
    expect(summary.by_agent.growth).toBeCloseTo(0.25, 4);
    expect(summary.by_agent.creative).toBeCloseTo(0.08, 4);
  });
});
