import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  BlackboardArtifactSpec,
  BlackboardTaskStatusSpec,
  getAllowedCompanyToolNamesForRole,
  isCompanyToolAllowedForRole,
} from "../src/company/company-tools-domain";
import { LocalWorkspaceExecutor } from "../src/company/local-workspace-executor";
import { companyService } from "../src/company/company-service";
import { agentaProvisioner } from "../src/company/agenta-provisioner";

describe("Slice 1 — First-Class Typed Native Bridge Tools & Canonical Domain Validation", () => {
  let tempDir: string;
  let mockServer: Server | null = null;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-slice1-tools-"));
    await fs.mkdir(path.join(tempDir, "company", "dashboards"), { recursive: true });
    await fs.mkdir(path.join(tempDir, "public"), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, "package.json"),
      JSON.stringify({
        name: "learn-arduino",
        description: "Interactive 3D Arduino simulator",
        dependencies: { "@vercel/analytics": "^1.3.0" },
      }),
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "index.html"),
      '<!doctype html><html><head><title>Learn Arduino</title><meta property="og:title" content="Learn Arduino" /><meta property="og:image" content="/og.png" /></head><body></body></html>',
      "utf-8"
    );
    await fs.writeFile(path.join(tempDir, "public", "llms.txt"), "# Learn Arduino\n", "utf-8");
    await fs.writeFile(
      path.join(tempDir, "public", "sitemap.xml"),
      "<urlset><url><loc>https://learn-arduino-red.vercel.app/</loc></url></urlset>",
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "company", "PRODUCT_TRUTH.json"),
      JSON.stringify(
        {
          product_name: "Learn Arduino",
          stage: "live",
          live_url: "https://learn-arduino-red.vercel.app",
          deployment: {
            status: "live",
            url: "https://learn-arduino-red.vercel.app",
            source: "founder",
          },
          installed_sdks: {
            has_og_tags: true,
            has_llms_txt: true,
            has_sitemap: true,
            analytics: "@vercel/analytics",
            ad_pixels: [],
          },
          release_state: {
            last_version: "v0.1.0",
            suggested_git_range: "HEAD",
          },
        },
        null,
        2
      ),
      "utf-8"
    );
  });

  afterEach(async () => {
    if (mockServer) {
      mockServer.stop(true);
      mockServer = null;
    }
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("BlackboardArtifactSpec normalizes custom LLM types (seo_strategy, spec, video) to generic + data.artifact_kind while preserving canonical types", () => {
    const seoSpec = BlackboardArtifactSpec.normalize({
      type: "seo_strategy",
      title: "Learn Arduino v0.1.0 SEO & GEO Plan",
      data: { version: "v0.1.0" },
      agentRole: "growth",
      agentName: "Growth Lead",
      agentId: "68469400-9a4b-5689-8294-361a092fcc97",
    });

    expect(seoSpec.type).toBe("generic");
    expect(seoSpec.data.artifact_kind).toBe("seo_strategy");
    expect(seoSpec.data.version).toBe("v0.1.0");
    expect(seoSpec.data.agent_role).toBe("growth");
    expect(seoSpec.data.agent_name).toBe("Growth Lead");
    expect(seoSpec.agent_id).toBe("68469400-9a4b-5689-8294-361a092fcc97");

    // Canonical type stays intact and never clobbers explicit artifact_kind
    const launchSpec = BlackboardArtifactSpec.normalize({
      type: "launch_kit",
      title: "Multi-Channel Launch Kit",
      data: { channels: ["x", "linkedin"] },
    });
    expect(launchSpec.type).toBe("launch_kit");
    expect(launchSpec.data.artifact_kind).toBeUndefined();

    // Invalid non-UUID agentId/taskId are safely omitted
    const nonUuid = BlackboardArtifactSpec.normalize({
      type: "spec",
      title: "PRD v0.2.0",
      data: {},
      agentId: "not-a-uuid",
      taskId: "bad-task-id",
    });
    expect(nonUuid.type).toBe("generic");
    expect(nonUuid.data.artifact_kind).toBe("spec");
    expect(nonUuid.agent_id).toBeUndefined();
    expect(nonUuid.task_id).toBeUndefined();
  });

  test("BlackboardTaskStatusSpec normalizes LLM aliases (todo, pending, completed) to Agenta canonical TaskStatus values", () => {
    expect(BlackboardTaskStatusSpec.normalize("todo")).toBe("backlog");
    expect(BlackboardTaskStatusSpec.normalize("open")).toBe("backlog");
    expect(BlackboardTaskStatusSpec.normalize("pending")).toBe("backlog");
    expect(BlackboardTaskStatusSpec.normalize("completed")).toBe("done");
    expect(BlackboardTaskStatusSpec.normalize("complete")).toBe("done");
    expect(BlackboardTaskStatusSpec.normalize("in_progress")).toBe("in_progress");
    expect(BlackboardTaskStatusSpec.normalize("review")).toBe("review");
    expect(BlackboardTaskStatusSpec.normalize("blocked")).toBe("blocked");
  });

  test("enforces Interface Segregation Principle (ISP) on allowed native domain tools per agent role", () => {
    expect(getAllowedCompanyToolNamesForRole("creative")).toEqual([
      "blackboard",
      "crbn_demo",
      "crbn_media",
    ]);
    expect(isCompanyToolAllowedForRole("crbn_demo", "creative")).toBe(true);
    expect(isCompanyToolAllowedForRole("crbn_leads", "creative")).toBe(false);
    expect(isCompanyToolAllowedForRole("crbn_demo", "ops")).toBe(false);
    expect(getAllowedCompanyToolNamesForRole("ops")).toEqual([
      "blackboard",
      "crbn_release",
      "crbn_engineering",
      "crbn_research",
    ]);
    expect(getAllowedCompanyToolNamesForRole("sales")).toEqual([
      "blackboard",
      "crbn_research",
      "crbn_leads",
    ]);
    expect(getAllowedCompanyToolNamesForRole("changelog")).toEqual([
      "blackboard",
      "crbn_release",
    ]);
  });

  test("proxyBlackboardRequest normalizes custom artifact types (seo_strategy, video, spec) and todo task status before calling Agenta API", async () => {
    const PROJ_ID = "01a209ab-9e59-71b2-b15d-ff313125fa9a";
    await fs.writeFile(
      path.join(tempDir, ".80degrees_company.json"),
      JSON.stringify({
        id: "comp_arduino",
        name: "Learn Arduino",
        projectName: "learn-arduino",
        projectPath: tempDir,
        agentaProjectId: PROJ_ID,
        agentaApiKey: "ag-key-1",
        agents: [],
      }),
      "utf-8"
    );

    const capturedCalls: Array<{ subPath: string; method: string; body: unknown }> = [];
    const origCallBb = agentaProvisioner.callBlackboardApi.bind(agentaProvisioner);
    const origFetchAgents = agentaProvisioner.fetchLiveProjectAgents.bind(agentaProvisioner);
    agentaProvisioner.fetchLiveProjectAgents = async () => [];
    agentaProvisioner.callBlackboardApi = async (_projId, subPath, method, body) => {
      capturedCalls.push({ subPath, method, body });
      if (subPath === "/artifacts" && method === "POST") {
        return { status: 201, data: { artifact: { id: "art-1", ...(body as object) } } };
      }
      return { status: 200, data: { task: { id: "t-1", ...(body as object) } } };
    };

    try {
      const artRes = await companyService.proxyBlackboardRequest(
        tempDir,
        "/artifacts",
        "POST",
        {
          type: "seo_strategy",
          title: "Learn Arduino SEO Plan",
          data: { path: "company/artifacts/growth/seo-plan.md" },
        }
      );
      expect(artRes.status).toBe(201);
      expect(capturedCalls[0]?.body).toEqual({
        type: "generic",
        title: "Learn Arduino SEO Plan",
        data: {
          path: "company/artifacts/growth/seo-plan.md",
          artifact_kind: "seo_strategy",
        },
      });

      await companyService.proxyBlackboardRequest(tempDir, "/tasks/task-123", "PATCH", {
        status: "todo",
      });
      expect((capturedCalls[1]?.body as Record<string, unknown>)?.status).toBe("backlog");
    } finally {
      agentaProvisioner.callBlackboardApi = origCallBb;
      agentaProvisioner.fetchLiveProjectAgents = origFetchAgents;
    }
  });

  test("executes native typed domain tools (blackboard, crbn_demo, crbn_media, crbn_research, crbn_leads) via LocalWorkspaceExecutor without shell escaping and enforces role ACLs", async () => {
    const receivedRequests: Array<{ pathname: string; method: string; body: unknown; role: string | null }> = [];

    mockServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const u = new URL(req.url);
        const role = req.headers.get("x-crbn-agent-role");
        let body: unknown = null;
        if (req.method !== "GET") {
          body = await req.json().catch(() => null);
        }
        receivedRequests.push({ pathname: u.pathname, method: req.method, body, role });

        if (u.pathname.endsWith("/company/blackboard/artifacts") && req.method === "POST") {
          const payload = body as Record<string, unknown>;
          // Enforce strict Agenta enum on the mock server to prove normalization happens!
          const allowed = [
            "bug_reproduction",
            "live_url",
            "launch_kit",
            "research",
            "git_milestone",
            "generic",
          ];
          if (!allowed.includes(String(payload.type))) {
            return Response.json({ detail: "Invalid enum type" }, { status: 422 });
          }
          return Response.json({ artifact: { id: "art-99", ...payload } }, { status: 201 });
        }

        if (u.pathname.endsWith("/company/media/inspect") && req.method === "POST") {
          return Response.json({
            success: true,
            route: (body as Record<string, unknown>)?.route || "/",
            screenshotPath: "company/artifacts/growth/inspect-home.png",
          });
        }

        if (u.pathname.endsWith("/company/media/demo") && req.method === "POST") {
          return Response.json(
            { detail: "Playwright Chromium failed to launch on host: missing display" },
            { status: 500 }
          );
        }

        if (u.pathname === "/api/media-proxy" && req.method === "POST") {
          return new Response(new Uint8Array([0x49, 0x44, 0x33, 0x04]), {
            status: 200,
            headers: {
              "Content-Type": "audio/mpeg",
              "x-crbn-media-model": "gemini-tts",
            },
          });
        }

        if (u.pathname.endsWith("/company/leads") && req.method === "POST") {
          return Response.json({ count: 1, leads: [{ company: "Arduino Club", domain: "arduino.cc" }] });
        }

        return Response.json({ ok: true });
      },
    });

    await fs.writeFile(
      path.join(tempDir, ".80degrees_company.json"),
      JSON.stringify({
        id: "comp_arduino",
        name: "Learn Arduino",
        projectName: "learn-arduino",
        agentaProjectId: "01a209ab-9e59-71b2-b15d-ff313125fa9a",
        agentaApiKey: "ag-key-test",
        agents: [
          {
            id: "growth",
            name: "Growth, SEO & Ads Lead",
            workflowId: "68469400-9a4b-5689-8294-361a092fcc97",
          },
          {
            id: "creative",
            name: "Demo Video & Ad Creative Producer",
            workflowId: "01a209ab-b094-7083-8921-62d6e4d3f69d",
          },
        ],
      }),
      "utf-8"
    );

    const executor = new LocalWorkspaceExecutor({
      projectPath: tempDir,
      projectName: "learn-arduino",
      backendBaseUrl: `http://127.0.0.1:${mockServer.port}`,
    });

    // 1. Native `blackboard` tool handles apostrophes, quotes & custom `seo_strategy` type without HTTP 422!
    const bbArt = await executor.execute({
      tool: "blackboard",
      input: {
        action: "artifact_create",
        type: "seo_strategy",
        title: "Director's Treatment & \"Zero-Slop\" SEO Plan",
        data: {
          seo_plan_path: "company/artifacts/growth/seo-plan.md",
          notes: "Contains 'single' and \"double\" quotes safely",
        },
      },
      actorAgentId: "growth",
    });
    expect(bbArt.ok).toBe(true);
    const parsedArt = JSON.parse(bbArt.content[0]?.type === "text" ? bbArt.content[0].text : "{}");
    expect(parsedArt.artifact.type).toBe("generic");
    expect(parsedArt.artifact.data.artifact_kind).toBe("seo_strategy");
    expect(parsedArt.artifact.data.agent_role).toBe("growth");
    expect(parsedArt.artifact.agent_id).toBe("68469400-9a4b-5689-8294-361a092fcc97");

    // 2. Native `crbn_demo` inspect works for `creative`, while `ops` is cleanly denied by role ACL
    const demoInspect = await executor.execute({
      tool: "crbn_demo",
      input: { op: "inspect", route: "/lessons" },
      actorAgentId: "creative",
    });
    expect(demoInspect.ok).toBe(true);
    expect(JSON.parse(demoInspect.content[0]?.type === "text" ? demoInspect.content[0].text : "{}").route).toBe(
      "/lessons"
    );

    const opsDeniedDemo = await executor.execute({
      tool: "crbn_demo",
      input: { op: "inspect", route: "/" },
      actorAgentId: "ops",
    });
    expect(opsDeniedDemo.ok).toBe(false);
    expect(opsDeniedDemo.content[0]?.type === "text" ? opsDeniedDemo.content[0].text : "").toContain(
      "not permitted"
    );

    // 3. Native `crbn_demo` surfaces REAL backend HTTP 500 details instead of swallowing them!
    const demoRecordFail = await executor.execute({
      tool: "crbn_demo",
      input: { op: "record", route: "/", out: "company/artifacts/growth/out.mp4" },
      actorAgentId: "creative",
    });
    expect(demoRecordFail.ok).toBe(false);
    expect(
      demoRecordFail.content[0]?.type === "text" ? demoRecordFail.content[0].text : ""
    ).toContain("Playwright Chromium failed to launch on host");

    // 4. Native `crbn_media` tts writes binary audio directly to workspace without spawning bash
    const ttsRes = await executor.execute({
      tool: "crbn_media",
      input: {
        op: "tts",
        spec: { text: "Make electricity visible in 3D.", voice: "Kore" },
        out: "company/artifacts/growth/vo-test.mp3",
      },
      actorAgentId: "creative",
    });
    expect(ttsRes.ok).toBe(true);
    const writtenAudio = await fs.readFile(
      path.join(tempDir, "company", "artifacts", "growth", "vo-test.mp3")
    );
    expect(writtenAudio.byteLength).toBe(4);

    // 5. Native `crbn_research` seo_audit evaluates PRODUCT_TRUTH.json directly
    const seoAudit = await executor.execute({
      tool: "crbn_research",
      input: { source: "seo_audit" },
      actorAgentId: "growth",
    });
    expect(seoAudit.ok).toBe(true);
    expect(JSON.parse(seoAudit.content[0]?.type === "text" ? seoAudit.content[0].text : "{}").score).toBe(80);

    // 6. `read` on `.tools/bin/crbn-demo` returns clean usage reference (`ok: true`) instead of failing with Access denied!
    const readDemoCli = await executor.execute({
      tool: "read",
      input: { path: ".tools/bin/crbn-demo", limit: 200, offset: 1 },
      actorAgentId: "creative",
    });
    expect(readDemoCli.ok).toBe(true);
    const readDemoText = readDemoCli.content[0]?.type === "text" ? readDemoCli.content[0].text : "";
    expect(readDemoText).toContain("crbn_demo");
    expect(readDemoText).not.toContain("crbnlocal_");

    // 7. `--help` on `.tools/bin/crbn-demo` succeeds (exit 0) even when invoked by `ops`!
    const opsHelp = await executor.execute({
      tool: "bash",
      input: { command: ".tools/bin/crbn-demo --help" },
      actorAgentId: "ops",
    });
    expect(opsHelp.ok).toBe(true);
    expect(opsHelp.content[0]?.type === "text" ? opsHelp.content[0].text : "").toContain("Usage:");
  });
});
