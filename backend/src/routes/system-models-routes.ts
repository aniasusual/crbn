import {
  getProjectAgentaVaultSlugs,
  invalidateAgentaVaultCache,
  resolveAgentaCatalogAuth,
} from "../company/agenta-company-routes";
import {
  buildCompleteAgentaModelCatalog,
  fetchLiveAgentaHarnesses,
} from "../company/agenta-model-catalog";
import {
  ensureProjectCrbnGatewaySynced,
  syncAllProvisionedCompanies,
} from "../company/crbn-gateway-sync";
import { detectGit, installGit } from "../git-provisioner";
import { detectHardware } from "../models-service";
import type { BackendRouteContext } from "./types";

export async function handleSystemAndModelsRoutes(params: {
  req: Request;
  url: URL;
  ctx: BackendRouteContext;
}): Promise<Response | null> {
  const { req, url, ctx } = params;
  const {
    corsHeaders: CORS_HEADERS,
    modelsService,
    projectManager,
    updateService,
    activeBridges,
    notifyBridgesOfProviderChange,
    extractAgentaSessionHint,
  } = ctx;

  if (url.pathname === "/api/system/models-and-hardware" && req.method === "GET") {
    const hw = detectHardware();
    const catalog = await modelsService.getModelCatalog(hw);
    return Response.json(
      {
        hardware: hw,
        providers: catalog.providers,
        models: catalog.models,
        active_model: catalog.active_model,
        active_reasoning_effort: catalog.active_reasoning_effort ?? null,
        total_models: catalog.total_models,
        ollama_running: catalog.ollama_running,
      },
      { headers: CORS_HEADERS }
    );
  }

  if (url.pathname === "/api/system/selected-model" && req.method === "GET") {
    const [selectedModel, effectiveModel] = await Promise.all([
      modelsService.getSelectedModel(),
      modelsService.resolveEffectiveModel(),
    ]);
    const [selectedEffort, effectiveEffort, isLocalOnly] = await Promise.all([
      modelsService.getSelectedReasoningEffort(),
      modelsService.resolveEffectiveReasoningEffort(effectiveModel),
      modelsService.isLocalOnlyModel(effectiveModel),
    ]);
    return Response.json(
      {
        selected_model: selectedModel,
        effective_model: effectiveModel,
        selected_reasoning_effort: selectedEffort,
        effective_reasoning_effort: effectiveEffort,
        is_local_only: isLocalOnly,
      },
      { headers: CORS_HEADERS }
    );
  }

  if (url.pathname === "/api/system/selected-model" && req.method === "POST") {
    try {
      const body = (await req.json().catch(() => ({}))) as {
        model?: string | null;
        reasoning_effort?: string | null;
        projectName?: string;
      };
      const saved =
        body.model !== undefined
          ? await modelsService.setSelectedModel(body.model)
          : await modelsService.getSelectedModel();
      if (body.reasoning_effort !== undefined) {
        await modelsService.setSelectedReasoningEffort(body.reasoning_effort);
      }
      const effective = await modelsService.resolveEffectiveModel(saved);
      const effectiveEffort = await modelsService.resolveEffectiveReasoningEffort(
        effective,
        body.reasoning_effort ?? undefined
      );
      const isLocalOnly = await modelsService.isLocalOnlyModel(effective);
      if (body.projectName && typeof body.projectName === "string" && body.projectName.trim()) {
        const projName = body.projectName.trim();
        await projectManager
          .updateMeta(projName, {
            ...(effective || saved ? { model: effective || saved || undefined } : {}),
            ...(effectiveEffort ? { reasoning_effort: effectiveEffort } : {}),
          })
          .catch(() => {});
        const activeBridge = activeBridges.get(projName);
        if (activeBridge && effectiveEffort) {
          await activeBridge.setReasoningEffort(effectiveEffort).catch(() => {});
        }
        const proj = await projectManager.getProject(projName).catch(() => null);
        if (proj) {
          void ensureProjectCrbnGatewaySynced({
            projectPath: proj.path,
            projectName: proj.name,
            modelsService,
            preferredModel: effective || saved,
            preferredReasoningEffort: effectiveEffort,
            force: true,
          });
        }
      }
      void syncAllProvisionedCompanies({ projectManager, modelsService });
      return Response.json(
        {
          success: true,
          selected_model: saved,
          effective_model: effective,
          effective_reasoning_effort: effectiveEffort,
          is_local_only: isLocalOnly,
        },
        { headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/company/agenta-model-catalog" && req.method === "GET") {
    const hw = detectHardware();
    const catalog = await modelsService.getModelCatalog(hw);
    const projName = url.searchParams.get("project")?.trim() || "";
    const proj = projName ? await projectManager.getProject(projName).catch(() => null) : null;
    const [catalogAuth, vaultSlugs] = await Promise.all([
      resolveAgentaCatalogAuth(proj?.path, proj?.name, extractAgentaSessionHint(req)),
      proj ? getProjectAgentaVaultSlugs(proj.path, modelsService) : Promise.resolve(undefined),
    ]);
    const liveHarnesses = await fetchLiveAgentaHarnesses(
      catalogAuth.apiUrl,
      catalogAuth.authHeader
    );
    const agentaCatalog = buildCompleteAgentaModelCatalog(catalog, vaultSlugs, liveHarnesses);
    return Response.json(agentaCatalog, { headers: CORS_HEADERS });
  }

  if (url.pathname === "/api/system/git-status" && req.method === "GET") {
    const gitStatus = await detectGit();
    return Response.json(gitStatus, { headers: CORS_HEADERS });
  }

  if (url.pathname === "/api/system/install-git" && req.method === "POST") {
    try {
      const existing = await detectGit();
      if (existing.installed) {
        return Response.json(
          { ...existing, success: true, installed: true },
          { headers: CORS_HEADERS }
        );
      }
      void installGit();
      return Response.json(
        {
          success: true,
          triggered: true,
          started: true,
          platform: process.platform,
          message: "Git provisioning initiated.",
        },
        { headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { success: false, detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/system/update/check" && req.method === "GET") {
    try {
      const forceDev =
        url.searchParams.get("dev") === "1" || url.searchParams.get("mock") === "1";
      const checkResult = await updateService.checkForUpdates(forceDev);
      return Response.json(checkResult, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/system/update/status" && req.method === "GET") {
    return Response.json(updateService.getStatus(), { headers: CORS_HEADERS });
  }

  if (url.pathname === "/api/system/update/apply" && req.method === "POST") {
    try {
      const forceDev =
        url.searchParams.get("dev") === "1" || url.searchParams.get("mock") === "1";
      const applyResult = await updateService.startUpdate(forceDev);
      return Response.json(applyResult, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { success: false, error: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/system/update/reset" && req.method === "POST") {
    updateService.resetStatus();
    return Response.json(
      { success: true, status: updateService.getStatus() },
      { headers: CORS_HEADERS }
    );
  }

  if (url.pathname === "/api/auth/api-key" && req.method === "POST") {
    try {
      const body = (await req.json()) as { provider?: string; api_key?: string };
      if (!body.provider || !body.api_key) {
        return Response.json(
          { detail: "Provider and api_key are required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      await modelsService.saveApiKey(body.provider, body.api_key);
      invalidateAgentaVaultCache();
      void syncAllProvisionedCompanies({ projectManager, modelsService });
      return Response.json({ status: "ok", provider: body.provider }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.startsWith("/api/auth/api-key/") && req.method === "DELETE") {
    const provider = decodeURIComponent(url.pathname.replace("/api/auth/api-key/", ""));
    try {
      await modelsService.removeApiKey(provider);
      invalidateAgentaVaultCache();
      void syncAllProvisionedCompanies({
        projectManager,
        modelsService,
        replaceProviders: [provider],
      });
      return Response.json({ status: "deleted", provider }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.startsWith("/api/auth/gateway/") && req.method === "GET") {
    const provider = decodeURIComponent(url.pathname.replace("/api/auth/gateway/", ""));
    try {
      const info = await modelsService.getGatewayProvider(provider);
      return Response.json(info, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/auth/gateway" && req.method === "POST") {
    try {
      const body = (await req.json()) as {
        provider?: string;
        base_url?: string;
        baseUrl?: string;
        api_key?: string;
        apiKey?: string;
      };
      const baseUrl = body.base_url || body.baseUrl;
      if (!baseUrl) {
        return Response.json(
          { detail: "Base URL is required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const result = await modelsService.saveGatewayProvider({
        provider: body.provider || "omniroute",
        baseUrl,
        apiKey: body.api_key || body.apiKey,
      });
      await notifyBridgesOfProviderChange(result.provider);
      void syncAllProvisionedCompanies({ projectManager, modelsService });
      return Response.json(result, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.startsWith("/api/auth/gateway/") && req.method === "DELETE") {
    const provider = decodeURIComponent(url.pathname.replace("/api/auth/gateway/", ""));
    try {
      await modelsService.removeGatewayProvider(provider);
      await notifyBridgesOfProviderChange(provider);
      void syncAllProvisionedCompanies({
        projectManager,
        modelsService,
        replaceProviders: [provider],
      });
      return Response.json({ success: true, provider }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/models/local/refresh" && req.method === "POST") {
    try {
      await modelsService.refreshLocalEngines(true);
      const hw = detectHardware();
      const catalog = await modelsService.getModelCatalog(hw);
      return Response.json(
        {
          ok: true,
          hardware: hw,
          providers: catalog.providers,
          models: catalog.models,
          active_model: catalog.active_model,
          total_models: catalog.total_models,
          ollama_running: catalog.ollama_running,
        },
        { headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/models/custom-providers" && req.method === "GET") {
    try {
      const result = await modelsService.listCustomProviders();
      return Response.json(result, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/models/custom-providers/probe" && req.method === "POST") {
    try {
      const body = (await req.json()) as {
        baseUrl?: string;
        base_url?: string;
        format?: "openai" | "anthropic" | "openai-responses";
        api?: "openai-completions" | "openai-responses" | "anthropic-messages";
        apiKey?: string;
        api_key?: string;
        discoveryType?:
          | "openai-models-list"
          | "ollama"
          | "llama.cpp"
          | "lm-studio"
          | "proxy"
          | "litellm"
          | "none";
        injectV1?: boolean;
        headers?: Record<string, string>;
        modelId?: string;
        testInference?: boolean;
        models?: Array<{
          id: string;
          name?: string;
          contextWindow?: number;
          maxTokens?: number;
          reasoning?: boolean;
          supportsVision?: boolean;
        }>;
      };
      const baseUrl = body.baseUrl || body.base_url;
      if (!baseUrl) {
        return Response.json(
          { detail: "Base URL is required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const probe = await modelsService.probeCustomProvider({
        baseUrl,
        format: body.format,
        api: body.api,
        apiKey: body.apiKey ?? body.api_key,
        discoveryType: body.discoveryType,
        injectV1: body.injectV1,
        headers: body.headers,
        modelId: body.modelId,
        models: body.models,
        testInference: body.testInference,
      });
      return Response.json(probe, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/models/custom-providers" && req.method === "POST") {
    try {
      const body = (await req.json()) as {
        provider?: string;
        name?: string;
        baseUrl?: string;
        base_url?: string;
        format?: "openai" | "anthropic" | "openai-responses";
        api?: "openai-completions" | "openai-responses" | "anthropic-messages";
        auth?: "none" | "apiKey";
        apiKey?: string;
        api_key?: string;
        discoveryType?:
          | "openai-models-list"
          | "ollama"
          | "llama.cpp"
          | "lm-studio"
          | "proxy"
          | "litellm"
          | "none";
        injectV1?: boolean;
        disableStrictTools?: boolean;
        headers?: Record<string, string>;
        compat?: Record<string, unknown>;
        modelId?: string;
        models?: Array<{
          id: string;
          name?: string;
          contextWindow?: number;
          maxTokens?: number;
          reasoning?: boolean;
          supportsVision?: boolean;
        }>;
        allowOverride?: boolean;
        isEdit?: boolean;
      };
      const baseUrl = body.baseUrl || body.base_url;
      if (!baseUrl) {
        return Response.json(
          { detail: "Base URL is required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const result = await modelsService.saveCustomProvider({
        provider: body.provider,
        name: body.name,
        baseUrl,
        format: body.format,
        api: body.api,
        auth: body.auth,
        apiKey: body.apiKey ?? body.api_key,
        discoveryType: body.discoveryType,
        injectV1: body.injectV1,
        disableStrictTools: body.disableStrictTools,
        headers: body.headers,
        compat: body.compat,
        modelId: body.modelId,
        models: body.models,
        allowOverride: body.allowOverride,
        isEdit: body.isEdit,
      });
      await notifyBridgesOfProviderChange(result.provider);
      void syncAllProvisionedCompanies({ projectManager, modelsService });
      return Response.json(result, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.startsWith("/api/models/custom-providers/") && req.method === "DELETE") {
    const provider = decodeURIComponent(
      url.pathname.replace("/api/models/custom-providers/", "")
    );
    try {
      await modelsService.removeCustomProvider(provider);
      await notifyBridgesOfProviderChange(provider);
      void syncAllProvisionedCompanies({
        projectManager,
        modelsService,
        replaceProviders: [provider],
      });
      return Response.json({ success: true, provider }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/auth/credentials" && req.method === "GET") {
    try {
      const credentials = await modelsService.getCredentialsSummary();
      return Response.json(credentials, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/auth/active-method" && req.method === "POST") {
    try {
      const body = (await req.json()) as { provider?: string; method?: "oauth" | "api_key" };
      if (!body.provider || !body.method) {
        return Response.json(
          { detail: "Provider and method (oauth or api_key) are required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      await modelsService.setActiveAuthMethod(body.provider, body.method);
      return Response.json(
        { status: "updated", provider: body.provider, method: body.method },
        { headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/auth/oauth/providers" && req.method === "GET") {
    try {
      const providers = await modelsService.oauthManager.getOAuthProvidersDetailed();
      return Response.json(providers, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/auth/oauth/start" && req.method === "POST") {
    try {
      const body = (await req.json()) as { provider?: string; projectId?: string };
      if (!body.provider) {
        return Response.json(
          { detail: "Provider is required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const session = await modelsService.oauthManager.startLogin(body.provider, undefined, {
        projectId: body.projectId,
      });
      return Response.json(session, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/auth/oauth/prompt" && req.method === "POST") {
    try {
      const body = (await req.json()) as { provider?: string; response?: string };
      if (!body.provider || body.response === undefined) {
        return Response.json(
          { detail: "Provider and response are required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const ok = modelsService.oauthManager.submitPromptResponse(body.provider, body.response);
      return Response.json(
        { status: ok ? "submitted" : "no_pending_prompt", provider: body.provider },
        { headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.startsWith("/api/auth/oauth/status/") && req.method === "GET") {
    const provider = decodeURIComponent(url.pathname.replace("/api/auth/oauth/status/", ""));
    const session = modelsService.oauthManager.getSession(provider);
    return Response.json({ session }, { headers: CORS_HEADERS });
  }

  if (url.pathname === "/api/auth/oauth/cancel" && req.method === "POST") {
    try {
      const body = (await req.json()) as { provider?: string };
      if (!body.provider) {
        return Response.json(
          { detail: "Provider is required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const cancelled = modelsService.oauthManager.cancelSession(body.provider);
      return Response.json(
        { status: cancelled ? "cancelled" : "not_found", provider: body.provider },
        { headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.startsWith("/api/auth/oauth/") && req.method === "DELETE") {
    const provider = decodeURIComponent(url.pathname.replace("/api/auth/oauth/", ""));
    try {
      await modelsService.oauthManager.logout(provider);
      await modelsService.removeApiKey(provider);
      void syncAllProvisionedCompanies({
        projectManager,
        modelsService,
        replaceProviders: [provider],
      });
      return Response.json({ status: "logged_out", provider }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  return null;
}
