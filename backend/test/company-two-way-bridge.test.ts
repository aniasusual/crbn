import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import { companyService } from "../src/company/company-service";
import { createCompanyBridgeExtension } from "../src/company/company-extension";
import {
  buildProjectContextBundle,
  mergeCompanyContextIntoAgentsMd,
} from "../src/company/project-context";
import { parseLeadingDepartmentMention } from "../../frontend/src/lib/company-mention-router.js";
import type { ExtensionAPI } from "../../pi-harness/packages/coding-agent/src/index";

describe("Phase 3: CompanyChatPanel @Mention Router & Two-Way COS <-> Engineering Bridge", () => {
  let tempDir: string;
  const uiEvents: Array<Record<string, unknown>> = [];
  const dispatchedEngineeringPrompts: Array<{
    projectName: string;
    promptText: string;
    taskId?: string;
  }> = [];

  beforeEach(async () => {
    uiEvents.length = 0;
    dispatchedEngineeringPrompts.length = 0;

    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-bridge-test-"));
    await fs.writeFile(
      path.join(tempDir, "package.json"),
      JSON.stringify(
        {
          name: "orbit-crm",
          description: "Autonomous B2B revenue platform",
        },
        null,
        2
      ),
      "utf-8"
    );

    await fs.writeFile(
      path.join(tempDir, ".80degrees_company.json"),
      JSON.stringify(
        {
          id: "comp_1",
          name: "Orbit CRM",
          projectName: "orbit-crm",
          projectPath: tempDir,
          tagline: "Autonomous B2B revenue platform",
          status: "active",
          agentaProjectId: "11111111-2222-4333-8444-555555555555",
          agentaApiKey: "test-key",
          agentaUrl: "http://localhost/m",
          agents: [
            {
              id: "ops",
              name: "Chief of Staff",
              role: "Executive Coordinator",
              category: "Operations",
              initials: "COS",
              color: "#2563EB",
              starterPrompts: [],
              workflowId: "aaaaaaaa-0000-4000-8000-000000000001",
            },
          ],
        },
        null,
        2
      ),
      "utf-8"
    );

    companyService.bindUiBroadcaster((ev) => {
      uiEvents.push(ev);
    });
    companyService.bindEngineeringDispatcher(async (params) => {
      dispatchedEngineeringPrompts.push({
        projectName: params.projectName,
        promptText: params.promptText,
        taskId: params.taskId,
      });
      return { dispatched: true, queued: false };
    });
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  test("parses leading @Department mentions accurately for CompanyChatPanel routing", () => {
    expect(parseLeadingDepartmentMention("Summarize company OKRs")).toEqual({
      targetDept: null,
      cleanText: "Summarize company OKRs",
    });

    expect(
      parseLeadingDepartmentMention("@Growth draft our ProductHunt launch kit")
    ).toEqual({
      targetDept: "growth",
      cleanText: "draft our ProductHunt launch kit",
    });

    expect(
      parseLeadingDepartmentMention("@Engineering add annual billing toggle")
    ).toEqual({
      targetDept: "engineering",
      cleanText: "add annual billing toggle",
    });

    expect(parseLeadingDepartmentMention("@cos review Q4 burn")).toEqual({
      targetDept: "hq",
      cleanText: "review Q4 burn",
    });

    expect(parseLeadingDepartmentMention("@Customer check open tickets")).toEqual({
      targetDept: "support",
      cleanText: "check open tickets",
    });
  });

  test("registers notify_chief_of_staff on pi-harness and wakes Chief of Staff on milestone", async () => {
    let registeredTool: {
      name: string;
      execute: (id: string, params: unknown) => Promise<{ content: Array<{ type: string; text: string }> }>;
    } | null = null;

    const chainableSchema = () => {
      const node = {
        optional: () => node,
        default: () => node,
        describe: () => node,
      };
      return node;
    };
    const fakePi = {
      zod: {
        string: chainableSchema,
        number: chainableSchema,
        enum: chainableSchema,
        array: chainableSchema,
        object: (shape: unknown) => ({ shape, ...chainableSchema() }),
      },
      registerTool(toolDef: unknown) {
        registeredTool = toolDef as typeof registeredTool;
      },
    } as unknown as ExtensionAPI;

    const factory = createCompanyBridgeExtension({
      getProjectPath: () => tempDir,
    });
    await factory(fakePi);

    expect(registeredTool).not.toBeNull();
    expect(registeredTool!.name).toBe("notify_chief_of_staff");

    const result = await registeredTool!.execute("call_1", {
      event: "feature_shipped",
      summary: "Shipped Stripe Pro ($29) and Team ($99) pricing page",
      changed_files: ["src/components/Pricing.tsx"],
      affected_departments: ["growth", "sales"],
    });

    expect(result.content[0]?.text).toContain("Notified Chief of Staff");

    // Verify UI events emitted for live Apple OS Dock status & CompanyChatPanel bridge notice
    expect(
      uiEvents.some(
        (e) =>
          e.type === "company_agent_status" &&
          e.department === "hq" &&
          e.status === "running"
      )
    ).toBe(true);

    const cosNotice = uiEvents.find((e) => e.type === "cos_notified_from_engineering");
    expect(cosNotice).toBeDefined();
    expect(cosNotice?.summary).toContain("Stripe Pro");
    expect(cosNotice?.affectedDepartments).toEqual(["growth", "sales"]);
  });

  test("dispatches coding tasks from Chief of Staff to local Engineering (pi-harness) with closed-loop callback instruction", async () => {
    const res = await companyService.dispatchTaskToEngineering({
      projectPath: tempDir,
      projectName: "orbit-crm",
      promptText: "Implement referral invite banner on dashboard",
      taskId: "99999999-0000-4000-8000-000000000042",
    });

    expect(res.dispatched).toBe(true);
    expect(dispatchedEngineeringPrompts.length).toBe(1);
    expect(dispatchedEngineeringPrompts[0]?.projectName).toBe("orbit-crm");
    expect(dispatchedEngineeringPrompts[0]?.promptText).toContain(
      "Implement referral invite banner on dashboard"
    );
    expect(dispatchedEngineeringPrompts[0]?.promptText).toContain(
      "notify_chief_of_staff"
    );
    expect(dispatchedEngineeringPrompts[0]?.promptText).toContain(
      "99999999-0000-4000-8000-000000000042"
    );

    const uiDispatchEvent = uiEvents.find(
      (e) => e.type === "engineering_task_dispatched"
    );
    expect(uiDispatchEvent).toBeDefined();
    expect(uiDispatchEvent?.prompt).toBe(
      "Implement referral invite banner on dashboard"
    );
  });

  test("mounts .tools/bin/crbn-engineering and documents it in Chief of Staff AGENTS.md", async () => {
    const bundle = await buildProjectContextBundle(tempDir, "orbit-crm", "Orbit CRM");
    const engCli = bundle.mountFiles.find(
      (f) => f.path === ".tools/bin/crbn-engineering"
    );
    expect(engCli).toBeDefined();
    expect(engCli?.content).toContain("/company/dispatch-engineering");

    const cosMd = mergeCompanyContextIntoAgentsMd(
      { id: "ops", name: "Chief of Staff" },
      bundle
    );
    expect(cosMd).toContain(".tools/bin/crbn-engineering");
    expect(cosMd).toContain("notify_chief_of_staff");
  });
});
