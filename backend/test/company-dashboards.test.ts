import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import type { Server } from "bun";
import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { companyService } from "../src/company/company-service";
import { agentaProvisioner } from "../src/company/agenta-provisioner";
import {
  buildProjectContextBundle,
  mergeCompanyContextIntoAgentsMd,
} from "../src/company/project-context";
import {
  DASHBOARD_DEPARTMENTS,
  normalizeDashboard,
  resolveDashboardDepartment,
  resolveDepartmentOwnerAgent,
} from "../src/company/dashboard-schema";

describe("Phase 1: Agenta-Native Department Dashboards", () => {
  let tempDir: string;
  let mockAgentaServer: Server | null = null;
  let savedAgentaApiUrl: string | undefined;

  // Simulated Agenta Mounts storage: `${mountId}::${filePath}` -> string content
  const mountFilesStore = new Map<string, string>();
  const workflowToMountId = new Map<string, string>();
  const putLog: Array<{ mountId: string; path: string; ifNoneMatch: string | null }> = [];

  const PROJ_ID = "11111111-2222-4333-8444-555555555555";
  const WF_OPS = "aaaaaaaa-0000-4000-8000-000000000001";
  const WF_GROWTH = "aaaaaaaa-0000-4000-8000-000000000002";
  const WF_SALES = "aaaaaaaa-0000-4000-8000-000000000003";
  const WF_SUPPORT = "aaaaaaaa-0000-4000-8000-000000000004";

  beforeEach(async () => {
    savedAgentaApiUrl = process.env.AGENTA_API_URL;
    mountFilesStore.clear();
    workflowToMountId.clear();
    putLog.length = 0;

    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-dash-test-"));
    await fs.writeFile(
      path.join(tempDir, "package.json"),
      JSON.stringify(
        {
          name: "orbit-crm",
          description: "Autonomous B2B revenue workspace",
        },
        null,
        2
      ),
      "utf-8"
    );

    mockAgentaServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url);
        const pathname = url.pathname;

        // 1. Live workflows query
        if (pathname === "/api/workflows/query" && req.method === "POST") {
          return Response.json({
            count: 4,
            workflows: [
              {
                id: WF_OPS,
                slug: "weekly-report-ops",
                name: "Chief of Staff",
                description: "Executive & Company Coordinator",
                flags: { is_chat: true },
                meta: { _ag: { template_origin: { key: "weekly-report" } } },
              },
              {
                id: WF_GROWTH,
                slug: "seo-content-agent-gr",
                name: "Growth Lead",
                description: "Acquisition & Launch Lead",
                flags: { is_chat: true },
                meta: { _ag: { template_origin: { key: "seo-content-agent" } } },
              },
              {
                id: WF_SALES,
                slug: "outbound-prospecting-sl",
                name: "Sales Lead",
                description: "Pipeline & Outbound Lead",
                flags: { is_chat: true },
                meta: { _ag: { template_origin: { key: "outbound-prospecting" } } },
              },
              {
                id: WF_SUPPORT,
                slug: "support-reply-drafter-cs",
                name: "Customer Lead",
                description: "Support & Retention Lead",
                flags: { is_chat: true },
                meta: { _ag: { template_origin: { key: "support-reply-drafter" } } },
              },
            ],
          });
        }

        // 2. Sign / resolve agent mount
        if (pathname === "/api/mounts/agents/sign" && req.method === "POST") {
          const artifactId = url.searchParams.get("artifact_id") || "unknown";
          let mountId = workflowToMountId.get(artifactId);
          if (!mountId) {
            mountId = `bbbbbbbb-0000-4000-8000-${artifactId.slice(-12)}`;
            workflowToMountId.set(artifactId, mountId);
          }
          return Response.json({
            count: 1,
            mount: { id: mountId, name: "default", slug: "agent-files" },
          });
        }

        // 3. Read or Write mount file: /api/mounts/:mountId/files
        const filesMatch = pathname.match(/^\/api\/mounts\/([^/]+)\/files$/);
        if (filesMatch) {
          const mountId = decodeURIComponent(filesMatch[1]);
          if (req.method === "GET") {
            const readPath = url.searchParams.get("read");
            if (readPath) {
              const key = `${mountId}::${readPath}`;
              if (!mountFilesStore.has(key)) {
                return Response.json({ detail: "File not found" }, { status: 404 });
              }
              const content = mountFilesStore.get(key) || "";
              return Response.json({
                path: readPath,
                content,
                etag: `"etag-${content.length}"`,
              });
            }
          }

          if (req.method === "PUT") {
            const writePath = url.searchParams.get("path") || "";
            const ifNoneMatch = req.headers.get("if-none-match");
            putLog.push({ mountId, path: writePath, ifNoneMatch });
            const key = `${mountId}::${writePath}`;
            if (ifNoneMatch === "*" && mountFilesStore.has(key)) {
              return Response.json(
                { detail: "File already exists (If-None-Match: *)" },
                { status: 412 }
              );
            }
            const rawText = await req.text();
            mountFilesStore.set(key, rawText);
            return Response.json({
              path: writePath,
              size: rawText.length,
              etag: `"etag-${rawText.length}"`,
            });
          }
        }

        return Response.json({ detail: "Not found" }, { status: 404 });
      },
    });

    process.env.AGENTA_API_URL = `http://127.0.0.1:${mockAgentaServer.port}/api`;

    await fs.writeFile(
      path.join(tempDir, ".80degrees_company.json"),
      JSON.stringify(
        {
          id: "comp_orbit",
          name: "Orbit CRM",
          projectName: "orbit-crm",
          projectPath: tempDir,
          tagline: "Autonomous B2B revenue workspace",
          status: "active",
          agentaProjectId: PROJ_ID,
          agentaApiKey: "test-agenta-key",
          agentaUrl: "http://localhost/m",
          agents: [
            {
              id: "ops",
              name: "Chief of Staff",
              role: "Executive Coordinator",
              category: "Operations",
              initials: "COS",
              color: "#1E3A8A",
              starterPrompts: [],
              workflowId: WF_OPS,
            },
            {
              id: "growth",
              name: "Growth Lead",
              role: "Acquisition Lead",
              category: "Marketing",
              initials: "GRL",
              color: "#059669",
              starterPrompts: [],
              workflowId: WF_GROWTH,
            },
            {
              id: "sales",
              name: "Sales Lead",
              role: "Pipeline Lead",
              category: "Sales",
              initials: "SLD",
              color: "#B45309",
              starterPrompts: [],
              workflowId: WF_SALES,
            },
            {
              id: "support",
              name: "Customer Lead",
              role: "Support Lead",
              category: "Support",
              initials: "CLD",
              color: "#7C3AED",
              starterPrompts: [],
              workflowId: WF_SUPPORT,
            },
          ],
        },
        null,
        2
      ),
      "utf-8"
    );
  });

  afterEach(async () => {
    if (mockAgentaServer) {
      mockAgentaServer.stop(true);
      mockAgentaServer = null;
    }
    if (savedAgentaApiUrl === undefined) {
      delete process.env.AGENTA_API_URL;
    } else {
      process.env.AGENTA_API_URL = savedAgentaApiUrl;
    }
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  test("seeds all 6 dashboards directly in company/dashboards/<dept>.json on local workspace", async () => {
    const summaries = await companyService.listDepartmentDashboards(tempDir, "orbit-crm");
    expect(summaries.length).toBe(6);
    expect(summaries.map((s) => s.department)).toEqual([...DASHBOARD_DEPARTMENTS]);

    for (const dept of DASHBOARD_DEPARTMENTS) {
      expect(fsSync.existsSync(path.join(tempDir, "company", "dashboards", `${dept}.json`))).toBe(
        true
      );
    }
    expect(putLog.length).toBe(0);
  });

  test("never overwrites agent edits in company/dashboards/ when re-seeding, and reads live agent updates + artifacts", async () => {
    await companyService.getDepartmentDashboard(tempDir, "orbit-crm", "growth");

    const agentEditedDashboard = {
      department: "growth",
      title: "Orbit Q4 ProductHunt Launch",
      updatedAt: "2026-11-21T15:30:00.000Z",
      summary: "Launch kit complete; 340 waitlist signups recorded.",
      kpis: [
        { label: "Waitlist Signups", value: "340", target: "300", trend: "+24%", status: "on_track" },
      ],
      sections: [
        {
          type: "checklist",
          title: "Launch Deliverables",
          items: [
            {
              title: "ProductHunt Launch Post",
              status: "done",
              owner: "Social Manager",
              artifactPath: "company/artifacts/growth/ph-post.md",
            },
          ],
        },
      ],
    };
    await fs.mkdir(path.join(tempDir, "company", "dashboards"), { recursive: true });
    await fs.mkdir(path.join(tempDir, "company", "artifacts", "growth"), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, "company", "dashboards", "growth.json"),
      JSON.stringify(agentEditedDashboard),
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "company", "artifacts", "growth", "ph-post.md"),
      "# Orbit CRM 2.0 on ProductHunt\n\nClose B2B deals with an autonomous revenue team.",
      "utf-8"
    );

    await agentaProvisioner.seedDepartmentDashboardsInWorkspace(
      tempDir,
      [
        { id: "ops", workflowId: WF_OPS },
        { id: "growth", workflowId: WF_GROWTH },
      ],
      "Orbit CRM",
      "Autonomous B2B revenue workspace"
    );

    const readBack = await companyService.getDepartmentDashboard(
      tempDir,
      "orbit-crm",
      "@Growth".slice(1)
    );
    expect(readBack.dashboard.title).toBe("Orbit Q4 ProductHunt Launch");
    expect(readBack.dashboard.kpis[0]?.value).toBe("340");
    expect(readBack.dashboard.sections[0]?.type).toBe("checklist");

    const artifact = await companyService.getDepartmentArtifact(
      tempDir,
      "orbit-crm",
      "growth",
      "company/artifacts/growth/ph-post.md"
    );
    expect(artifact.found).toBe(true);
    expect(artifact.content).toContain("Orbit CRM 2.0 on ProductHunt");

    const saved = await companyService.saveDepartmentDashboard(tempDir, "orbit-crm", "growth", {
      ...readBack.dashboard,
      summary: "Approved by Founder for Tuesday launch.",
    });
    expect(saved.persistedToAgenta).toBe(true);
    const rawOnDisk = JSON.parse(
      await fs.readFile(path.join(tempDir, "company", "dashboards", "growth.json"), "utf-8")
    );
    expect(rawOnDisk.summary).toBe("Approved by Founder for Tuesday launch.");
  });

  test("normalizes messy or partial LLM JSON without throwing and resolves Stage-2 dedicated leads", () => {
    expect(resolveDashboardDepartment("cos")).toBe("hq");
    expect(resolveDashboardDepartment("marketing")).toBe("growth");
    expect(resolveDashboardDepartment("lead-customer")).toBe("support");
    expect(resolveDashboardDepartment("engineering")).toBeNull();

    // Stage 2: dedicated `lead-product` workflow takes ownership over `ops` fallback
    const stage2Owner = resolveDepartmentOwnerAgent("product", [
      { id: "ops", name: "Chief of Staff", workflowId: WF_OPS },
      {
        id: "lead-product",
        name: "Product Lead",
        workflowId: "cccccccc-0000-4000-8000-000000000099",
      },
    ]);
    expect(stage2Owner?.id).toBe("lead-product");

    // Resilient normalization on malformed JSON string & partial LLM shapes
    const fallbackFromCorrupt = normalizeDashboard("sales", "{not valid json", {
      companyName: "Orbit CRM",
    });
    expect(fallbackFromCorrupt.department).toBe("sales");
    expect(fallbackFromCorrupt.kpis).toEqual([]);
    expect(fallbackFromCorrupt.sections).toEqual([]);
    const normalizedMessy = normalizeDashboard("product", {
      title: "Q4 Product Roadmap",
      kpis: [{ name: "Shipped PRDs", value: 4, status: "green" }],
      sections: [
        {
          type: "tasks",
          title: "Sprint Checklist",
          items: ["Write billing PRD", { label: "Audit onboarding UX", status: "completed" }],
        },
        {
          type: "table",
          title: "Competitor Matrix",
          columns: ["Competitor", "Price"],
          rows: [{ competitor: "LegacyCRM", price: "$99/mo" }],
        },
        {
          type: "markdown_preview",
          title: "PRD Summary",
          markdown: "## Billing v2\nSupports annual plans.",
        },
      ],
    });
    expect(normalizedMessy.kpis[0]).toEqual({
      id: "kpi-1",
      label: "Shipped PRDs",
      value: "4",
      status: "on_track",
    });
    expect(normalizedMessy.sections.length).toBe(3);
    expect(normalizedMessy.sections[0]?.type).toBe("checklist");
    if (normalizedMessy.sections[0]?.type === "checklist") {
      expect(normalizedMessy.sections[0].items[0]?.title).toBe("Write billing PRD");
      expect(normalizedMessy.sections[0].items[1]?.status).toBe("done");
    }
    if (normalizedMessy.sections[1]?.type === "table") {
      expect(normalizedMessy.sections[1].rows[0]).toEqual(["LegacyCRM", "$99/mo"]);
    }
  });

  test("injects company/dashboards/<dept>.json instructions into Chief of Staff and Department Leads", async () => {
    const bundle = await buildProjectContextBundle(tempDir, "orbit-crm", "Orbit CRM");

    const cosMd = mergeCompanyContextIntoAgentsMd(
      { id: "ops", name: "Chief of Staff" },
      bundle
    );
    expect(cosMd).toContain("company/dashboards/hq.json");

    const growthMd = mergeCompanyContextIntoAgentsMd(
      { id: "lead-growth", name: "Growth Lead" },
      bundle
    );
    expect(growthMd).toContain("company/dashboards/growth.json");
    expect(growthMd).toContain("company/artifacts/growth/");
    const qaMd = mergeCompanyContextIntoAgentsMd(
      { id: "qa", name: "Code Reviewer & QA" },
      bundle
    );
    expect(qaMd).not.toContain("Live Department Dashboard");
  });

  test("serves GET/PUT /api/projects/:name/company/dashboards and broadcasts company_dashboard_updated over WebSocket", async () => {
    const backendProc = Bun.spawn(
      ["bun", "run", path.resolve(import.meta.dir, "../src/index.ts")],
      {
        env: {
          ...process.env,
          BACKEND_PORT: "0",
          BACKEND_HOST: "127.0.0.1",
          AGENTA_API_URL: process.env.AGENTA_API_URL || "",
          PROJECTS_ROOT: path.join(tempDir, ".isolated-projects"),
        },
        stdout: "pipe",
        stderr: "pipe",
      }
    );

    let backendPort = 0;
    try {
      const reader = backendProc.stdout.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline && !backendPort) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const match = buffer.match(/80DEGREES_BACKEND_READY:port=(\d+)/);
        if (match) {
          backendPort = Number(match[1]);
          break;
        }
      }
      reader.releaseLock();
      expect(backendPort).toBeGreaterThan(0);

      // Import tempDir project into the running backend
      const impRes = await fetch(`http://127.0.0.1:${backendPort}/api/projects/import-local`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: tempDir }),
      });
      expect(impRes.status).toBe(200);
      const imported = (await impRes.json()) as { name: string };
      const projName = imported.name;

      // Connect WebSocket listener to verify live dashboard update broadcast
      const ws = new WebSocket(`ws://127.0.0.1:${backendPort}/ws`);
      const openGate = Promise.withResolvers<void>();
      const dashUpdateGate = Promise.withResolvers<Record<string, unknown>>();
      ws.onopen = () => openGate.resolve();
      ws.onerror = (e) => openGate.reject(e);
      ws.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>;
          if (parsed.type === "company_dashboard_updated") {
            dashUpdateGate.resolve(parsed);
          }
        } catch {}
      };
      await openGate.promise;
      // 1. GET /company/dashboards lists all 6 departments
      const listRes = await fetch(
        `http://127.0.0.1:${backendPort}/api/projects/${encodeURIComponent(projName)}/company/dashboards`
      );
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as {
        dashboards: Array<{ department: string }>;
      };
      expect(listBody.dashboards.length).toBe(6);

      // 2. PUT /company/dashboards/growth writes to Agenta mount + pushes WS event
      const putRes = await fetch(
        `http://127.0.0.1:${backendPort}/api/projects/${encodeURIComponent(projName)}/company/dashboards/growth`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: "Live Growth Launch Board",
            summary: "Updated over HTTP PUT and stored in Agenta mount.",
            kpis: [{ label: "Conversion Rate", value: "6.4%", status: "on_track" }],
          }),
        }
      );
      expect(putRes.status).toBe(200);
      const putBody = (await putRes.json()) as {
        persistedToAgenta: boolean;
        dashboard: { title: string };
      };
      expect(putBody.persistedToAgenta).toBe(true);
      expect(putBody.dashboard.title).toBe("Live Growth Launch Board");

      const dashEvent = await dashUpdateGate.promise;
      expect(dashEvent.department).toBe("growth");

      // 3. Invalid department returns HTTP 400
      const badRes = await fetch(
        `http://127.0.0.1:${backendPort}/api/projects/${encodeURIComponent(projName)}/company/dashboards/unknown-dept`
      );
      expect(badRes.status).toBe(400);

      ws.close();
    } finally {
      backendProc.kill();
      await backendProc.exited.catch(() => {});
    }
  }, 20_000);

  test("updates ownerAgentId dynamically when dedicated product & finance workflows are active while preserving custom edits", async () => {
    const WF_PRODUCT_NEW = "dddddddd-0000-4000-8000-000000000010";
    const WF_FINANCE_NEW = "dddddddd-0000-4000-8000-000000000011";

    await companyService.getDepartmentDashboard(tempDir, "orbit-crm", "product");
    await companyService.saveDepartmentDashboard(tempDir, "orbit-crm", "product", {
      department: "product",
      title: "Custom Product Roadmap",
      summary: "Keep these Founder PRD edits across reseeds!",
      kpis: [{ id: "k1", label: "Active PRDs", value: "7", status: "on_track" }],
      sections: [],
    });

    const reseeded = await agentaProvisioner.seedDepartmentDashboardsInWorkspace(
      tempDir,
      [
        { id: "ops", workflowId: WF_OPS },
        { id: "product", workflowId: WF_PRODUCT_NEW },
        { id: "growth", workflowId: WF_GROWTH },
        { id: "sales", workflowId: WF_SALES },
        { id: "support", workflowId: WF_SUPPORT },
        { id: "finance", workflowId: WF_FINANCE_NEW },
      ],
      "Orbit CRM",
      "Autonomous B2B revenue workspace"
    );
    expect(reseeded).toBe(5); // product.json already existed, other 5 created

    const diskRaw = JSON.parse(
      await fs.readFile(path.join(tempDir, "company", "dashboards", "product.json"), "utf-8")
    );
    expect(diskRaw.title).toBe("Custom Product Roadmap");
    expect(diskRaw.summary).toBe("Keep these Founder PRD edits across reseeds!");
  });
});
