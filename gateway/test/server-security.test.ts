import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  createCrbnGatewayApp,
  isBrowserOriginRequest,
  isIpInCidr,
  isLocalAdminPeerIp,
  startCrbnGatewayServer,
} from "../src/server";

describe("crbn-gateway Adversarial Security, WebSocket Tunnel & Trust-Boundary Suite", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-gateway-sec-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("rejects spoofed Host headers across LAN, WAN, hotspot, and missing peer IPs when adminKey is unset", async () => {
    const app = createCrbnGatewayApp({
      dataDir: tempDir,
      adminKey: "",
      enableRefresher: false,
    });

    try {
      const spoofedHosts = [
        "localhost",
        "localhost:8090",
        "127.0.0.1",
        "127.0.0.1:8090",
        "[::1]:8090",
        "crbn-gateway",
        "host.docker.internal",
      ];
      const untrustedPeerIps = [
        undefined,
        "",
        "192.168.1.44",
        "10.0.0.8",
        "172.20.10.2", // iPhone personal hotspot on host must NOT be trusted outside container
        "203.0.113.99",
        "2001:db8::1",
      ];

      for (const host of spoofedHosts) {
        for (const peerIp of untrustedPeerIps) {
          const res = await app.fetch(
            new Request(`http://${host}/admin/tenants/victim-proj/sync`, {
              method: "POST",
              headers: {
                Host: host,
                "Content-Type": "application/json",
                "X-Crbn-Admin-Client": "crbn-backend",
              },
              body: JSON.stringify({ credentials: [] }),
            }),
            peerIp
          );
          expect(res.status).toBe(401);
          expect(res.headers.get("access-control-allow-origin")).toBeNull();
        }
      }

      // Verified loopback IPv4 & IPv6 peers without browser headers succeed
      for (const loopbackIp of ["127.0.0.1", "::1", "::ffff:127.0.0.1", "127.0.0.2"]) {
        const res = await app.fetch(
          new Request("http://127.0.0.1:8090/admin/tenants/local-proj/sync", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ credentials: [] }),
          }),
          loopbackIp
        );
        expect(res.status).toBe(200);
        expect(res.headers.get("access-control-allow-origin")).toBeNull();
      }
    } finally {
      app.close();
    }
  });

  test("blocks every browser cross-origin vector (Origin, Sec-Fetch-*, OPTIONS preflight, simple POST/DELETE, double-slash paths)", async () => {
    const gw = await startCrbnGatewayServer({
      port: 0,
      hostname: "127.0.0.1",
      dataDir: tempDir,
      adminKey: "",
      enableRefresher: false,
    });

    try {
      const internalEndpoints = [
        { method: "POST", path: "/admin/tenants/proj-1/sync" },
        { method: "GET", path: "/admin/tenants/proj-1/status" },
        { method: "DELETE", path: "/admin/tenants/proj-1" },
        { method: "POST", path: "/workspace-tool" },
        { method: "POST", path: "/v1/workspace-tool" },
        { method: "POST", path: "/p/chairpulse/v1/workspace-tool" },
        { method: "POST", path: "//admin/tenants/proj-1/sync" },
        { method: "POST", path: "/v1//workspace-tool" },
      ];

      const browserHeaderSets: Array<Record<string, string>> = [
        { Origin: "https://evil.example" },
        { Origin: "http://localhost:3000" },
        { Origin: "null" }, // sandboxed iframe sends `Origin: null`
        { "Sec-Fetch-Site": "cross-site" },
        { "Sec-Fetch-Site": "same-site" },
        { "Sec-Fetch-Mode": "no-cors" }, // <img> / <script> tag without Origin header
        { "Sec-Fetch-Mode": "navigate" }, // <form method="POST"> navigation without CORS
        { "Sec-Fetch-Mode": "cors" },
      ];

      for (const ep of internalEndpoints) {
        // OPTIONS preflight must return 403 and zero CORS headers
        const optRes = await fetch(`${gw.url}${ep.path}`, {
          method: "OPTIONS",
          headers: {
            Origin: "https://evil.example",
            "Access-Control-Request-Method": ep.method,
          },
        });
        expect(optRes.status).toBe(403);
        expect(optRes.headers.get("access-control-allow-origin")).toBeNull();

        for (const bHeaders of browserHeaderSets) {
          const res = await fetch(`${gw.url}${ep.path}`, {
            method: ep.method,
            headers: {
              ...bHeaders,
              ...(ep.method === "POST" ? { "Content-Type": "application/json" } : {}),
            },
            body: ep.method === "POST" ? "{}" : undefined,
          });
          expect(res.status).toBe(403);
          expect(res.headers.get("access-control-allow-origin")).toBeNull();
        }
      }

      // Simple CSRF POST with text/plain or application/x-www-form-urlencoded (no Origin) is 401
      for (const simpleCt of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data"]) {
        const csrfPost = await fetch(`${gw.url}/admin/tenants/proj-1/sync`, {
          method: "POST",
          headers: { "Content-Type": simpleCt },
          body: "{}",
        });
        expect(csrfPost.status).toBe(401);
      }

      // Keyless DELETE without X-Crbn-Admin-Client is rejected with 401
      const keylessDeleteNoHeader = await fetch(`${gw.url}/admin/tenants/proj-1`, {
        method: "DELETE",
      });
      expect(keylessDeleteNoHeader.status).toBe(401);

      // GET /admin/tenants/ghost/status is side-effect-free (does NOT create directories or SQLite DB on disk)
      const ghostStatus = await fetch(`${gw.url}/admin/tenants/ghost-unsynced/status`);
      expect(ghostStatus.status).toBe(200);
      const ghostJson = (await ghostStatus.json()) as {
        tenantId: string;
        exists: boolean;
        availableModelCount: number;
      };
      expect(ghostJson.exists).toBe(false);
      expect(ghostJson.availableModelCount).toBe(0);
      expect(fsSync.existsSync(path.join(tempDir, "tenants", "ghost-unsynced"))).toBe(false);

      // Inference /healthz still returns CORS headers as intended
      const healthRes = await fetch(`${gw.url}/healthz`);
      expect(healthRes.status).toBe(200);
      expect(healthRes.headers.get("access-control-allow-origin")).toBe("*");
    } finally {
      gw.stop();
    }
  });

  test("protects live /ws/workspace WebSocket tunnel against browser Origin hijacking while relaying valid server-to-server RPCs", async () => {
    const gw = await startCrbnGatewayServer({
      port: 0,
      hostname: "127.0.0.1",
      dataDir: tempDir,
      adminKey: "ws-admin-key",
      enableRefresher: false,
    });

    try {
      const syncRes = await fetch(`${gw.url}/admin/tenants/tenant-ws/sync`, {
        method: "POST",
        headers: {
          Authorization: "Bearer ws-admin-key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ credentials: [] }),
      });
      expect(syncRes.status).toBe(200);
      const { bearerToken } = (await syncRes.json()) as { bearerToken: string };
      const wsBase = gw.url.replace(/^http:\/\//, "ws://");

      // 1. Browser WebSocket upgrade carrying Origin header (even with stolen bearerToken!) MUST fail
      const browserWsBlocked = await new Promise<boolean>((resolve) => {
        const evilWs = new WebSocket(
          `${wsBase}/ws/workspace?project=chairpulse&token=${encodeURIComponent(bearerToken)}`,
          {
            headers: { Origin: "https://evil.example" },
          } as unknown as string[]
        );
        evilWs.onopen = () => {
          evilWs.close();
          resolve(false);
        };
        evilWs.onerror = () => resolve(true);
        evilWs.onclose = () => resolve(true);
      });
      expect(browserWsBlocked).toBe(true);

      const hzAfterAttack = (await (await fetch(`${gw.url}/healthz`)).json()) as {
        connectedWorkspaces: number;
      };
      expect(hzAfterAttack.connectedWorkspaces).toBe(0);

      // 2. Legitimate backend WebSocket tunnel (no Origin header) connects and processes live RPCs
      const legitWs = await new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(
          `${wsBase}/ws/workspace?project=chairpulse&token=${encodeURIComponent(bearerToken)}`
        );
        ws.onopen = () => resolve(ws);
        ws.onerror = () => reject(new Error("Expected legitimate WebSocket tunnel to connect"));
      });

      legitWs.onmessage = (evt) => {
        const frame = JSON.parse(String(evt.data)) as {
          type?: string;
          callId?: string;
          tool?: string;
          agentId?: string;
        };
        if (frame.type === "tool_request" && frame.callId) {
          legitWs.send(
            JSON.stringify({
              type: "tool_response",
              callId: frame.callId,
              result: {
                ok: true,
                content: [{ type: "text", text: `executed:${frame.tool}:as:${frame.agentId}` }],
              },
            })
          );
        }
      };

      // Even while tunnel is active, browser POST to /v1/workspace-tool with Origin is blocked (403)
      const browserRpcWhileLive = await fetch(`${gw.url}/v1/workspace-tool`, {
        method: "POST",
        headers: {
          Origin: "https://evil.example",
          Authorization: `Bearer ${bearerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          project: "chairpulse",
          agentId: "ops",
          tool: "ls",
          input: {},
        }),
      });
      expect(browserRpcWhileLive.status).toBe(403);

      // Server-to-server runner POST to /v1/workspace-tool succeeds over the live WebSocket tunnel
      const runnerRpc = await fetch(`${gw.url}/v1/workspace-tool`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          project: "chairpulse",
          agentId: "growth",
          tool: "ls",
          input: { path: "company" },
        }),
      });
      expect(runnerRpc.status).toBe(200);
      expect(runnerRpc.headers.get("access-control-allow-origin")).toBeNull();
      const rpcJson = (await runnerRpc.json()) as {
        ok: boolean;
        content: Array<{ text: string }>;
      };
      expect(rpcJson.ok).toBe(true);
      expect(rpcJson.content[0]?.text).toBe("executed:ls:as:growth");

      // Authenticated DELETE /admin/tenants/tenant-ws terminates active sockets & purges tenant
      const delRes = await fetch(`${gw.url}/admin/tenants/tenant-ws`, {
        method: "DELETE",
        headers: { Authorization: "Bearer ws-admin-key" },
      });
      expect(delRes.status).toBe(200);

      const postDeleteRpc = await fetch(`${gw.url}/v1/workspace-tool`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ project: "chairpulse", tool: "ls" }),
      });
      expect(postDeleteRpc.status).toBe(401);
    } finally {
      gw.stop();
    }
  });

  test("enforces constant-time adminKey comparison across mismatched lengths, bit flips, and empty tokens", async () => {
    const gw = await startCrbnGatewayServer({
      port: 0,
      hostname: "127.0.0.1",
      dataDir: tempDir,
      adminKey: "exact-32-byte-secret-admin-token",
      enableRefresher: false,
    });

    try {
      const badHeaders: Array<Record<string, string>> = [
        {},
        { Authorization: "" },
        { Authorization: "Bearer " },
        { Authorization: "Basic ZXhhY3QtMzItYnl0ZS1zZWNyZXQtYWRtaW4tdG9rZW4=" },
        { Authorization: "Bearer short" },
        { Authorization: "Bearer exact-32-byte-secret-admin-token-plus-extra" },
        { Authorization: "Bearer exact-32-byte-secret-admin-tokeN" }, // 1-char case flip of same length
      ];

      for (const headers of badHeaders) {
        const res = await fetch(`${gw.url}/admin/tenants/proj-1/status`, { headers });
        expect(res.status).toBe(401);
      }

      const goodRes = await fetch(`${gw.url}/admin/tenants/proj-1/status`, {
        headers: { Authorization: "Bearer exact-32-byte-secret-admin-token" },
      });
      expect(goodRes.status).toBe(200);
    } finally {
      gw.stop();
    }
  });

  test("verifies general IPv4/IPv6 CIDR matching across Docker, Podman, OrbStack, Colima, custom bip, and WAN", () => {
    expect(isIpInCidr("192.168.138.42", "192.168.0.0/16")).toBe(true);
    expect(isIpInCidr("172.32.0.1", "172.16.0.0/12")).toBe(false);
    expect(isIpInCidr("fd07:b51a:cc66::1", "fc00::/7")).toBe(true);
    expect(isIpInCidr("2001:4860:4860::8888", "fc00::/7")).toBe(false);

    // Host mode (inContainer = false): strictly loopback only; blocks LAN, hotspot, and VM subnets
    expect(isLocalAdminPeerIp("127.0.0.1", false)).toBe(true);
    expect(isLocalAdminPeerIp("127.0.1.1", false)).toBe(true);
    expect(isLocalAdminPeerIp("::1", false)).toBe(true);
    expect(isLocalAdminPeerIp("::ffff:127.0.0.1", false)).toBe(true);
    expect(isLocalAdminPeerIp("172.18.0.1", false)).toBe(false);
    expect(isLocalAdminPeerIp("192.168.65.1", false)).toBe(false);
    expect(isLocalAdminPeerIp("192.168.138.1", false)).toBe(false);
    expect(isLocalAdminPeerIp("fd07:b51a:cc66::1", false)).toBe(false);

    // Container mode (inContainer = true): supports Docker Desktop, Linux bridge, Podman, OrbStack, Colima, custom bip, IPv6 ULA
    expect(isLocalAdminPeerIp("172.18.0.1", true)).toBe(true); // Default Docker bridge
    expect(isLocalAdminPeerIp("192.168.65.1", true)).toBe(true); // Docker Desktop NAT
    expect(isLocalAdminPeerIp("192.168.138.1", true)).toBe(true); // OrbStack
    expect(isLocalAdminPeerIp("198.19.248.2", true)).toBe(true); // OrbStack bridge
    expect(isLocalAdminPeerIp("fd07:b51a:cc66::1", true)).toBe(true); // OrbStack / Docker IPv6 ULA
    expect(isLocalAdminPeerIp("192.168.5.2", true)).toBe(true); // Colima / Lima
    expect(isLocalAdminPeerIp("10.200.4.1", true)).toBe(true); // Custom enterprise Docker bip
    // Public WAN IPv4 & IPv6 remain rejected even inside a container
    expect(isLocalAdminPeerIp("172.32.0.1", true)).toBe(false);
    expect(isLocalAdminPeerIp("203.0.113.5", true)).toBe(false);
    expect(isLocalAdminPeerIp("2001:4860:4860::8888", true)).toBe(false);

    expect(isBrowserOriginRequest(new Request("http://127.0.0.1:8090/admin"))).toBe(false);
    expect(
      isBrowserOriginRequest(
        new Request("http://127.0.0.1:8090/admin", {
          headers: { "Sec-Fetch-Site": "none" },
        })
      )
    ).toBe(false);
    expect(
      isBrowserOriginRequest(
        new Request("http://127.0.0.1:8090/admin", {
          headers: { Origin: "null" },
        })
      )
    ).toBe(true);
  });

  test("authorizes WAN tenant sync/status/delete strictly for matching project X-Agenta-Api-Key with zero shared adminKey on client", async () => {
    const TENANT_A = "019d61d8-b45d-76e3-b97d-111111111111";
    const TENANT_B = "019d61d8-b45d-76e3-b97d-222222222222";
    const KEY_A = "prefA123.secret_for_tenant_a_0123456789abcdef";
    let verifyCalls = 0;

    const mockAgentaFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      verifyCalls++;
      const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      const auth = new Headers(init?.headers).get("authorization");
      const scopeId = u.searchParams.get("scope_id");
      const projId = u.searchParams.get("project_id");
      if (
        u.pathname === "/access/permissions/check" &&
        auth === `ApiKey ${KEY_A}` &&
        scopeId === TENANT_A &&
        projId === TENANT_A
      ) {
        return Response.json({ effect: "allow" }, { status: 200 });
      }
      return Response.json({ detail: "Forbidden" }, { status: 403 });
    }) as unknown as typeof fetch;

    const app = createCrbnGatewayApp({
      dataDir: tempDir,
      adminKey: "server_only_master_gateway_admin_key_xyz",
      agentaInternalApiUrl: "http://api:8000",
      agentaVerifyFetch: mockAgentaFetch,
      enableRefresher: false,
    });

    try {
      // 1. Tenant A sync from public WAN IP succeeds using Tenant A's X-Agenta-Api-Key (no adminKey)
      const syncA = await app.fetch(
        new Request(`https://gateway.80degreeslabs.com/admin/tenants/${TENANT_A}/sync`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Crbn-Admin-Client": "crbn-backend",
            "X-Agenta-Api-Key": KEY_A,
          },
          body: JSON.stringify({ credentials: [] }),
        }),
        "203.0.113.77"
      );
      expect(syncA.status).toBe(200);
      expect(verifyCalls).toBe(1);

      // 2. Cached follow-up status check hits 60s verification cache (0 extra upstream calls)
      const statusA = await app.fetch(
        new Request(`https://gateway.80degreeslabs.com/admin/tenants/${TENANT_A}/status`, {
          method: "GET",
          headers: {
            "X-Crbn-Admin-Client": "crbn-backend",
            "X-Agenta-Api-Key": KEY_A,
          },
        }),
        "203.0.113.77"
      );
      expect(statusA.status).toBe(200);
      expect(verifyCalls).toBe(1);

      // 3. Cross-tenant attack: Tenant A's valid key MUST get 401 when targeting Tenant B
      const crossTenantSync = await app.fetch(
        new Request(`https://gateway.80degreeslabs.com/admin/tenants/${TENANT_B}/sync`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Crbn-Admin-Client": "crbn-backend",
            "X-Agenta-Api-Key": KEY_A,
          },
          body: JSON.stringify({ credentials: [] }),
        }),
        "203.0.113.77"
      );
      expect(crossTenantSync.status).toBe(401);

      // 4. Browser cross-origin request carrying valid X-Agenta-Api-Key is still blocked with 403
      const browserAttempt = await app.fetch(
        new Request(`https://gateway.80degreeslabs.com/admin/tenants/${TENANT_A}/status`, {
          method: "GET",
          headers: {
            Origin: "https://evil.example",
            "X-Agenta-Api-Key": KEY_A,
          },
        }),
        "203.0.113.77"
      );
      expect(browserAttempt.status).toBe(403);

      // 5. Tenant A delete succeeds with X-Crbn-Admin-Client + X-Agenta-Api-Key
      const delA = await app.fetch(
        new Request(`https://gateway.80degreeslabs.com/admin/tenants/${TENANT_A}`, {
          method: "DELETE",
          headers: {
            "X-Crbn-Admin-Client": "crbn-backend",
            "X-Agenta-Api-Key": KEY_A,
          },
        }),
        "203.0.113.77"
      );
      expect(delA.status).toBe(200);
    } finally {
      app.close();
    }
  });
});
