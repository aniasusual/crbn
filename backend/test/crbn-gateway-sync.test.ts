import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { AuthStorage, REMOTE_REFRESH_SENTINEL } from "../../pi-harness/packages/ai/src/auth-storage";
import { ModelRegistry } from "../../pi-harness/packages/coding-agent/src/index";
import { createCrbnGatewayApp } from "../../gateway/src/server";
import {
  prepareStudioParityGatewayRequest,
  resolveDynamicRegistryModel,
  sanitizeResolvedGatewayModel,
} from "../../gateway/src/tenant-manager";
import { ModelsService } from "../src/models-service";
import {
  buildAgentaGatewayAllowlistModels,
  canonicalizeCrbnGatewayModelId,
  ensureProjectCrbnGatewaySynced,
  invalidateCrbnGatewaySyncCache,
} from "../src/company/crbn-gateway-sync";
import { normalizeLlmForRealAgenta } from "../src/company/agenta-company-routes";
import { buildAgentRequest } from "../../frontend/src/lib/agenta-chat-transport.js";

describe("Unified CRBN Gateway, omp Submodule Contract & Dynamic Company Sync", () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-gw-test-"));
    invalidateCrbnGatewaySyncCache();
  });

  afterEach(async () => {
    invalidateCrbnGatewaySyncCache();
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  test("isolates multi-tenant credentials, protects fresher overnight OAuth tokens, and resolves dynamic models", async () => {
    const gatewayDir = path.join(tempRoot, "gateway-data");
    const app = createCrbnGatewayApp({
      dataDir: gatewayDir,
      adminKey: "test-admin-secret",
      enableRefresher: false,
      fetch: (async () => new Response(JSON.stringify({ data: [] }), { status: 200 })) as unknown as typeof fetch,
    });

    try {
      // Unauthorized admin call must be rejected
      const unauthRes = await app.fetch(
        new Request("http://crbn-gateway.local/admin/tenants/proj-a/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ credentials: [] }),
        })
      );
      expect(unauthRes.status).toBe(401);

      // Sync Tenant A: OpenAI key + custom models.yml provider + OAuth login refreshed overnight
      const futureExpiry = Date.now() + 7_200_000;
      const syncARes = await app.fetch(
        new Request("http://crbn-gateway.local/admin/tenants/proj-a/sync", {
          method: "POST",
          headers: {
            Authorization: "Bearer test-admin-secret",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            credentials: [
              {
                provider: "openai",
                credential: { type: "api_key", key: "sk-openai-tenant-a", source: "login" },
              },
              {
                provider: "anthropic",
                credential: {
                  type: "oauth",
                  access: "acc-fresh-overnight",
                  refresh: "ref-fresh-overnight",
                  expires: futureExpiry,
                  email: "founder@alpha.dev",
                },
              },
            ],
            customProviders: {
              "custom-hosted-vllm": {
                baseUrl: "https://vllm.alpha.dev/v1",
                api: "openai-completions",
                auth: "apiKey",
                apiKey: "sk-vllm-a",
                models: [{ id: "qwen-custom-72b", name: "Qwen Custom 72B" }],
              },
            },
          }),
        })
      );
      expect(syncARes.status).toBe(200);
      const syncA = (await syncARes.json()) as {
        tenantId: string;
        bearerToken: string;
        availableModels: string[];
      };
      expect(syncA.bearerToken.startsWith("crbngw_")).toBe(true);
      expect(syncA.availableModels).toContain("custom-hosted-vllm/qwen-custom-72b");
      expect(syncA.availableModels.some((m) => m.startsWith("openai/"))).toBe(true);
      expect(syncA.availableModels.some((m) => m.startsWith("anthropic/"))).toBe(true);

      // Sync Tenant B: only xAI key — must never see Tenant A's custom or OpenAI models
      const syncBRes = await app.fetch(
        new Request("http://crbn-gateway.local/admin/tenants/proj-b/sync", {
          method: "POST",
          headers: {
            Authorization: "Bearer test-admin-secret",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            credentials: [
              {
                provider: "xai",
                credential: { type: "api_key", key: "xai-tenant-b-only", source: "login" },
              },
            ],
          }),
        })
      );
      const syncB = (await syncBRes.json()) as {
        bearerToken: string;
        availableModels: string[];
      };
      expect(syncB.bearerToken).not.toBe(syncA.bearerToken);
      expect(syncB.availableModels).not.toContain("custom-hosted-vllm/qwen-custom-72b");
      expect(syncB.availableModels.some((m) => m.startsWith("openai/"))).toBe(false);
      expect(syncB.availableModels.some((m) => m.startsWith("xai/"))).toBe(true);

      // Verify /v1/models requires valid tenant bearer token and enforces isolation
      const badBearerModels = await app.fetch(
        new Request("http://crbn-gateway.local/v1/models", {
          headers: { Authorization: "Bearer wrong-token" },
        })
      );
      expect(badBearerModels.status).toBe(401);

      const tenantAModelsRes = await app.fetch(
        new Request("http://crbn-gateway.local/v1/models", {
          headers: { Authorization: `Bearer ${syncA.bearerToken}` },
        })
      );
      expect(tenantAModelsRes.status).toBe(200);
      const tenantAModels = (await tenantAModelsRes.json()) as { data: Array<{ id: string }> };
      expect(tenantAModels.data.some((m) => m.id.includes("qwen-custom-72b"))).toBe(true);

      // Verify laptop syncing older OAuth token or __remote__ sentinel does NOT clobber fresher overnight token
      const staleLaptopSyncRes = await app.fetch(
        new Request("http://crbn-gateway.local/admin/tenants/proj-a/sync", {
          method: "POST",
          headers: {
            Authorization: "Bearer test-admin-secret",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            credentials: [
              {
                provider: "anthropic",
                credential: {
                  type: "oauth",
                  access: "acc-older-laptop",
                  refresh: REMOTE_REFRESH_SENTINEL,
                  expires: futureExpiry - 3_600_000,
                  email: "founder@alpha.dev",
                },
              },
            ],
          }),
        })
      );
      const staleSyncData = (await staleLaptopSyncRes.json()) as {
        refreshedOAuth: Array<{ provider: string; credential: { access: string; refresh: string } }>;
      };
      expect(staleSyncData.refreshedOAuth.length).toBe(1);
      expect(staleSyncData.refreshedOAuth[0]?.credential.access).toBe("acc-fresh-overnight");
      expect(staleSyncData.refreshedOAuth[0]?.credential.refresh).toBe("ref-fresh-overnight");

      // Verify dynamic model resolver handles stripped `openai/` IDs and legacy `gemini/` alias without hardcoding
      const runtimeA = await app.manager.getOrCreateTenant("proj-a");
      const sampleOpenAi = runtimeA.registry.getAvailable("chat").find((m) => m.provider === "openai");
      expect(sampleOpenAi).toBeDefined();
      if (sampleOpenAi) {
        const fromBare = resolveDynamicRegistryModel(runtimeA.registry, sampleOpenAi.id);
        expect(fromBare?.provider).toBe("openai");
        expect(fromBare?.id).toBe(sampleOpenAi.id);
      }
      const unauthExplicit = resolveDynamicRegistryModel(runtimeA.registry, "xai/grok-4.5");
      expect(unauthExplicit).toBeUndefined();
    } finally {
      app.close();
    }
  });

  test("strips unsupported MINIMAL thinking level on dynamically discovered Gemini 3.7+/4+ models and injects Studio default effort", async () => {
    const gatewayDir = path.join(tempRoot, "gw-thinking");
    const app = createCrbnGatewayApp({
      dataDir: gatewayDir,
      enableRefresher: false,
      fetch: (async () => new Response(JSON.stringify({ data: [] }), { status: 200 })) as unknown as typeof fetch,
    });
    try {
      await app.manager.syncTenant("t1", {
        credentials: [{ provider: "google", credential: { type: "api_key", key: "AIza-test", source: "login" } }],
      });
      const rt = await app.manager.getOrCreateTenant("t1");
      const baseGoogleModel = rt.registry.getAvailable("chat").find((m) => m.provider === "google");
      expect(baseGoogleModel).toBeDefined();

      // Simulate a newly discovered Gemini 4 model (like gemini-4-neon) before static KDL census drops `minimal`
      const discoveredFutureGemini4 = {
        ...baseGoogleModel!,
        id: "gemini-4-neon",
        reasoning: true,
        thinking: {
          mode: "google-level" as const,
          efforts: ["minimal", "low", "medium", "high"] as never[],
          requiresEffort: true,
          suppressWhenOff: true,
        },
      };
      const sanitized = sanitizeResolvedGatewayModel(discoveredFutureGemini4);
      expect(sanitized.thinking?.efforts).not.toContain("minimal");
      expect(sanitized.thinking?.efforts).toEqual(["low", "medium", "high"] as never[]);
      expect(sanitized.thinking?.defaultLevel).toBe("medium" as never);
      expect(sanitized.thinking?.suppressWhenOff).toBe(false);

      // Verify user-configured reasoning effort ("low", "high", clamped "xhigh", and "off") drives gateway calls
      const makeChatReq = (model: string) =>
        new Request("http://crbn-gateway.local/v1/chat/completions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content: "hi" }],
          }),
        });

      const lowPrepared = await prepareStudioParityGatewayRequest(
        makeChatReq("google/gemini-4-argon"),
        rt.registry,
        "low"
      );
      expect(((await lowPrepared.json()) as { reasoning_effort?: string }).reasoning_effort).toBe("low");

      const highPrepared = await prepareStudioParityGatewayRequest(
        makeChatReq("google/gemini-4-argon"),
        rt.registry,
        "high"
      );
      expect(((await highPrepared.json()) as { reasoning_effort?: string }).reasoning_effort).toBe("high");

      // Clamps unsupported "xhigh" down to "high" on a 3-tier ["low","medium","high"] model
      const clampedPrepared = await prepareStudioParityGatewayRequest(
        makeChatReq("google/gemini-4-argon"),
        rt.registry,
        "xhigh"
      );
      expect(((await clampedPrepared.json()) as { reasoning_effort?: string }).reasoning_effort).toBe("high");

      // Mandatory-thinking Gemini 4 never allows "off"/"none" -> uses model's own default effort
      const mandatoryOffPrepared = await prepareStudioParityGatewayRequest(
        makeChatReq("google/gemini-4-argon"),
        rt.registry,
        "off"
      );
      expect(
        ((await mandatoryOffPrepared.json()) as { reasoning_effort?: string }).reasoning_effort
      ).toBe("medium");

      // Optional-thinking model (e.g. Anthropic) honors user's "off" -> wire "none"
      await app.manager.syncTenant("t1", {
        credentials: [
          { provider: "google", credential: { type: "api_key", key: "AIza-test", source: "login" } },
          { provider: "anthropic", credential: { type: "api_key", key: "sk-ant-test", source: "login" } },
        ],
        defaultReasoningEffort: "off",
      });
      expect(rt.defaultReasoningEffort).toBe("off");
      const optionalModel = rt.registry
        .getAvailable("chat")
        .find((m) => m.provider === "anthropic" && m.reasoning && !m.thinking?.requiresEffort);
      if (optionalModel) {
        const offPrepared = await prepareStudioParityGatewayRequest(
          makeChatReq(`${optionalModel.provider}/${optionalModel.id}`),
          rt.registry,
          "off"
        );
        expect(((await offPrepared.json()) as { reasoning_effort?: string }).reasoning_effort).toBe("none");
      }
    } finally {
      app.close();
    }
  });

  test("dynamically syncs CRBN selected model to crbn-gateway, Agenta Vault custom_provider, and all Company workflow revisions", async () => {
    const localAuthDir = path.join(tempRoot, "local-crbn-auth");
    const settingsDir = path.join(tempRoot, "local-settings");
    const projectDir = path.join(tempRoot, "my-saas-project");
    const gatewayDir = path.join(tempRoot, "cloud-gateway");
    await fs.mkdir(localAuthDir, { recursive: true });
    await fs.mkdir(projectDir, { recursive: true });

    const modelsYmlPath = path.join(localAuthDir, "models.yml");
    await fs.writeFile(
      modelsYmlPath,
      [
        "providers:",
        "  custom-InferenceHub:",
        "    baseUrl: https://inference.example.com/v1",
        "    api: openai-completions",
        "    auth: apiKey",
        "    apiKey: sk-hub-123",
        "    models:",
        "      - id: nebula-coder-v9",
        "        name: Nebula Coder v9",
      ].join("\n"),
      "utf-8"
    );

    const localStorage = await AuthStorage.create(path.join(localAuthDir, "agent.db"));
    await localStorage.credentials.set("google", {
      type: "api_key",
      key: "AIza-test-google-key",
      source: "login",
    });
    await localStorage.credentials.set("openai", {
      type: "api_key",
      key: "sk-test-openai-key",
      source: "login",
    });
    await localStorage.credentials.set("custom-InferenceHub", {
      type: "api_key",
      key: "sk-hub-123",
      source: "login",
    });
    await localStorage.credentials.reload();

    const localRegistry = new ModelRegistry(localStorage, modelsYmlPath, {
      cacheDbPath: path.join(localAuthDir, "cache.db"),
      fetch: (async () => new Response(JSON.stringify({ data: [] }), { status: 200 })) as unknown as typeof fetch,
    });
    await localRegistry.refresh("offline");

    const isolatedModelsService = new ModelsService({
      settingsDir,
      authStorage: localStorage,
      registry: localRegistry,
    });

    const gatewayApp = createCrbnGatewayApp({
      dataDir: gatewayDir,
      adminKey: "test-gw-admin-secret",
      enableRefresher: false,
      fetch: (async () => new Response(JSON.stringify({ data: [] }), { status: 200 })) as unknown as typeof fetch,
    });

    const agentaProjectId = "11111111-2222-4333-8444-555555555555";
    const wfOps = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeee0001";
    const wfSales = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeee0002";
    const varOps = "bbbbbbbb-cccc-4ddd-8eee-ffffffff0001";
    const varSales = "bbbbbbbb-cccc-4ddd-8eee-ffffffff0002";

    await fs.writeFile(
      path.join(projectDir, ".80degrees_company.json"),
      JSON.stringify(
        {
          id: "comp_1",
          name: "My SaaS",
          projectName: "my-saas-project",
          projectPath: projectDir,
          agentaProjectId,
          agentaApiKey: "agenta-proj-key-123",
          status: "active",
          agents: [
            { id: "ops", name: "Chief of Staff", workflowId: wfOps, slug: "ops" },
            { id: "sales", name: "Sales Leads", workflowId: wfSales, slug: "sales" },
          ],
        },
        null,
        2
      ),
      "utf-8"
    );

    interface MockVaultSecret {
      id: string;
      slug: string;
      kind: string;
      header: Record<string, unknown>;
      data: {
        provider: { url: string; key: string };
        models: Array<{ slug: string }>;
      };
    }
    interface MockAgentParams {
      instructions?: { agents_md?: string };
      llm?: { model?: string; provider?: string; connection?: Record<string, unknown> };
      harness?: { kind?: string };
    }

    const vaultSecrets: MockVaultSecret[] = [];
    const committedRevisions: Array<Record<string, unknown>> = [];
    const latestAgentParamsByWf = new Map<string, MockAgentParams>([
      [wfOps, { instructions: { agents_md: "# COS" }, llm: {}, harness: { kind: "pi_core" } }],
      [wfSales, { instructions: { agents_md: "# Sales" }, llm: {}, harness: { kind: "pi_core" } }],
    ]);
    const prevAdminUrl = process.env.CRBN_GATEWAY_ADMIN_URL;
    const prevInternalUrl = process.env.CRBN_GATEWAY_INTERNAL_URL;
    const prevAdminKey = process.env.CRBN_GATEWAY_ADMIN_KEY;
    process.env.CRBN_GATEWAY_ADMIN_URL = "http://crbn-gateway.test";
    process.env.CRBN_GATEWAY_INTERNAL_URL = "http://crbn-gateway:8090";
    process.env.CRBN_GATEWAY_ADMIN_KEY = "test-gw-admin-secret";
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.startsWith("http://crbn-gateway.test")) {
        return gatewayApp.fetch(new Request(urlStr, init));
      }
      const u = new URL(urlStr);
      if (u.pathname.endsWith("/vault/v1/secrets/") && (!init?.method || init.method === "GET")) {
        return Response.json(vaultSecrets);
      }
      if (u.pathname.endsWith("/vault/v1/secrets/") && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        const isBridge = body.secret.kind === "custom_secret";
        const created = {
          id: isBridge ? "sec-uuid-bridge-002" : "sec-uuid-001",
          slug: isBridge ? "crbn-workspace-bridge-xyz789" : "crbn-model-gateway-abc123",
          kind: body.secret.kind,
          header: body.header,
          data: body.secret.data,
        };
        vaultSecrets.push(created);
        return Response.json(created, { status: 200 });
      }
      const putSecMatch = u.pathname.match(/\/vault\/v1\/secrets\/([^/?]+)/);
      if (putSecMatch && init?.method === "PUT") {
        const secId = decodeURIComponent(putSecMatch[1]!);
        const idx = vaultSecrets.findIndex((s) => s.id === secId);
        if (idx >= 0) {
          const body = JSON.parse(String(init.body));
          vaultSecrets[idx] = {
            ...vaultSecrets[idx]!,
            header: body.header,
            data: body.secret.data,
          };
          return Response.json(vaultSecrets[idx], { status: 200 });
        }
      }
      if (u.pathname.endsWith("/workflows/revisions/query") && init?.method === "POST") {
        return Response.json({
          workflow_revisions: [
            {
              workflow_id: wfOps,
              workflow_variant_id: varOps,
              data: { uri: "agenta:builtin:agent:v0", parameters: { agent: latestAgentParamsByWf.get(wfOps) } },
            },
            {
              workflow_id: wfSales,
              workflow_variant_id: varSales,
              data: { uri: "agenta:builtin:agent:v0", parameters: { agent: latestAgentParamsByWf.get(wfSales) } },
            },
          ],
        });
      }
      if (u.pathname.endsWith("/workflows/revisions/commit") && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        const rev = body.workflow_revision;
        committedRevisions.push(rev);
        latestAgentParamsByWf.set(rev.workflow_id, rev.data.parameters.agent);
        return Response.json({ workflow_revision: { id: crypto.randomUUID(), ...rev } });
      }
      return Response.json({}, { status: 404 });
    }) as unknown as typeof fetch;

    try {
      // 1. User selects custom hosted model once in CRBN
      await isolatedModelsService.setSelectedModel("custom-InferenceHub/nebula-coder-v9");

      const firstSync = await ensureProjectCrbnGatewaySynced({
        projectPath: projectDir,
        projectName: "my-saas-project",
        modelsService: isolatedModelsService,
        fetchImpl: mockFetch,
      });

      expect(firstSync.synced).toBe(true);
      expect(firstSync.gatewayMode).toBe("standalone-container");
      expect(firstSync.effectiveModel).toBe("custom-InferenceHub/nebula-coder-v9");
      expect(firstSync.gatewaySlug).toBe("crbn-model-gateway-abc123");
      expect(firstSync.workspaceBridgeSlug).toBe("crbn-workspace-bridge-xyz789");
      expect(firstSync.updatedWorkflows).toBe(2);
      expect(vaultSecrets.length).toBe(2);

      const modelGatewaySecret = vaultSecrets.find((s) => s.kind === "custom_provider")!;
      const savedData = modelGatewaySecret.data;
      expect(savedData.provider.url).toBe("http://crbn-gateway:8090/p/my-saas-project/v1");
      expect(savedData.provider.key.startsWith("crbngw_")).toBe(true);
      expect(savedData.models.some((m) => m.slug === "custom-InferenceHub/nebula-coder-v9")).toBe(true);

      // Verify both Chief of Staff and Sales Leads workflow revisions received the exact dynamic model
      expect(latestAgentParamsByWf.get(wfOps)?.llm?.model).toBe(
        "custom-InferenceHub/nebula-coder-v9"
      );
      expect(latestAgentParamsByWf.get(wfSales)?.llm?.model).toBe(
        "custom-InferenceHub/nebula-coder-v9"
      );
      // 2. User switches model in CRBN to an OpenAI model -> updates same Vault secret in place (PUT) + commits new revisions
      const openAiModel = localRegistry.getAvailable("chat").find((m) => m.provider === "openai");
      expect(openAiModel).toBeDefined();
      const chosenOpenAiId = `${openAiModel!.provider}/${openAiModel!.id}`;
      await isolatedModelsService.setSelectedModel(chosenOpenAiId);

      const secondSync = await ensureProjectCrbnGatewaySynced({
        projectPath: projectDir,
        projectName: "my-saas-project",
        modelsService: isolatedModelsService,
        force: true,
        fetchImpl: mockFetch,
      });

      expect(secondSync.effectiveModel).toBe(chosenOpenAiId);
      expect(secondSync.gatewaySlug).toBe("crbn-model-gateway-abc123"); // slug preserved across PUT!
      expect(vaultSecrets.length).toBe(2);
      const updatedSlugs = vaultSecrets
        .find((s) => s.kind === "custom_provider")!
        .data.models.map((m) => m.slug);
      expect(updatedSlugs).toContain(chosenOpenAiId);
      expect(updatedSlugs).toContain(openAiModel!.id); // stripped bare ID also allowed for Agenta runner!


      // Verify Step-1 defaultModel stayed locked on both uncustomized agents when Engineering switched
      expect(secondSync.defaultCompanyModel).toBe("custom-InferenceHub/nebula-coder-v9");
      expect(latestAgentParamsByWf.get(wfOps)?.llm?.model).toBe(
        "custom-InferenceHub/nebula-coder-v9"
      );
      expect(latestAgentParamsByWf.get(wfSales)?.llm?.model).toBe(
        "custom-InferenceHub/nebula-coder-v9"
      );

      // Now user explicitly selects `chosenOpenAiId` ONLY for `sales` -> `sales` switches, `ops` stays!
      const companyRawNow = JSON.parse(
        await fs.readFile(path.join(projectDir, ".80degrees_company.json"), "utf-8")
      ) as Record<string, unknown>;
      companyRawNow.agentSpecs = {
        sales: { modelId: chosenOpenAiId },
      };
      await fs.writeFile(
        path.join(projectDir, ".80degrees_company.json"),
        JSON.stringify(companyRawNow, null, 2),
        "utf-8"
      );

      const thirdSync = await ensureProjectCrbnGatewaySynced({
        projectPath: projectDir,
        projectName: "my-saas-project",
        modelsService: isolatedModelsService,
        force: true,
        fetchImpl: mockFetch,
      });
      expect(thirdSync.explicitModelByAgentId.sales).toBe(chosenOpenAiId);
      expect(thirdSync.explicitModelByAgentId.ops).toBeUndefined();
      expect(latestAgentParamsByWf.get(wfSales)?.llm?.model).toBe(chosenOpenAiId);
      expect(latestAgentParamsByWf.get(wfOps)?.llm?.model).toBe(
        "custom-InferenceHub/nebula-coder-v9"
      );
      // 3. Verify frontend & backend transport keep `google/*` and custom IDs verbatim on custom namespace
      const anyGoogleModel = localRegistry.getAvailable("chat").find((m) => m.provider === "google");
      const googleCanonical = `${anyGoogleModel!.provider}/${anyGoogleModel!.id}`;
      const builtReq = buildAgentRequest({
        projectName: "my-saas-project",
        agent: { id: "ops", workflowId: wfOps },
        spec: {
          modelId: googleCanonical,
          provider: "openai",
          mode: "agenta",
          slug: "crbn-model-gateway-abc123",
          namespace: "custom",
          llm: {
            model: googleCanonical,
            provider: "openai",
            connection: {
              mode: "agenta",
              slug: "crbn-model-gateway-abc123",
              namespace: "custom",
            },
          },
        },
        sessionId: "sess_1",
        messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "Status" }] }],
      });
      expect(builtReq.requestBody.data.parameters.agent.llm.model).toBe(googleCanonical);

      const normalizedCustom = normalizeLlmForRealAgenta(
        builtReq.requestBody.data.parameters.agent.llm,
        new Map()
      );
      expect(normalizedCustom.model).toBe(googleCanonical);
      expect(normalizedCustom.provider).toBe("openai");


      // Regression: sending `google/gemini-4-carbon` BEFORE `/spec` finishes loading (`namespace` omitted)
      // MUST preserve `google/gemini-4-carbon` instead of rewriting to `gemini/gemini-4-carbon`!
      const earlyGoogleReq = buildAgentRequest({
        projectName: "buildmeavibecompany",
        agent: { id: "ops", workflowId: wfOps },
        spec: { modelId: "google/gemini-4-carbon" },
        sessionId: "sess_early",
        messages: [{ id: "m2", role: "user", parts: [{ type: "text", text: "Hi" }] }],
      });
      expect(earlyGoogleReq.requestBody.data.parameters.agent.llm.model).toBe(
        "google/gemini-4-carbon"
      );
      expect(canonicalizeCrbnGatewayModelId("gemini/gemini-4-carbon")).toBe(
        "google/gemini-4-carbon"
      );
      // Also verify allowlist builder never hardcodes and always includes bare OpenAI IDs
      const allowlist = buildAgentaGatewayAllowlistModels("openai/o3-mini", [
        "openai/o3-mini",
        googleCanonical,
      ]);
      expect(allowlist.map((x) => x.slug)).toEqual(["openai/o3-mini", "o3-mini", googleCanonical]);

      // 4. 80 Providers + 6,000 Models Scale Verification:
      //    Picking model #5,999 or multi-slash OpenRouter/Fireworks/Bedrock IDs works with zero
      //    truncation while keeping Agenta Vault's `custom_provider.models` compact (<20 entries).
      const providerIds = Array.from({ length: 80 }, (_, idx) =>
        idx === 0
          ? "openrouter"
          : idx === 1
          ? "fireworks"
          : idx === 2
          ? "together"
          : idx === 3
          ? "amazon-bedrock"
          : `provider-${idx}`
      );
      const sixThousandCatalog: string[] = [];
      for (let i = 0; i < 6000; i++) {
        const p = providerIds[i % providerIds.length]!;
        const m =
          p === "openrouter" && i === 4320
            ? "deepseek/deepseek-r1:nitro"
            : p === "fireworks" && i === 5921
            ? "accounts/fireworks/models/deepseek-v3"
            : `model-v${i}`;
        sixThousandCatalog.push(`${p}/${m}`);
      }
      const model4320 = sixThousandCatalog[4320]!; // "openrouter/deepseek/deepseek-r1:nitro"
      const model5999 = sixThousandCatalog[5999]!; // last model (#6,000) in a 6,000-model catalog!

      const companyScaleRaw = JSON.parse(
        await fs.readFile(path.join(projectDir, ".80degrees_company.json"), "utf-8")
      ) as Record<string, unknown>;
      companyScaleRaw.agentSpecs = {
        ops: { modelId: model4320 },
        sales: { modelId: model5999 },
      };
      await fs.writeFile(
        path.join(projectDir, ".80degrees_company.json"),
        JSON.stringify(companyScaleRaw, null, 2),
        "utf-8"
      );

      const scaleSync = await ensureProjectCrbnGatewaySynced({
        projectPath: projectDir,
        projectName: "my-saas-project",
        modelsService: isolatedModelsService,
        extraModels: ["fireworks/accounts/fireworks/models/deepseek-v3"],
        force: true,
        fetchImpl: mockFetch,
      });
      expect(scaleSync.synced).toBe(true);
      const scaleSavedSlugs = vaultSecrets
        .find((s) => s.kind === "custom_provider")!
        .data.models.map((m) => m.slug);
      expect(scaleSavedSlugs).toContain(model4320);
      expect(scaleSavedSlugs).toContain(model5999);
      expect(scaleSavedSlugs).toContain("fireworks/accounts/fireworks/models/deepseek-v3");
      // Compact active-only allowlist avoids O(N^2) slowdown inside Agenta Python gateway!
      expect(scaleSavedSlugs.length).toBeLessThan(20);
      expect(latestAgentParamsByWf.get(wfOps)?.llm?.model).toBe(model4320);
      expect(latestAgentParamsByWf.get(wfSales)?.llm?.model).toBe(model5999);
    } finally {
      if (prevAdminUrl === undefined) delete process.env.CRBN_GATEWAY_ADMIN_URL;
      else process.env.CRBN_GATEWAY_ADMIN_URL = prevAdminUrl;
      if (prevInternalUrl === undefined) delete process.env.CRBN_GATEWAY_INTERNAL_URL;
      else process.env.CRBN_GATEWAY_INTERNAL_URL = prevInternalUrl;
      if (prevAdminKey === undefined) delete process.env.CRBN_GATEWAY_ADMIN_KEY;
      else process.env.CRBN_GATEWAY_ADMIN_KEY = prevAdminKey;
      gatewayApp.close();
      localStorage.close();
    }
  });
});
