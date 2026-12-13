import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { CheckpointManager } from "../src/checkpoint-manager";
import {
  handleAgentaCompanyRoute,
  resolveLiveAgentaContext,
} from "../src/company/agenta-company-routes";
import {
  isCompanyTestIsolationEnabled,
  setCompanyTestIsolation,
} from "../src/company/company-runtime-config";
import { AgentaProvisioner, agentaProvisioner } from "../src/company/agenta-provisioner";
import { companyService } from "../src/company/company-service";
import { ModelsService } from "../src/models-service";
import { ProjectManager } from "../src/project-manager";
import { handleCompanyHttpRoutes } from "../src/routes/company-http-routes";
import { handleGithubAndProjectsRoutes } from "../src/routes/github-projects-routes";
import { normalizeChatFilePath } from "../../frontend/src/lib/agenta-chat-links.js";
import { resolveToolDisplay } from "../../frontend/src/lib/agenta-tool-skin.js";
import type { BackendRouteContext } from "../src/routes/types";

function buildRouteContext(projectManager: ProjectManager): BackendRouteContext {
  return {
    corsHeaders: { "Access-Control-Allow-Origin": "*" },
    projectManager,
    devServerManager: {} as BackendRouteContext["devServerManager"],
    modelsService: new ModelsService(),
    githubService: {} as BackendRouteContext["githubService"],
    pluginsService: {} as BackendRouteContext["pluginsService"],
    updateService: {} as BackendRouteContext["updateService"],
    activeSockets: new Set(),
    authSessionSockets: new Map(),
    activeBridges: new Map(),
    liveSessionBridges: new Set(),
    projectCleanupTimers: new Map(),
    verifyInternalLlmProxyAuth: () => true,
    getOAuthLlmGatewayRouter: async () => ({
      handle: async () => new Response("not used", { status: 404 }),
    }),
    extractAgentaSessionHint: () => ({}),
  };
}

