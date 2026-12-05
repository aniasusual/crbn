import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  buildBlackboardCliScript,
  buildEngineeringCliScript,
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
    expect(paths).toContain(".tools/bin/crbn-release");
    expect(paths).toContain(".tools/bin/crbn-engineering");
    expect(paths).toContain(".tools/bin/crbn-media");
    expect(paths).toContain(".tools/bin/crbn-leads");
    expect(paths).not.toContain("company/CODEBASE_MAP.md");
    expect(paths).not.toContain("company/GIT_HISTORY.md");
    expect(paths).not.toContain(".tools/bin/crbn-project");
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

  test("resolves caller agent identity dynamically from session cwd AGENTS.md in shared .tools/bin/ scripts", async () => {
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
      const bundle = await buildProjectContextBundle(tempDir, "chairpulse", "ChairPulse");
      const sharedToolsDir = path.join(tempDir, "shared-mount-tools");
      await fs.mkdir(sharedToolsDir, { recursive: true });

      // Build ONE shared blackboard CLI and ONE shared engineering CLI with NO hardcoded agent role/id
      const bbFile = buildBlackboardCliScript(
        "chairpulse",
        mockServer.port,
        PROJ_ID,
        "ApiKey test-key"
      );
      const bbScriptPath = path.join(sharedToolsDir, "blackboard");
      await fs.writeFile(bbScriptPath, bbFile.content, { mode: 0o755 });

      const engScriptContent = buildEngineeringCliScript("chairpulse", mockServer.port);
      const engScriptPath = path.join(sharedToolsDir, "crbn-engineering");
      await fs.writeFile(engScriptPath, engScriptContent, { mode: 0o755 });

      // Session 1 cwd: Chief of Staff (ops)
      const cwdOps = path.join(tempDir, "cwd-ops");
      await fs.mkdir(cwdOps, { recursive: true });
      await fs.writeFile(
        path.join(cwdOps, "AGENTS.md"),
        mergeCompanyContextIntoAgentsMd(
          { id: "ops", workflowId: WF_OPS, name: "Chief of Staff" },
          bundle
        ),
        "utf-8"
      );

      // Session 2 cwd: Growth Lead (growth)
      const cwdGrowth = path.join(tempDir, "cwd-growth");
      await fs.mkdir(cwdGrowth, { recursive: true });
      await fs.writeFile(
        path.join(cwdGrowth, "AGENTS.md"),
        mergeCompanyContextIntoAgentsMd(
          { id: "growth", workflowId: WF_GROWTH, name: "Growth Lead" },
          bundle
        ),
        "utf-8"
      );

      // Session 3 cwd: Finance Lead (finance - not allowed to call crbn-engineering directly)
      const cwdFinance = path.join(tempDir, "cwd-finance");
      await fs.mkdir(cwdFinance, { recursive: true });
      await fs.writeFile(
        path.join(cwdFinance, "AGENTS.md"),
        mergeCompanyContextIntoAgentsMd(
          { id: "finance", workflowId: WF_FINANCE, name: "Finance Lead" },
          bundle
        ),
        "utf-8"
      );

      const cleanEnv = { ...process.env };
      delete cleanEnv.CRBN_AGENT_ROLE;
      delete cleanEnv.CRBN_AGENT_WORKFLOW_ID;
      delete cleanEnv.CRBN_AGENT_NAME;
      cleanEnv.CRBN_BACKEND_PORT = String(mockServer.port);

      const procOps = Bun.spawn(
        [bbScriptPath, "artifact-create", "research", "Ops Plan", '{"ok":true}'],
        { cwd: cwdOps, env: cleanEnv, stdout: "pipe", stderr: "pipe" }
      );
      expect(await procOps.exited).toBe(0);

      const procGrowth = Bun.spawn(
        [bbScriptPath, "artifact-create", "launch_kit", "SEO Kit", '{"seo":true}'],
        { cwd: cwdGrowth, env: cleanEnv, stdout: "pipe", stderr: "pipe" }
      );
      expect(await procGrowth.exited).toBe(0);

      expect(receivedArtifacts.length).toBe(2);
      const firstArt = receivedArtifacts[0];
      const secondArt = receivedArtifacts[1];
      expect(firstArt?.agent_id).toBe(WF_OPS);
      expect(firstArt?.data?.agent_role).toBe("ops");
      expect(firstArt?.data?.agent_name).toBe("Chief of Staff");

      expect(secondArt?.agent_id).toBe(WF_GROWTH);
      expect(secondArt?.data?.agent_role).toBe("growth");
      expect(secondArt?.data?.agent_name).toBe("Growth Lead");

      // Ops is allowed to run crbn-engineering; Finance is blocked by runtime role check
      const engOps = Bun.spawn([engScriptPath, "Add sitemap route"], {
        cwd: cwdOps,
        env: cleanEnv,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(await engOps.exited).toBe(0);
      expect(receivedDispatches.length).toBe(1);

      const engFinance = Bun.spawn([engScriptPath, "Unauthorized code edit"], {
        cwd: cwdFinance,
        env: cleanEnv,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(await engFinance.exited).toBe(1);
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
