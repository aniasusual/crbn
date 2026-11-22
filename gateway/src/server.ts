import { readBearerToken, timingSafeEqual } from "../../pi-harness/packages/ai/src/auth-gateway/index";
import {
  prepareStudioParityGatewayRequest,
  TenantGatewayManager,
  type TenantGatewayManagerOptions,
  type TenantSyncInput,
} from "./tenant-manager";

export interface CrbnGatewayServerOptions extends TenantGatewayManagerOptions {
  port?: number;
  hostname?: string;
  adminKey?: string;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, *",
};

const ENCODER = new TextEncoder();

function verifyAdminKey(req: Request, adminKey?: string): boolean {
  if (!adminKey) return true;
  const presented = readBearerToken(req);
  if (!presented) return false;
  return timingSafeEqual(ENCODER.encode(presented), ENCODER.encode(adminKey));
}

export function createCrbnGatewayApp(options: CrbnGatewayServerOptions = {}) {
  const manager = new TenantGatewayManager(options);
  const adminKey = options.adminKey ?? process.env.CRBN_GATEWAY_ADMIN_KEY?.trim() ?? "";

  const fetchHandler = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);

    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (url.pathname === "/healthz" || url.pathname === "/v1/healthz") {
      return Response.json(
        {
          status: "ok",
          service: "crbn-gateway",
          tenants: manager.listTenantSummaries().length,
        },
        { headers: CORS_HEADERS }
      );
    }

    // Admin: Sync credentials & custom providers for a tenant/project
    const syncMatch = url.pathname.match(/^\/admin\/tenants\/([^/]+)\/sync\/?$/);
    if (syncMatch && req.method === "POST") {
      if (!verifyAdminKey(req, adminKey)) {
        return Response.json(
          { error: { message: "Unauthorized admin key", type: "authentication_error" } },
          { status: 401, headers: CORS_HEADERS }
        );
      }
      try {
        const tenantId = decodeURIComponent(syncMatch[1]);
        const body = (await req.json()) as TenantSyncInput;
        const result = await manager.syncTenant(tenantId, body);
        return Response.json(result, { headers: CORS_HEADERS });
      } catch (err) {
        return Response.json(
          {
            error: {
              message: err instanceof Error ? err.message : String(err),
              type: "invalid_request_error",
            },
          },
          { status: 400, headers: CORS_HEADERS }
        );
      }
    }

    // Admin: Inspect tenant status
    const statusMatch = url.pathname.match(/^\/admin\/tenants\/([^/]+)\/status\/?$/);
    if (statusMatch && req.method === "GET") {
      if (!verifyAdminKey(req, adminKey)) {
        return Response.json(
          { error: { message: "Unauthorized admin key", type: "authentication_error" } },
          { status: 401, headers: CORS_HEADERS }
        );
      }
      const tenantId = decodeURIComponent(statusMatch[1]);
      const runtime = await manager.getOrCreateTenant(tenantId);
      const avail = runtime.registry.getAvailable("chat");
      return Response.json(
        {
          tenantId: runtime.tenantId,
          availableModelCount: avail.length,
          authenticatedProviders: Array.from(new Set(avail.map((m) => m.provider))),
        },
        { headers: CORS_HEADERS }
      );
    }

    // Inference plane: /v1/* (OpenAI chat/completions, responses, Anthropic messages, models)
    if (url.pathname.startsWith("/v1")) {
      const bearer = readBearerToken(req);
      const tenant = manager.findTenantByBearer(bearer);
      if (!tenant) {
        return Response.json(
          {
            error: {
              message: "Invalid or missing tenant bearer token",
              type: "authentication_error",
            },
          },
          { status: 401, headers: CORS_HEADERS }
        );
      }
      const preparedReq = await prepareStudioParityGatewayRequest(
        req,
        tenant.registry,
        tenant.defaultReasoningEffort
      );
      return await tenant.router.route(preparedReq, `tenant:${tenant.tenantId}`);
    }

    return Response.json(
      { error: { message: `Not found: ${url.pathname}`, type: "not_found_error" } },
      { status: 404, headers: CORS_HEADERS }
    );
  };

  return {
    manager,
    fetch: fetchHandler,
    close: () => manager.closeAll(),
  };
}

export async function startCrbnGatewayServer(options: CrbnGatewayServerOptions = {}) {
  const port = options.port ?? Number(process.env.CRBN_GATEWAY_PORT || process.env.PORT || 8090);
  const hostname = options.hostname ?? process.env.CRBN_GATEWAY_HOST ?? "0.0.0.0";
  const app = createCrbnGatewayApp(options);
  await app.manager.initExistingTenants();

  const server = Bun.serve({
    port,
    hostname,
    idleTimeout: 255,
    fetch: app.fetch,
  });

  return {
    server,
    port: server.port,
    url: `http://${hostname === "0.0.0.0" ? "127.0.0.1" : hostname}:${server.port}`,
    manager: app.manager,
    stop: () => {
      server.stop(true);
      app.close();
    },
  };
}

if (import.meta.main) {
  const handle = await startCrbnGatewayServer();
  console.log(`[crbn-gateway] Listening on ${handle.url} (dataDir: ${handle.manager.dataDir})`);
}