describe("Build Your Company — Explicit Unlock, Guardrails, Drift & Performance", () => {
  let tempRoot: string;
  let projectManager: ProjectManager;
  let ctx: BackendRouteContext;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-company-unlock-"));
    projectManager = new ProjectManager({ root: tempRoot });
    ctx = buildRouteContext(projectManager);
  });

  afterEach(async () => {
    companyService.bindGithubLiveUrlResolver(async () => null);
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  test("never auto-initializes a company when querying Agenta routes on an unlocked project", async () => {
    const projectDir = path.join(tempRoot, "clean-app");
    await fs.mkdir(path.join(projectDir, "src"), { recursive: true });
    await fs.writeFile(
      path.join(projectDir, "package.json"),
      JSON.stringify({ name: "clean-app" }, null, 2),
      "utf-8"
    );
    await fs.writeFile(
      path.join(projectDir, "src", "App.jsx"),
      "export default function App() { return <h1>Clean App</h1>; }\n",
      "utf-8"
    );

    const prevIsolation = isCompanyTestIsolationEnabled();
    setCompanyTestIsolation(false);
    try {
      const resolved = await resolveLiveAgentaContext(projectDir, "clean-app");
      expect(resolved).toBeNull();
      expect(fsSync.existsSync(path.join(projectDir, ".80degrees_company.json"))).toBe(false);
      expect(fsSync.existsSync(path.join(projectDir, "company"))).toBe(false);

      const req = new Request(
        "http://127.0.0.1/api/projects/clean-app/company/sessions/query",
        { method: "POST", body: JSON.stringify({}) }
      );
      const res = await handleAgentaCompanyRoute({
        req,
        url: new URL(req.url),
        projectManager,
        modelsService: ctx.modelsService,
        corsHeaders: ctx.corsHeaders,
      });
      expect(res).not.toBeNull();
      expect(fsSync.existsSync(path.join(projectDir, ".80degrees_company.json"))).toBe(false);
      expect(fsSync.existsSync(path.join(projectDir, "company"))).toBe(false);
    } finally {
      setCompanyTestIsolation(prevIsolation);
    }
  });

  test("blocks company creation on untouched starter scaffold (even if user typed 'hi'), then unlocks once real work exists", async () => {
    const projectDir = path.join(tempRoot, "fresh-scaffold");
    await fs.mkdir(path.join(projectDir, "src"), { recursive: true });
    await fs.mkdir(path.join(projectDir, "server"), { recursive: true });
    await fs.writeFile(
      path.join(projectDir, "package.json"),
      JSON.stringify({ name: "80degrees-fullstack-app", private: true }, null, 2),
      "utf-8"
    );
    await fs.writeFile(
      path.join(projectDir, "index.html"),
      "<!DOCTYPE html><html><head><title>80degrees — Web Preview</title></head><body></body></html>\n",
      "utf-8"
    );
    await fs.writeFile(
      path.join(projectDir, "src", "App.jsx"),
      "// TEMPORARY PREVIEW PLACEHOLDER: The agent will replace this with your application.\nexport default function App() { return <h1>Standing by</h1>; }\n",
      "utf-8"
    );
    await fs.writeFile(
      path.join(projectDir, "server", "index.js"),
      "// STARTER BACKEND: Adapt or replace these mock routes and data store to match the requested application.\napp.get('/api/items', () => {});\n",
      "utf-8"
    );
    await CheckpointManager.ensureGitRepo(projectDir);
    await projectManager.saveMeta({
      name: "fresh-scaffold",
      path: projectDir,
      template: "node_react",
      initial_prompt: "hi",
      status: "stopped",
      port: null,
      backend_port: null,
      pid: null,
      created_at: new Date().toISOString(),
      last_opened: new Date().toISOString(),
    });

    // 1. Status endpoint reports hasProjectContent = false on untouched starter scaffold
    const statusReq1 = new Request("http://127.0.0.1/api/projects/fresh-scaffold/company/status");
    const statusRes1 = await handleCompanyHttpRoutes({
      req: statusReq1,
      url: new URL(statusReq1.url),
      ctx,
    });
    expect(statusRes1).not.toBeNull();
    expect(statusRes1!.status).toBe(200);
    const statusBody1 = (await statusRes1!.json()) as {
      exists: boolean;
      hasProjectContent: boolean;
      nudgeDismissed: boolean;
    };
    expect(statusBody1.exists).toBe(false);
    expect(statusBody1.hasProjectContent).toBe(false);
    expect(statusBody1.nudgeDismissed).toBe(false);

    // 2. Attempting POST /company on untouched scaffold returns 409 and writes zero company files
    const blockedReq = new Request("http://127.0.0.1/api/projects/fresh-scaffold/company", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Fresh Scaffold" }),
    });
    const blockedRes = await handleCompanyHttpRoutes({
      req: blockedReq,
      url: new URL(blockedReq.url),
      ctx,
    });
    expect(blockedRes!.status).toBe(409);
    expect(fsSync.existsSync(path.join(projectDir, ".80degrees_company.json"))).toBe(false);
    expect(fsSync.existsSync(path.join(projectDir, "company"))).toBe(false);

    // 3. Now simulate user completing real application work
    await fs.writeFile(
      path.join(projectDir, "src", "App.jsx"),
      "export default function App() { return <main><h1>RoastFlow</h1><p>Wholesale coffee subscriptions</p></main>; }\n",
      "utf-8"
    );
    await CheckpointManager.createCheckpoint(
      projectDir,
      "Build wholesale coffee roaster subscription dashboard"
    );

    const statusReq2 = new Request("http://127.0.0.1/api/projects/fresh-scaffold/company/status");
    const statusRes2 = await handleCompanyHttpRoutes({
      req: statusReq2,
      url: new URL(statusReq2.url),
      ctx,
    });
    const statusBody2 = (await statusRes2!.json()) as {
      exists: boolean;
      hasProjectContent: boolean;
    };
    expect(statusBody2.exists).toBe(false);
    expect(statusBody2.hasProjectContent).toBe(true);
  });

  test("unlocks full 10-agent company with founderGoal & liveUrl, skips 40 dead plugin files, hides internal folders from CodeExplorer, and filters starter template artifacts", async () => {
    const projectDir = path.join(tempRoot, "roast-flow");
    await fs.mkdir(path.join(projectDir, "src"), { recursive: true });
    await fs.mkdir(path.join(projectDir, "server"), { recursive: true });
    await fs.writeFile(
      path.join(projectDir, "package.json"),
      JSON.stringify({ name: "80degrees-fullstack-app", dependencies: { react: "^18.3.1" } }, null, 2),
      "utf-8"
    );
    await fs.writeFile(
      path.join(projectDir, "index.html"),
      "<!DOCTYPE html><html><head><title>80degrees — Web Preview</title></head><body></body></html>\n",
      "utf-8"
    );
    await fs.writeFile(
      path.join(projectDir, "src", "App.jsx"),
      "export default function App() { return <main><h1>RoastFlow B2B Portal</h1></main>; }\n",
      "utf-8"
    );
    // Leave starter server/index.js untouched to verify its mock /api/items route does not pollute PRODUCT_TRUTH
    await fs.writeFile(
      path.join(projectDir, "server", "index.js"),
      "// STARTER BACKEND: Adapt or replace these mock routes and data store to match the requested application.\napp.get('/api/items', () => {});\n",
      "utf-8"
    );
    await CheckpointManager.ensureGitRepo(projectDir);
    await projectManager.saveMeta({
      name: "roast-flow",
      path: projectDir,
      template: "node_react",
      initial_prompt: "hi",
      status: "stopped",
      port: null,
      backend_port: null,
      pid: null,
      created_at: new Date().toISOString(),
      last_opened: new Date().toISOString(),
    });
    await CheckpointManager.createCheckpoint(projectDir, "Create RoastFlow B2B Portal");

    companyService.bindGithubLiveUrlResolver(async (name) =>
      name === "roast-flow" ? "https://roastflow-gh.example.com" : null
    );

    const createReq = new Request("http://127.0.0.1/api/projects/roast-flow/company", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "RoastFlow",
        founderGoal: "We have 12 independent roasters testing V1 and want 50 paying cafe buyers.",
      }),
    });
    const createRes = await handleCompanyHttpRoutes({
      req: createReq,
      url: new URL(createReq.url),
      ctx,
    });
    expect(createRes!.status).toBe(200);
    const createdPayload = (await createRes!.json()) as {
      success: boolean;
      company: {
        name: string;
        founderGoal?: string;
        agents: Array<{ id: string }>;
      };
    };
    expect(createdPayload.success).toBe(true);
    expect(createdPayload.company.name).toBe("RoastFlow");
    expect(createdPayload.company.founderGoal).toBe(
      "We have 12 independent roasters testing V1 and want 50 paying cafe buyers."
    );
    expect(createdPayload.company.agents.length).toBe(10);

    // Dead company/agents/* plugin files are NOT created
    expect(fsSync.existsSync(path.join(projectDir, "company", "agents"))).toBe(false);

    // COMPANY.md and PRODUCT_TRUTH.json exclude "80degrees — Web Preview", "hi", and starter /api/items
    await companyService.ensureLocalWorkspaceReady(projectDir, "roast-flow");
    const companyMd = await fs.readFile(path.join(projectDir, "company", "COMPANY.md"), "utf-8");
    expect(companyMd).toContain(
      "We have 12 independent roasters testing V1 and want 50 paying cafe buyers."
    );
    expect(companyMd).not.toContain("80degrees — Web Preview");
    expect(companyMd).not.toContain('Built from founder vision: "hi"');

    const truth = JSON.parse(
      await fs.readFile(path.join(projectDir, "company", "PRODUCT_TRUTH.json"), "utf-8")
    ) as {
      tagline: string;
      founder_initial_prompt: string | null;
      verified_routes: Array<{ path: string }>;
      deployment: { url: string | null };
    };
    expect(truth.tagline).not.toContain("80degrees — Web Preview");
    expect(truth.founder_initial_prompt).not.toBe("hi");
    expect(truth.verified_routes.some((r) => r.path === "/api/items")).toBe(false);
    expect(truth.deployment.url).toBe("https://roastflow-gh.example.com");

    // Engineering CodeExplorer file tree hides company/, .80degrees/, and .agents/
    const tree = await projectManager.getFileTree("roast-flow");
    const topNames = tree.map((node) => node.name);
    expect(topNames).toContain("src");
    expect(topNames).not.toContain("company");
    expect(topNames).not.toContain(".80degrees");
    expect(topNames).not.toContain(".agents");
  });

  test("refreshes unedited seed files on post-unlock build checkpoints without overwriting custom founder edits or re-provisioning Agenta workflows", async () => {
    const projectDir = path.join(tempRoot, "drift-guard");
    await fs.mkdir(path.join(projectDir, "src"), { recursive: true });
    await fs.writeFile(
      path.join(projectDir, "package.json"),
      JSON.stringify({ name: "drift-guard", dependencies: { react: "^18.3.1" } }, null, 2),
      "utf-8"
    );
    await fs.writeFile(
      path.join(projectDir, "src", "App.jsx"),
      "export default function App() { return <h1>Step 1 Prototype</h1>; }\n",
      "utf-8"
    );
    await CheckpointManager.ensureGitRepo(projectDir);
    await CheckpointManager.createCheckpoint(projectDir, "Step 1 initial prototype");

    // Unlock right after Prompt #1 (no custom CSS colors, no Stripe, no pricing yet)
    await companyService.initializeCompany(projectDir, "drift-guard", {
      name: "DriftGuard",
      founderGoal: "Validate prototype and prepare paid launch",
    });
    await companyService.ensureLocalWorkspaceReady(projectDir, "drift-guard");

    const brandMdPath = path.join(projectDir, ".agents", "brand.md");
    const vaultBrandPath = path.join(projectDir, ".80degrees", "vault", "01-product", "BRAND.md");
    const policiesPath = path.join(projectDir, ".80degrees", "vault", "00-charter", "POLICIES.md");
    expect(await fs.readFile(brandMdPath, "utf-8")).toContain("UNVERIFIED");

    // Founder customizes POLICIES.md
    await fs.writeFile(
      policiesPath,
      "# Custom Founder Policy\nyellow_budget_reallocation_pct: 30\n",
      "utf-8"
    );

    // Spy on agentaProvisioner.provisionCompanyAgents to ensure local checkpoints do NOT re-provision Agenta workflows
    const provisionSpy = spyOn(agentaProvisioner, "provisionCompanyAgents");

    // User keeps building in Engineering: adds brand CSS tokens, Stripe dependency, and $79/mo pricing
    await fs.writeFile(
      path.join(projectDir, "package.json"),
      JSON.stringify(
        { name: "drift-guard", dependencies: { react: "^18.3.1", stripe: "^17.0.0" } },
        null,
        2
      ),
      "utf-8"
    );
    await fs.writeFile(
      path.join(projectDir, "src", "theme.css"),
      ":root { --primary: #C2410C; --bg-main: #FFFBF5; --accent: #EA580C; --font-sans: 'Outfit'; }\n",
      "utf-8"
    );
    await fs.writeFile(
      path.join(projectDir, "src", "Pricing.jsx"),
      "export const plans = [{ name: 'Growth', price: '$79/mo' }];\n",
      "utf-8"
    );
    await CheckpointManager.createCheckpoint(projectDir, "Add brand tokens and $79/mo Stripe plan");

    // Run local context sync triggered by checkpoint
    await companyService.syncCompanyContext(projectDir, "drift-guard", undefined, {
      localOnly: true,
    });

    expect(provisionSpy).toHaveBeenCalledTimes(0);
    provisionSpy.mockRestore();

    // Unedited seed files auto-upgraded from UNVERIFIED to real Step 2 code truth
    const updatedBrandMd = await fs.readFile(brandMdPath, "utf-8");
    expect(updatedBrandMd).toContain("#C2410C");
    expect(updatedBrandMd).toContain("#FFFBF5");

    const updatedVaultBrand = await fs.readFile(vaultBrandPath, "utf-8");
    expect(updatedVaultBrand).toContain("#C2410C");

    const updatedVaultPricing = await fs.readFile(
      path.join(projectDir, ".80degrees", "vault", "01-product", "PRICING.md"),
      "utf-8"
    );
    expect(updatedVaultPricing).toContain("$79/mo");

    // Founder's custom edit in POLICIES.md is untouched
    expect(await fs.readFile(policiesPath, "utf-8")).toContain(
      "yellow_budget_reallocation_pct: 30"
    );
  });

  test("persists one-time company nudge dismissal in project metadata", async () => {
    const projectDir = path.join(tempRoot, "nudge-proj");
    await fs.mkdir(projectDir, { recursive: true });
    await fs.writeFile(path.join(projectDir, "index.js"), "console.log('ok');\n", "utf-8");
    await projectManager.saveMeta({
      name: "nudge-proj",
      path: projectDir,
      template: "node_react",
      status: "stopped",
      port: null,
      backend_port: null,
      pid: null,
      created_at: new Date().toISOString(),
      last_opened: new Date().toISOString(),
    });

    const dismissReq = new Request(
      "http://127.0.0.1/api/projects/nudge-proj/company/nudge-dismiss",
      { method: "POST" }
    );
    const dismissRes = await handleCompanyHttpRoutes({
      req: dismissReq,
      url: new URL(dismissReq.url),
      ctx,
    });
    expect(dismissRes!.status).toBe(200);

    const statusReq = new Request("http://127.0.0.1/api/projects/nudge-proj/company/status");
    const statusRes = await handleCompanyHttpRoutes({
      req: statusReq,
      url: new URL(statusReq.url),
      ctx,
    });
    const statusBody = (await statusRes!.json()) as { nudgeDismissed: boolean };
    expect(statusBody.nudgeDismissed).toBe(true);
  });

  test("auto-heals status=provisioning company on GET /company/blackboard/* and returns 200 instead of 409 Conflict when offline", async () => {
    const projectDir = path.join(tempRoot, "healing-proj");
    await fs.mkdir(projectDir, { recursive: true });
    await projectManager.saveMeta({
      name: "healing-proj",
      path: projectDir,
      template: "node_react",
      status: "stopped",
      port: null,
      backend_port: null,
      pid: null,
      created_at: new Date().toISOString(),
      last_opened: new Date().toISOString(),
    });
    await fs.writeFile(
      path.join(projectDir, ".80degrees_company.json"),
      JSON.stringify({
        id: "comp_healing_proj",
        name: "Healing Proj",
        tagline: "Full-stack app",
        projectName: "healing-proj",
        projectPath: projectDir,
        createdAt: new Date().toISOString(),
        agents: [],
        templateAgents: ["ops"],
        agentaUrl: "http://localhost/m",
        status: "provisioning",
        seeded: false,
      }),
      "utf-8"
    );

    // Case 1: Agenta remains unreachable -> GET /blackboard/tasks returns 200 { provisioning: true }, POST returns 409
    const ensureFailSpy = spyOn(companyService, "ensureCompanyProvisioned").mockResolvedValue(null);
    const initFailSpy = spyOn(companyService, "initializeCompany").mockResolvedValue({
      id: "comp_healing_proj",
      name: "Healing Proj",
      tagline: "Full-stack app",
      projectName: "healing-proj",
      projectPath: projectDir,
      createdAt: new Date().toISOString(),
      agents: [],
      templateAgents: ["ops"],
      agentaUrl: "http://localhost/m",
      status: "provisioning",
      seeded: false,
    });
    try {
      const getOfflineRes = await companyService.proxyBlackboardRequest(
        projectDir,
        "/tasks",
        "GET"
      );
      expect(getOfflineRes.status).toBe(200);
      expect((getOfflineRes.data as Record<string, unknown>).provisioning).toBe(true);
      expect(ensureFailSpy).toHaveBeenCalledTimes(1);

      const postOfflineRes = await companyService.proxyBlackboardRequest(
        projectDir,
        "/tasks",
        "POST",
        { title: "Blocked write while offline" }
      );
      expect(postOfflineRes.status).toBe(409);
    } finally {
      ensureFailSpy.mockRestore();
      initFailSpy.mockRestore();
    }

    // Case 2: Agenta becomes reachable -> GET /blackboard/briefing auto-heals via ensureCompanyProvisioned
    const projectDir2 = path.join(tempRoot, "healed-proj");
    await fs.mkdir(projectDir2, { recursive: true });
    await fs.writeFile(
      path.join(projectDir2, ".80degrees_company.json"),
      JSON.stringify({
        id: "comp_healed_proj",
        name: "Healed Proj",
        tagline: "Full-stack app",
        projectName: "healed-proj",
        projectPath: projectDir2,
        createdAt: new Date().toISOString(),
        agents: [],
        templateAgents: ["ops"],
        agentaUrl: "http://localhost/m",
        status: "provisioning",
        seeded: false,
      }),
      "utf-8"
    );
    const ensureOkSpy = spyOn(companyService, "ensureCompanyProvisioned").mockImplementation(
      async () => {
        const healed = {
          id: "comp_healed_proj",
          name: "Healed Proj",
          tagline: "Full-stack app",
          projectName: "healed-proj",
          projectPath: projectDir2,
          createdAt: new Date().toISOString(),
          agents: [],
          templateAgents: ["ops"],
          agentaProjectId: "00000000-0000-4000-8000-000000000099",
          agentaApiKey: "test-key",
          agentaUrl: "http://localhost/m",
          status: "active" as const,
          seeded: true,
        };
        await fs.writeFile(
          path.join(projectDir2, ".80degrees_company.json"),
          JSON.stringify(healed),
          "utf-8"
        );
        return healed;
      }
    );
    const bbSpy = spyOn(agentaProvisioner, "callBlackboardApi").mockResolvedValue({
      status: 200,
      data: { tasks: [{ id: "t1", title: "Live task" }] },
    });
    try {
      const healedGet = await companyService.proxyBlackboardRequest(
        projectDir2,
        "/tasks",
        "GET"
      );
      expect(ensureOkSpy).toHaveBeenCalledTimes(1);
      expect(bbSpy).toHaveBeenCalledTimes(1);
      expect(healedGet.status).toBe(200);
      expect((healedGet.data as Record<string, unknown>).provisioning).toBeUndefined();
    } finally {
      bbSpy.mockRestore();
      ensureOkSpy.mockRestore();
    }
  });

  test("resolves Agenta tenant via Admin REST bootstrap for authenticated OAuth user email under CRBN_AUTH_MODE=auto", async () => {
    const mockServer = Bun.serve({
      port: 0,
      fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === "/api/admin/simple/accounts/" && req.method === "POST") {
          return Response.json({
            accounts: {
              user: {
                user: { id: "01a25f00-0000-7000-8000-000000000001", email: "oauth@example.com" },
                organizations: {
                  org: { id: "01a25f00-0000-7000-8000-000000000002", name: "OAuth Founder Org" },
                },
                projects: {
                  prj: { id: "01a25f00-0000-7000-8000-000000000003", name: "Default" },
                },
              },
            },
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    const prevPg = process.env.POSTGRES_URI_CORE;
    const prevMode = process.env.CRBN_AUTH_MODE;
    const prevApiUrl = process.env.AGENTA_API_URL;
    process.env.POSTGRES_URI_CORE = "disabled";
    process.env.CRBN_AUTH_MODE = "auto";
    process.env.AGENTA_API_URL = `http://127.0.0.1:${mockServer.port}/api`;
    try {
      const prov = new AgentaProvisioner();
      const tenant = await prov.resolveActiveTenant({
        authState: "authenticated",
        email: "oauth@example.com",
        name: "OAuth Founder",
      });
      expect(tenant).not.toBeNull();
      expect(tenant!.userId).toBe("01a25f00-0000-7000-8000-000000000001");
      expect(tenant!.orgId).toBe("01a25f00-0000-7000-8000-000000000002");
      expect(tenant!.projects?.[0]?.project_id).toBe("01a25f00-0000-7000-8000-000000000003");
    } finally {
      mockServer.stop(true);
      if (prevPg === undefined) delete process.env.POSTGRES_URI_CORE;
      else process.env.POSTGRES_URI_CORE = prevPg;
      if (prevMode === undefined) delete process.env.CRBN_AUTH_MODE;
      else process.env.CRBN_AUTH_MODE = prevMode;
      if (prevApiUrl === undefined) delete process.env.AGENTA_API_URL;
      else process.env.AGENTA_API_URL = prevApiUrl;
    }
  });

  test("persists structured onboardingProfile into PRODUCT_TRUTH.json, COMPANY.md, ICP.md, PRICING.md, and product-marketing.md", async () => {
    const projectDir = path.join(tempRoot, "roast-saas");
    await fs.mkdir(path.join(projectDir, "src"), { recursive: true });
    await fs.writeFile(
      path.join(projectDir, "package.json"),
      JSON.stringify({ name: "roast-saas" }),
      "utf-8"
    );
    await fs.writeFile(
      path.join(projectDir, "src", "Portal.tsx"),
      "export function Portal() { return <h1>Wholesale Coffee Ordering</h1>; }\n",
      "utf-8"
    );
    await projectManager.saveMeta({
      name: "roast-saas",
      path: projectDir,
      template: "node_react",
      status: "stopped",
      port: null,
      backend_port: null,
      pid: null,
      created_at: new Date().toISOString(),
      last_opened: new Date().toISOString(),
    });
    await CheckpointManager.createCheckpoint(projectDir, "Build wholesale ordering portal");

    const createReq = new Request("http://127.0.0.1/api/projects/roast-saas/company", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        onboardingProfile: {
          northStar: "First 10–20 real users & feedback",
          audience: "Businesses & teams",
          audienceDetail: "Independent specialty coffee roasters",
          wedges: ["Faster & simpler", "Built for a specific niche"],
          voice: "Raw founder / build-in-public (First-person notes, real screenshots, zero corporate polish)",
          monetization: "Freemium or free trial",
          stage: "Ready to launch",
          guardrails: [
            "Organic channels only ($0 paid ad spend)",
            "Never send or stage unsolicited cold DMs or cold outbound emails",
          ],
          priorities: [
            "Competitor & buyer community research",
            "Launch kit & live-UI demo video",
          ],
          instructions: "Focus on US specialty roasters roasting 500–5,000 lbs/week.",
        },
      }),
    });
    const createRes = await handleCompanyHttpRoutes({
      req: createReq,
      url: new URL(createReq.url),
      ctx,
    });
    expect(createRes!.status).toBe(200);
    await companyService.ensureLocalWorkspaceReady(projectDir, "roast-saas");

    const truth = JSON.parse(
      await fs.readFile(path.join(projectDir, "company", "PRODUCT_TRUTH.json"), "utf-8")
    );
    expect(truth.target_buyer).toBe(
      "Businesses & teams — Independent specialty coffee roasters"
    );
    expect(truth.north_star_goal).toBe("First 10–20 real users & feedback");
    expect(truth.core_wedge).toBe("Faster & simpler · Built for a specific niche");
    expect(truth.brand_voice).toContain("Raw founder / build-in-public");
    expect(truth.monetization_model).toBe("Freemium or free trial");
    expect(truth.growth_guardrails).toContain("Organic channels only ($0 paid ad spend)");

    const companyMd = await fs.readFile(path.join(projectDir, "company", "COMPANY.md"), "utf-8");
    expect(companyMd).toContain("First 10–20 real users & feedback");
    expect(companyMd).toContain("Businesses & teams (Independent specialty coffee roasters)");
    expect(companyMd).toContain("Faster & simpler · Built for a specific niche");
    expect(companyMd).toContain("Raw founder / build-in-public");
    expect(companyMd).toContain("Never send or stage unsolicited cold DMs");
    expect(companyMd).toContain("500–5,000 lbs/week");

    const visionMd = await fs.readFile(
      path.join(projectDir, ".80degrees", "vault", "00-charter", "VISION.md"),
      "utf-8"
    );
    expect(visionMd).toContain("First 10–20 real users & feedback");
    expect(visionMd).toContain("Organic channels only ($0 paid ad spend)");

    const vaultBrandMd = await fs.readFile(
      path.join(projectDir, ".80degrees", "vault", "01-product", "BRAND.md"),
      "utf-8"
    );
    expect(vaultBrandMd).toContain("Raw founder / build-in-public");

    const icpMd = await fs.readFile(
      path.join(projectDir, ".80degrees", "vault", "01-product", "ICP.md"),
      "utf-8"
    );
    expect(icpMd).toContain("Independent specialty coffee roasters");
    expect(icpMd).toContain("Faster & simpler");

    const pricingMd = await fs.readFile(
      path.join(projectDir, ".80degrees", "vault", "01-product", "PRICING.md"),
      "utf-8"
    );
    expect(pricingMd).toContain("Freemium or free trial");

    const agentBrandMd = await fs.readFile(
      path.join(projectDir, ".agents", "brand.md"),
      "utf-8"
    );
    expect(agentBrandMd).toContain("Raw founder / build-in-public");

    const pmMd = await fs.readFile(
      path.join(projectDir, ".agents", "product-marketing.md"),
      "utf-8"
    );
    expect(pmMd).toContain("Independent specialty coffee roasters");
    expect(pmMd).toContain("First 10–20 real users & feedback");
    expect(pmMd).toContain("Faster & simpler · Built for a specific niche");
    expect(pmMd).toContain("Raw founder / build-in-public");
    expect(pmMd).toContain("Never send or stage unsolicited cold DMs");
    expect(pmMd).toContain("Freemium or free trial");
  });

  test("normalizes /tmp/agenta-pi-skills/<digest>/<slug>/SKILL.md to skills/<slug>/SKILL.md while rejecting non-workspace container /tmp paths", () => {
    const piSkillRaw =
      "/tmp/agenta-pi-skills/81bb2fdbc3093a8c7e7ef11e3eded52ac8b623b35ee9ec23bc0e7b1f99f0f0d2/run-memory/SKILL.md";
    expect(normalizeChatFilePath(piSkillRaw)).toBe("skills/run-memory/SKILL.md");
    // Historical already-stripped path also normalizes cleanly
    expect(normalizeChatFilePath(piSkillRaw.slice(1))).toBe("skills/run-memory/SKILL.md");

    const display = resolveToolDisplay("read", { path: piSkillRaw });
    expect(display.filePath).toBe("skills/run-memory/SKILL.md");
    expect(display.doneSentence).toBe("Read run-memory/SKILL.md");

    // Arbitrary container-only OS paths never strip `/` into fake workspace links
    expect(normalizeChatFilePath("/tmp/agenta-scratch-output.txt")).toBe("");
    expect(normalizeChatFilePath("/etc/hosts")).toBe("");
    const tmpDisplay = resolveToolDisplay("read", { path: "/tmp/agenta-scratch-output.txt" });
    expect(tmpDisplay.filePath).toBeNull();
  });

  test("serves built-in & custom agent skill files via /company/dashboard-artifact and returns 404 (not 400) for missing files on /file", async () => {
    const projectDir = path.join(tempRoot, "skill-reader-proj");
    await fs.mkdir(path.join(projectDir, "src"), { recursive: true });
    await fs.writeFile(path.join(projectDir, "src", "index.ts"), "export {};\n", "utf-8");
    await projectManager.saveMeta({
      name: "skill-reader-proj",
      path: projectDir,
      template: "node_react",
      status: "stopped",
      port: null,
      backend_port: null,
      pid: null,
      created_at: new Date().toISOString(),
      last_opened: new Date().toISOString(),
    });
    await fs.writeFile(
      path.join(projectDir, ".80degrees_company.json"),
      JSON.stringify({
        id: "comp_skill_reader",
        name: "Skill Reader",
        tagline: "App",
        projectName: "skill-reader-proj",
        projectPath: projectDir,
        createdAt: new Date().toISOString(),
        agents: [],
        templateAgents: ["ops"],
        agentaUrl: "http://localhost/m",
        status: "active",
        agentSpecs: {
          ops: {
            skills: [
              {
                name: "custom-roast-playbook",
                description: "Custom founder roast playbook",
                body: "# Custom Roast Playbook\nAlways target specialty cafes.",
                files: [{ path: "references/checklist.md", content: "- Verify roast date" }],
              },
            ],
          },
        },
      }),
      "utf-8"
    );

    // 1. Canonical `skills/run-memory/SKILL.md`
    const req1 = new Request(
      "http://127.0.0.1/api/projects/skill-reader-proj/company/dashboard-artifact?dept=hq&agentId=ops&path=" +
        encodeURIComponent("skills/run-memory/SKILL.md")
    );
    const res1 = await handleCompanyHttpRoutes({ req: req1, url: new URL(req1.url), ctx });
    expect(res1!.status).toBe(200);
    const body1 = (await res1!.json()) as { found: boolean; path: string; content: string };
    expect(body1.found).toBe(true);
    expect(body1.path).toBe("skills/run-memory/SKILL.md");
    expect(body1.content).toContain("run-memory");

    // 2. Historical `tmp/agenta-pi-skills/<64-hex>/run-memory/SKILL.md` from an existing chat turn
    const legacyPath =
      "tmp/agenta-pi-skills/81bb2fdbc3093a8c7e7ef11e3eded52ac8b623b35ee9ec23bc0e7b1f99f0f0d2/run-memory/SKILL.md";
    const req2 = new Request(
      "http://127.0.0.1/api/projects/skill-reader-proj/company/dashboard-artifact?dept=hq&agentId=ops&path=" +
        encodeURIComponent(legacyPath)
    );
    const res2 = await handleCompanyHttpRoutes({ req: req2, url: new URL(req2.url), ctx });
    expect(res2!.status).toBe(200);
    const body2 = (await res2!.json()) as { found: boolean; content: string };
    expect(body2.found).toBe(true);
    expect(body2.content).toContain("run-memory");

    // 3. Custom skill + bundled reference file from `agentSpecs.ops.skills[]`
    const req3 = new Request(
      "http://127.0.0.1/api/projects/skill-reader-proj/company/dashboard-artifact?dept=hq&agentId=ops&path=" +
        encodeURIComponent("skills/custom-roast-playbook/SKILL.md")
    );
    const res3 = await handleCompanyHttpRoutes({ req: req3, url: new URL(req3.url), ctx });
    expect(res3!.status).toBe(200);
    const body3 = (await res3!.json()) as { content: string };
    expect(body3.content).toContain("# Custom Roast Playbook");

    const req3Ref = new Request(
      "http://127.0.0.1/api/projects/skill-reader-proj/company/dashboard-artifact?dept=hq&agentId=ops&path=" +
        encodeURIComponent("skills/custom-roast-playbook/references/checklist.md")
    );
    const res3Ref = await handleCompanyHttpRoutes({ req: req3Ref, url: new URL(req3Ref.url), ctx });
    expect(res3Ref!.status).toBe(200);
    const body3Ref = (await res3Ref!.json()) as { content: string };
    expect(body3Ref.content).toContain("- Verify roast date");

    // 4. Missing file on GET /api/projects/:name/file returns HTTP 404 (not 400), while traversal stays 400
    const missingReq = new Request(
      "http://127.0.0.1/api/projects/skill-reader-proj/file?path=does-not-exist.md"
    );
    const missingRes = await handleGithubAndProjectsRoutes({
      req: missingReq,
      url: new URL(missingReq.url),
      ctx,
    });
    expect(missingRes!.status).toBe(404);

    const traversalReq = new Request(
      "http://127.0.0.1/api/projects/skill-reader-proj/file?path=" +
        encodeURIComponent("../../etc/passwd")
    );
    const traversalRes = await handleGithubAndProjectsRoutes({
      req: traversalReq,
      url: new URL(traversalReq.url),
      ctx,
    });
    expect(traversalRes!.status).toBe(400);
  });
});
