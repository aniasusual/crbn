import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { LocalWorkspaceExecutor } from "../src/company/local-workspace-executor";
import {
  buildProjectContextBundle,
  isGeneratedSystemMountPath,
  mergeCompanyContextIntoAgentsMd,
} from "../src/company/project-context";
import { agentaProvisioner } from "../src/company/agenta-provisioner";
import { companyService } from "../src/company/company-service";

interface RecordedArtifactPayload {
  agent_id?: string;
  data?: {
    agent_role?: string;
    agent_name?: string;
  };
}

describe("Phase 2: Shared Project Mount Layout & Single-Pass Provisioning", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-phase2-shared-mount-"));
    await fs.mkdir(path.join(tempDir, "src"), { recursive: true });
    await fs.mkdir(path.join(tempDir, "public"), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, "package.json"),
      JSON.stringify({ name: "chairpulse", dependencies: { react: "^19.0.0", vite: "^6.0.0" } }),
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "index.html"),
      "<!doctype html><html><head><title>ChairPulse</title></head><body></body></html>",
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "src", "App.tsx"),
      "export default function App() { return <h1>ChairPulse</h1>; }\n",
      "utf-8"
    );
    await fs.writeFile(path.join(tempDir, "public", "sitemap.xml"), "<urlset />\n", "utf-8");
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("emits unified workspace layout and classifies generated vs writable paths", async () => {
    const bundle = await buildProjectContextBundle(tempDir, "chairpulse", "ChairPulse");
    const paths = bundle.mountFiles.map((f) => f.path);

    expect(paths).toContain("company/PRODUCT_TRUTH.json");
    expect(paths).toContain("company/COMPANY.md");
    expect(paths).not.toContain("company/CODEBASE_MAP.md");
    expect(paths).not.toContain("company/GIT_HISTORY.md");
    expect(paths.some((p) => p.startsWith(".tools/bin/"))).toBe(false);
    expect(isGeneratedSystemMountPath("company/PRODUCT_TRUTH.json")).toBe(true);
    expect(isGeneratedSystemMountPath("company/COMPANY.md")).toBe(true);
    expect(isGeneratedSystemMountPath("company/CODEBASE_MAP.md")).toBe(true);
    expect(isGeneratedSystemMountPath("company/GIT_HISTORY.md")).toBe(true);
    expect(isGeneratedSystemMountPath(".tools/bin/blackboard")).toBe(true);
    expect(isGeneratedSystemMountPath("company/screenshots/desktop-home.png")).toBe(true);

    expect(isGeneratedSystemMountPath("src/App.tsx")).toBe(false);
    expect(isGeneratedSystemMountPath("public/sitemap.xml")).toBe(false);
    expect(isGeneratedSystemMountPath("company/dashboards/growth.json")).toBe(false);
    expect(isGeneratedSystemMountPath("company/artifacts/growth/seo-audit.md")).toBe(false);
    expect(isGeneratedSystemMountPath("01-product/PRICING.md")).toBe(false);
  });

  test("resolves caller agent identity and enforces role ACLs across structured domain tools via LocalWorkspaceExecutor", async () => {
    const PROJ_ID = "11111111-1111-4111-8111-111111111111";
    const WF_OPS = "aaaaaaaa-0000-4000-8000-000000000001";
    const WF_GROWTH = "aaaaaaaa-0000-4000-8000-000000000002";
    const WF_FINANCE = "aaaaaaaa-0000-4000-8000-000000000003";

    const receivedArtifacts: RecordedArtifactPayload[] = [];
    const receivedDispatches: Array<{ prompt?: string }> = [];

    const mockServer = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname.endsWith("/company/blackboard/artifacts") && req.method === "POST") {
          const body = (await req.json()) as RecordedArtifactPayload;
          receivedArtifacts.push(body);
          return Response.json({ id: "art-1", ...body });
        }
        if (url.pathname.endsWith("/company/dispatch-engineering") && req.method === "POST") {
          const body = (await req.json()) as { prompt?: string };
          receivedDispatches.push(body);
          return Response.json({ dispatched: true });
        }
        return new Response("Not found", { status: 404 });
      },
    });

    try {
      await fs.writeFile(
        path.join(tempDir, ".80degrees_company.json"),
        JSON.stringify({
          agentaProjectId: PROJ_ID,
          agents: [
            { id: "ops", name: "Chief of Staff", workflowId: WF_OPS },
            { id: "growth", name: "Growth Lead", workflowId: WF_GROWTH },
            { id: "finance", name: "Finance Lead", workflowId: WF_FINANCE },
          ],
        }),
        "utf-8"
      );

      const executor = new LocalWorkspaceExecutor({
        projectPath: tempDir,
        projectName: "chairpulse",
        backendBaseUrl: `http://127.0.0.1:${mockServer.port}`,
      });

      const opsArt = await executor.execute({
        tool: "blackboard",
        input: { action: "artifact_create", type: "research", title: "Ops Plan", data: { ok: true } },
        actorAgentId: "ops",
      });
      expect(opsArt.ok).toBe(true);

      const growthArt = await executor.execute({
        tool: "blackboard",
        input: { action: "artifact_create", type: "launch_kit", title: "SEO Kit", data: { seo: true } },
        actorAgentId: "growth",
      });
      expect(growthArt.ok).toBe(true);

      expect(receivedArtifacts.length).toBe(2);
      expect(receivedArtifacts[0]?.agent_id).toBe(WF_OPS);
      expect(receivedArtifacts[0]?.data?.agent_role).toBe("ops");
      expect(receivedArtifacts[0]?.data?.agent_name).toBe("Chief of Staff");
      expect(receivedArtifacts[1]?.agent_id).toBe(WF_GROWTH);
      expect(receivedArtifacts[1]?.data?.agent_role).toBe("growth");
      expect(receivedArtifacts[1]?.data?.agent_name).toBe("Growth Lead");

      const engOps = await executor.execute({
        tool: "crbn_engineering",
        input: { prompt: "Add sitemap route" },
        actorAgentId: "ops",
      });
      expect(engOps.ok).toBe(true);
      expect(receivedDispatches.length).toBe(1);

      const engFinance = await executor.execute({
        tool: "crbn_engineering",
        input: { prompt: "Unauthorized code edit" },
        actorAgentId: "finance",
      });
      expect(engFinance.ok).toBe(false);
      expect(receivedDispatches.length).toBe(1);
    } finally {
      mockServer.stop(true);
    }
  });

  test("seeds all 6 dashboards once into company/dashboards/ with create-only wx semantics", async () => {
    const roster = [
      { id: "ops", workflowId: "bbbbbbbb-0000-4000-8000-000000000001", department: "hq" },
      { id: "product", workflowId: "bbbbbbbb-0000-4000-8000-000000000002", department: "product" },
      { id: "growth", workflowId: "bbbbbbbb-0000-4000-8000-000000000003", department: "growth" },
      { id: "sales", workflowId: "bbbbbbbb-0000-4000-8000-000000000008", department: "sales" },
      { id: "support", workflowId: "bbbbbbbb-0000-4000-8000-000000000009", department: "support" },
      { id: "finance", workflowId: "bbbbbbbb-0000-4000-8000-000000000010", department: "finance" },
    ];
    const bundle = await buildProjectContextBundle(tempDir, "chairpulse", "ChairPulse");
    const firstSeeded = await agentaProvisioner.seedDepartmentDashboardsInWorkspace(
      tempDir,
      roster,
      "ChairPulse",
      bundle.description
    );
    expect(firstSeeded).toBe(6);

    const secondSeeded = await agentaProvisioner.seedDepartmentDashboardsInWorkspace(
      tempDir,
      roster,
      "ChairPulse",
      bundle.description
    );
    expect(secondSeeded).toBe(0);
  });

  test("shares files across agents in local fallback proxyMountsRequest", async () => {
    const writeRes = await companyService.proxyMountsRequest(
      tempDir,
      "chairpulse",
      "/mount-agent-growth/files?path=agent-files/seo/keywords.md",
      "PUT",
      { content: "# Target Keywords\n- dental sms reminder\n" }
    );
    expect(writeRes.status).toBe(200);

    const readByCopywriter = await companyService.proxyMountsRequest(
      tempDir,
      "chairpulse",
      "/mount-agent-copywriter/files/download?path=agent-files/seo/keywords.md",
      "GET"
    );
    expect(readByCopywriter.status).toBe(200);
    const rawData = readByCopywriter.data;
    const readContent =
      rawData && typeof rawData === "object" && "content" in rawData && typeof rawData.content === "string"
        ? rawData.content
        : "";
    expect(readContent).toContain("dental sms reminder");
  });
});
