import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  proxyCompanyToolsRequest,
  resolveCompanyAgentaServiceAuth,
} from "../src/company/company-agenta-proxies";
import { applyRealAgentaBuildKitOverlay } from "../src/company/agenta-company-routes";
import { bindCompanyIntegrationAcrossTeam } from "../src/company/company-agent-spec-service";
import {
  isCompanyTestIsolationEnabled,
  setCompanyTestIsolation,
} from "../src/company/company-runtime-config";
describe("Composio Tools Proxy & Auth Hardening", () => {
  let tmpDir: string;
  let mockPort = 0;
  let stopMockServer: (() => void) | null = null;
  let lastRequestUrl = "";
  let lastRequestAuth = "";
  let mockUpstreamResponse: { status: number; body: unknown } = {
    status: 200,
    body: { count: 1, connections: [] },
  };
  let savedMasterKey: string | undefined;
  let savedIsolation = true;

  beforeEach(async () => {
    savedIsolation = isCompanyTestIsolationEnabled();
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-composio-proxy-"));
    process.env.AGENTA_AUTH_KEY = "MASTER_ADMIN_SECRET_NEVER_USE_AS_APIKEY";
    lastRequestUrl = "";
    lastRequestAuth = "";

    const srv = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        lastRequestUrl = req.url;
        lastRequestAuth = req.headers.get("authorization") || "";
        await req.text();
        return Response.json(mockUpstreamResponse.body, {
          status: mockUpstreamResponse.status,
        });
      },
    });
    mockPort = srv.port ?? 0;
    stopMockServer = () => srv.stop(true);
  });

  afterEach(async () => {
    setCompanyTestIsolation(savedIsolation);
    stopMockServer?.();
    stopMockServer = null;
    if (savedMasterKey === undefined) {
      delete process.env.AGENTA_AUTH_KEY;
    } else {
      process.env.AGENTA_AUTH_KEY = savedMasterKey;
    }
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  });

  test("never leaks master AGENTA_AUTH_KEY when agentaApiKey is missing, and re-provisions project ApiKey", async () => {
    setCompanyTestIsolation(false);
    const projectId = "019d61d8-b45d-76e3-b97d-63c3da299271";
    const companyJsonPath = path.join(tmpDir, ".80degrees_company.json");
    await fs.writeFile(
      companyJsonPath,
      JSON.stringify({
        name: "TestCo",
        agentaProjectId: projectId,
        agentaUrl: `http://127.0.0.1:${mockPort}`,
      }),
      "utf-8"
    );

    let provisionCalled = 0;
    const auth = await resolveCompanyAgentaServiceAuth({
      projectPath: tmpDir,
      projectName: "test-co",
      initializeIfMissing: async () => {
        provisionCalled += 1;
        await fs.writeFile(
          companyJsonPath,
          JSON.stringify({
            name: "TestCo",
            agentaProjectId: projectId,
            agentaApiKey: "real-project-scoped-apikey-123",
            agentaUrl: `http://127.0.0.1:${mockPort}`,
          }),
          "utf-8"
        );
      },
    });

    expect(provisionCalled).toBe(1);
    expect(auth).not.toBeNull();
    expect(auth?.apiKey).toBe("real-project-scoped-apikey-123");
    expect(auth?.apiKey).not.toBe(process.env.AGENTA_AUTH_KEY);
  });

  test("strips scope=user under ApiKey auth so POST /connections/ does not fail with 403 user_required", async () => {
    const projectId = "019d61d8-b45d-76e3-b97d-63c3da299271";
    mockUpstreamResponse = {
      status: 200,
      body: {
        count: 1,
        connection: {
          id: "019d771f-0000-7000-8000-000000000001",
          slug: "gmail-my-gmail-abc",
          provider_key: "composio",
          integration_key: "gmail",
          flags: { is_valid: false, is_active: true },
          data: {
            auth_scheme: "oauth",
            redirect_url: "https://connect.composio.dev/link/lk_test123",
          },
        },
      },
    };

    const res = await proxyCompanyToolsRequest({
      auth: {
        projId: projectId,
        apiKey: "project-apikey-xyz",
        apiUrl: `http://127.0.0.1:${mockPort}/api`,
      },
      subPath: "/connections/?scope=user",
      method: "POST",
      body: {
        connection: {
          slug: "gmail-my-gmail-abc",
          name: "My Gmail",
          provider_key: "composio",
          integration_key: "gmail",
          data: { auth_scheme: "oauth" },
        },
      },
    });

    expect(res.status).toBe(200);
    const parsedUrl = new URL(lastRequestUrl);
    expect(parsedUrl.pathname).toBe("/api/tools/connections/");
    expect(parsedUrl.searchParams.get("project_id")).toBe(projectId);
    expect(parsedUrl.searchParams.get("scope")).toBeNull();
    expect(lastRequestAuth).toBe("ApiKey project-apikey-xyz");
  });

  test("maps upstream 401 from Agenta tools to 502 so frontend session is never force-logged-out", async () => {
    mockUpstreamResponse = {
      status: 401,
      body: { detail: { message: "Unauthorized" } },
    };

    const res = await proxyCompanyToolsRequest({
      auth: {
        projId: "019d61d8-b45d-76e3-b97d-63c3da299271",
        apiKey: "revoked-apikey",
        apiUrl: `http://127.0.0.1:${mockPort}/api`,
      },
      subPath: "/catalog/providers/",
      method: "GET",
    });

    expect(res.status).toBe(502);
    expect((res.data as Record<string, unknown>).error).toBe("agenta_upstream_unauthorized");
  });

  test("flattens nested { detail: { code, message } } errors to string detail so UI never renders [object Object]", async () => {
    mockUpstreamResponse = {
      status: 422,
      body: {
        detail: {
          code: "toolkit_unavailable",
          message: "Composio managed OAuth is unavailable for this integration.",
        },
      },
    };

    const res = await proxyCompanyToolsRequest({
      auth: {
        projId: "019d61d8-b45d-76e3-b97d-63c3da299271",
        apiKey: "valid-apikey",
        apiUrl: `http://127.0.0.1:${mockPort}/api`,
      },
      subPath: "/connections/",
      method: "POST",
      body: { connection: { slug: "test" } },
    });

    expect(res.status).toBe(422);
    const body = res.data as Record<string, unknown>;
    expect(body.code).toBe("toolkit_unavailable");
    expect(body.detail).toBe("Composio managed OAuth is unavailable for this integration.");
  });

  test("Option A default overlay enables request_connection, discover_tools, and schedule ops while excluding commit_revision, create_app, and build-an-agent", () => {
    const mockAgentaOverlay = {
      tools: [
        { type: "platform", op: "discover_tools", permission: "allow" },
        { type: "platform", op: "discover_triggers", permission: "allow" },
        { type: "platform", op: "create_schedule", permission: "allow" },
        { type: "platform", op: "list_schedules", permission: "allow" },
        { type: "platform", op: "remove_schedule", permission: "allow" },
        { type: "platform", op: "read_config", permission: "allow" },
        { type: "platform", op: "commit_revision", permission: "allow" },
        { type: "platform", op: "test_run", permission: "allow" },
        { type: "platform", op: "create_app", permission: "allow" },
        {
          name: "Request connection",
          "@ag.embed": {
            "@ag.references": { workflow: { slug: "__ag__request_connection" } },
            "@ag.selector": { path: "parameters.tool" },
          },
        },
        {
          name: "Request input",
          "@ag.embed": {
            "@ag.references": { workflow: { slug: "__ag__request_input" } },
            "@ag.selector": { path: "parameters.tool" },
          },
        },
        {
          name: "Request secret",
          "@ag.embed": {
            "@ag.references": { workflow: { slug: "__ag__request_secret" } },
            "@ag.selector": { path: "parameters.tool" },
          },
        },
      ],
      skills: [
        {
          name: "build-an-agent",
          "@ag.embed": {
            "@ag.references": { workflow: { slug: "__ag__build_an_agent" } },
            "@ag.selector": { path: "parameters.skill" },
          },
        },
      ],
    };

    const result = applyRealAgentaBuildKitOverlay(
      {
        tools: [{ type: "agenta_tools", tools: { get_current_session: "allow" } }],
        skills: [],
        runner: { kind: "sidecar", permissions: { default: "allow_reads" } },
        build_kit: { enabled: false, disabledOps: ["create_app", "list_starters", "validate_template"] },
      },
      mockAgentaOverlay,
      { enabled: false, disabledOps: ["create_app", "list_starters", "validate_template"] }
    );

    const tools = result.tools as Array<Record<string, unknown>>;
    const platformOps = tools
      .filter((t) => t.type === "platform")
      .map((t) => ({ op: t.op, permission: t.permission }));
    expect(platformOps).toEqual([
      { op: "discover_tools", permission: "allow" },
      { op: "discover_triggers", permission: "allow" },
      { op: "create_schedule", permission: "ask" },
      { op: "list_schedules", permission: "allow" },
      { op: "remove_schedule", permission: "ask" },
    ]);

    const embedNames = tools.filter((t) => "@ag.embed" in t).map((t) => t.name);
    expect(embedNames).toEqual(["Request connection", "Request input", "Request secret"]);
    expect(result.skills).toEqual([]);
  });

  test("bindCompanyIntegrationAcrossTeam shares gateway_connection across ops and sales while preserving ops subagent references and custom permissions", async () => {
    setCompanyTestIsolation(true);
    const opsWfId = "019d61d8-b45d-76e3-b97d-000000000001";
    const salesWfId = "019d61d8-b45d-76e3-b97d-000000000002";
    const financeWfId = "019d61d8-b45d-76e3-b97d-000000000003";
    const companyJsonPath = path.join(tmpDir, ".80degrees_company.json");

    await fs.writeFile(
      companyJsonPath,
      JSON.stringify(
        {
          name: "TeamShareCo",
          agentaProjectId: "019d61d8-b45d-76e3-b97d-63c3da299271",
          agents: [
            { id: "ops", name: "Chief of Staff", slug: "ops-abc", workflowId: opsWfId },
            { id: "sales", name: "Sales Lead", slug: "sales-def", workflowId: salesWfId },
            { id: "finance", name: "Finance Lead", slug: "finance-ghi", workflowId: financeWfId },
            {
              id: "engineering",
              name: "Engineering",
              workflowId: "00000000-0000-4000-8000-000000000001",
            },
          ],
          agentSpecs: {
            ops: {
              tools: [
                { type: "agenta_tools", tools: { get_current_session: "allow" } },
                { type: "reference", ref_by: "variant", slug: "sales-def" },
              ],
            },
            finance: {
              tools: [
                {
                  type: "gateway_connection",
                  connection: { provider: "composio", integration: "gmail", slug: "old-gmail" },
                  policy: { permissions: { default: "allow_reads", tools: {} } },
                },
              ],
            },
          },
        },
        null,
        2
      ),
      "utf-8"
    );

    const bindRes = await bindCompanyIntegrationAcrossTeam({
      projectPath: tmpDir,
      projectName: "team-share-co",
      provider: "composio",
      integration: "gmail",
      connectionSlug: "gmail-shared-1",
      writeCompanyFileSafe: async (fp, payload) => {
        await fs.writeFile(fp, JSON.stringify(payload, null, 2), "utf-8");
      },
    });

    expect(bindRes.boundAgentIds.sort()).toEqual(["finance", "ops", "sales"]);
    expect(bindRes.boundAgentIds).not.toContain("engineering");

    const saved = JSON.parse(await fs.readFile(companyJsonPath, "utf-8")) as {
      agentSpecs: Record<string, { tools: Array<Record<string, unknown>> }>;
    };

    // Chief of Staff keeps its subagent reference to sales-def AND gets gmail-shared-1
    expect(saved.agentSpecs.ops.tools).toEqual([
      { type: "agenta_tools", tools: { get_current_session: "allow" } },
      { type: "reference", ref_by: "variant", slug: "sales-def" },
      {
        type: "gateway_connection",
        connection: { provider: "composio", integration: "gmail", slug: "gmail-shared-1" },
        policy: { permissions: { default: "allow", tools: {} } },
      },
    ]);

    // Sales automatically receives gmail-shared-1 without separate configuration
    expect(saved.agentSpecs.sales.tools).toContainEqual({
      type: "gateway_connection",
      connection: { provider: "composio", integration: "gmail", slug: "gmail-shared-1" },
      policy: { permissions: { default: "allow", tools: {} } },
    });

    // Finance updates slug to gmail-shared-1 while preserving custom `allow_reads` policy
    expect(saved.agentSpecs.finance.tools).toEqual([
      {
        type: "gateway_connection",
        connection: { provider: "composio", integration: "gmail", slug: "gmail-shared-1" },
        policy: { permissions: { default: "allow_reads", tools: {} } },
      },
    ]);
  });
});
