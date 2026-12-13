import { describe, expect, test } from "bun:test";
import { COMPANY_DOMAIN_TOOL_SPECS } from "../src/company/company-tools-domain";
import {
  CRBN_WORKSPACE_BRIDGE_ENV,
  decodeCrbnWorkspaceBridgeConfig,
  encodeCrbnWorkspaceBridgeConfig,
  registerCrbnWorkspaceTools,
  resolveCrbnWorkspaceBridgeFromRequest,
} from "../../../agenta/services/runner/src/extensions/crbn-workspace-bridge";

describe("Phase 3: Dynamic Runner Tool Manifest Delivery", () => {
  test("registers brand-new crbn_* tools and read-only rules dynamically from CRBN_WORKSPACE_BRIDGE without runner code changes", async () => {
    const customDynamicSpecs = [
      ...COMPANY_DOMAIN_TOOL_SPECS,
      {
        name: "crbn_future_analytics",
        description: "Query live funnel conversion cohorts from CRBN SQLite",
        snippet: "Query live funnel conversion cohorts",
        guidelines: ["Always filter by 7d or 30d window."],
        asyncJob: false,
        readOnly: {
          field: "op",
          defaultValue: "summary",
          values: ["summary", "cohorts"],
        },
        parameters: {
          type: "object",
          properties: {
            op: { type: "string", enum: ["summary", "cohorts", "reset"] },
          },
          required: ["op"],
        },
      },
    ];

    const bridgeCfg = resolveCrbnWorkspaceBridgeFromRequest({
      harness: "pi_core",
      agentsMd: "# Growth Lead",
      permissions: { default: "allow_reads" },
      sandboxCredentials: [
        {
          binding: { kind: "environment", name: "CRBN_WORKSPACE_BRIDGE" },
          value: JSON.stringify({
            url: "http://127.0.0.1:19999/workspace-tool",
            project: "dynamic-co",
            token: "tok_dynamic_123",
            agentId: "growth",
            allowedTools: ["blackboard", "crbn_future_analytics"],
            domainToolSpecs: customDynamicSpecs,
          }),
        },
      ],
    } as never);

    expect(bridgeCfg).toBeDefined();
    expect(bridgeCfg?.domainToolSpecs?.some((s) => s.name === "crbn_future_analytics")).toBe(true);

    // Round-trip through env serialization just like pi-assets.ts -> agenta.ts
    const decoded = decodeCrbnWorkspaceBridgeConfig(
      encodeCrbnWorkspaceBridgeConfig(bridgeCfg!)
    );
    expect(decoded?.domainToolSpecs?.some((s) => s.name === "crbn_future_analytics")).toBe(true);

    const registered = new Map<
      string,
      {
        description: string;
        execute: (
          id: string,
          params: unknown
        ) => Promise<{ isError?: boolean; content: Array<{ type: string; text?: string }> }>;
      }
    >();
    const fakePi = {
      registerTool(def: { name: string; description: string; execute: never }) {
        registered.set(def.name, def as never);
      },
    };

    registerCrbnWorkspaceTools(
      fakePi as never,
      decoded!,
      { [CRBN_WORKSPACE_BRIDGE_ENV]: encodeCrbnWorkspaceBridgeConfig(decoded!) },
      () => {}
    );

    // Brand-new tool is registered even though agenta-runner has zero hardcoded knowledge of `crbn_future_analytics`!
    expect(registered.has("crbn_future_analytics")).toBe(true);

    // Dynamic `readOnly` rule blocks mutating `op: "reset"` under `allow_reads` policy before even making a network call!
    const blockedReset = await registered
      .get("crbn_future_analytics")!
      .execute("call_1", { op: "reset" });
    expect(blockedReset.isError).toBe(true);
    expect(blockedReset.content[0]?.text).toContain("Allow reads");
  });
});
