import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { startCrbnGatewayServer } from "../../gateway/src/server";
import { getCompanyAgentSpec } from "../src/company/company-agent-spec-service";
import { CompanyService } from "../src/company/company-service";
import {
  isCompanyTestIsolationEnabled,
  setCompanyTestIsolation,
} from "../src/company/company-runtime-config";
import {
  signWorkspaceAgentIdentity,
  verifyRemoteWorkspaceActor,
} from "../src/company/workspace-identity-auth";
import { WorkspaceTunnelManager } from "../src/company/workspace-tunnel-client";

describe("Phase 2: Remote Tunnel Identity Security & Zero Revision Churn", () => {
  let tmpDir: string;
  let savedIsolation = true;

  beforeEach(async () => {
    savedIsolation = isCompanyTestIsolationEnabled();
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-phase2-test-"));
  });

  afterEach(async () => {
    setCompanyTestIsolation(savedIsolation);
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  });

  test("blocks privileged local roles (founder, engineering, admin, human) on remote bridge even with valid HMAC key", () => {
    for (const forbiddenRole of [
      "founder",
      "Founder",
      "engineering",
      "engineering-9f3a1b",
      "admin",
      "human",
    ]) {
      const attemptedSig = signWorkspaceAgentIdentity({
        project: "roast-saas",
        role: forbiddenRole,
      });
      const verdict = verifyRemoteWorkspaceActor({
        expectedProject: "roast-saas",
        requestedProject: "roast-saas",
        actorAgentId: forbiddenRole,
        agentSig: attemptedSig,
      });
      expect(verdict.allowed).toBe(false);
      expect(verdict.reason).toContain("privileged local role");
    }
  });

  test("accepts valid HMAC agentSig and rejects role spoofing (sales -> finance) and cross-project replay", () => {
    const salesSig = signWorkspaceAgentIdentity({
      project: "roast-saas",
      role: "sales-1xwwah",
    });

    // 1. Valid signature for `sales` (with or without workflow slug suffix) passes and canonicalizes to `sales`
    const validSales = verifyRemoteWorkspaceActor({
      expectedProject: "roast-saas",
      requestedProject: "roast-saas",
      actorAgentId: "sales-1xwwah",
      agentSig: salesSig,
      requireSignature: true,
    });
    expect(validSales.allowed).toBe(true);
    expect(validSales.canonicalRole).toBe("sales");

    // 2. Replaying `sales` signature while claiming `finance` or `ops` is rejected
    const spoofFinance = verifyRemoteWorkspaceActor({
      expectedProject: "roast-saas",
      requestedProject: "roast-saas",
      actorAgentId: "finance",
      agentSig: salesSig,
    });
    expect(spoofFinance.allowed).toBe(false);
    expect(spoofFinance.reason).toContain("invalid or forged agent identity signature");

    // 3. Replaying `sales` signature against a different project is rejected
    const crossProject = verifyRemoteWorkspaceActor({
      expectedProject: "other-project",
      requestedProject: "other-project",
      actorAgentId: "sales",
      agentSig: salesSig,
    });
    expect(crossProject.allowed).toBe(false);
  });

  test("live WebSocket tunnel blocks remote spoofing of engineering write access and forged role signatures", async () => {
    const projDir = path.join(tmpDir, "secure-app");
    await fs.mkdir(path.join(projDir, "src"), { recursive: true });
    await fs.mkdir(path.join(projDir, "company", "dashboards"), { recursive: true });
    await fs.writeFile(path.join(projDir, "src", "App.jsx"), "export default 'safe';", "utf-8");

    const gw = await startCrbnGatewayServer({
      port: 0,
      host: "127.0.0.1",
      adminKey: "test-gw-admin",
      dataDir: path.join(tmpDir, "gw-data"),
    });

    const tunnelMgr = new WorkspaceTunnelManager();
    try {
      const syncRes = await fetch(`${gw.url}/admin/tenants/tenant-sec/sync`, {
        method: "POST",
        headers: {
          Authorization: "Bearer test-gw-admin",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ credentials: [] }),
      });
      const { bearerToken } = (await syncRes.json()) as { bearerToken: string };

      const connected = await tunnelMgr.ensureConnected({
        gatewayBaseUrl: gw.url,
        bearerToken,
        projectPath: projDir,
        projectName: "secure-app",
      });
      expect(connected).toBe(true);

      // Attempt 1: Remote caller tries to claim `agentId: "engineering"` to overwrite `src/App.jsx`
      const spoofEngRes = await fetch(`${gw.url}/v1/workspace-tool`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          project: "secure-app",
          agentId: "engineering",
          tool: "write",
          input: { path: "src/App.jsx", content: "HACKED" },
        }),
      });
      const spoofEngBody = (await spoofEngRes.json()) as { ok: boolean; isError?: boolean; error?: string };
      expect(spoofEngBody.ok).toBe(false);
      expect(spoofEngBody.isError).toBe(true);
      expect(spoofEngBody.error).toContain("privileged local role");
      expect(await fs.readFile(path.join(projDir, "src", "App.jsx"), "utf-8")).toBe(
        "export default 'safe';"
      );

      // Attempt 2: Remote caller sends `support` sig while claiming `ops` to overwrite `hq.json`
      const supportSig = signWorkspaceAgentIdentity({ project: "secure-app", role: "support" });
      const spoofOpsRes = await fetch(`${gw.url}/v1/workspace-tool`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          project: "secure-app",
          agentId: "ops",
          agentSig: supportSig,
          tool: "write",
          input: {
            path: "company/dashboards/hq.json",
            content: JSON.stringify({ summary: "Forged HQ" }),
          },
        }),
      });
      const spoofOpsBody = (await spoofOpsRes.json()) as { ok: boolean; error?: string };
      expect(spoofOpsBody.ok).toBe(false);
      expect(spoofOpsBody.error).toContain("invalid or forged agent identity signature");

      // Attempt 3: Legitimate signed `ops` call writes `company/dashboards/hq.json` cleanly
      const opsSig = signWorkspaceAgentIdentity({ project: "secure-app", role: "ops" });
      const legitOpsRes = await fetch(`${gw.url}/v1/workspace-tool`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          project: "secure-app",
          agentId: "ops",
          agentSig: opsSig,
          tool: "write",
          input: {
            path: "company/dashboards/hq.json",
            content: JSON.stringify({ summary: "Verified HQ update", kpis: [], sections: [] }),
          },
        }),
      });
      const legitOpsBody = (await legitOpsRes.json()) as { ok: boolean };
      expect(legitOpsBody.ok).toBe(true);
    } finally {
      tunnelMgr.closeAll();
      gw.stop();
    }
  });

  test("syncCompanyContext updates local PRODUCT_TRUTH.json & COMPANY.md with ZERO Agenta workflow_revisions commits", async () => {
    setCompanyTestIsolation(false);
    let revisionCommitCalls = 0;
    const mockAgenta = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname.includes("/workflows/revisions/commit")) {
          revisionCommitCalls += 1;
        }
        if (u.pathname.includes("/artifacts")) {
          return Response.json({ artifacts: [] });
        }
        return Response.json({ ok: true });
      },
    });

    const savedApiUrl = process.env.AGENTA_API_URL;
    process.env.AGENTA_API_URL = `http://127.0.0.1:${mockAgenta.port}/api`;
    try {
      const projDir = path.join(tmpDir, "warm-sync-app");
      await fs.mkdir(path.join(projDir, "src"), { recursive: true });
      await fs.writeFile(
        path.join(projDir, "package.json"),
        JSON.stringify({ name: "warm-sync-app", dependencies: { react: "^19.0.0" } }),
        "utf-8"
      );
      await fs.writeFile(
        path.join(projDir, "src", "App.jsx"),
        "export default function App(){return <h1>Pricing $29/mo</h1>;}",
        "utf-8"
      );
      execSync(
        'git init && git config user.email "t@t.dev" && git config user.name "T" && git add -A && git commit -m "feat: add pricing"',
        { cwd: projDir }
      );
      await fs.writeFile(
        path.join(projDir, ".80degrees_company.json"),
        JSON.stringify({
          id: "comp_warm",
          name: "WarmSyncApp",
          agentaProjectId: "019d61d8-b45d-76e3-b97d-63c3da299271",
          agentaApiKey: "warm-key-123",
          seeded: true,
          status: "active",
          agents: [
            {
              id: "ops",
              name: "Chief of Staff",
              workflowId: "019d61d8-b45d-76e3-b97d-000000000001",
            },
          ],
        }),
        "utf-8"
      );

      const svc = new CompanyService();
      const bundle = await svc.syncCompanyContext(projDir, "warm-sync-app");
      expect(bundle).not.toBeNull();
      expect(revisionCommitCalls).toBe(0);

      const truthRaw = await fs.readFile(
        path.join(projDir, "company", "PRODUCT_TRUTH.json"),
        "utf-8"
      );
      expect(truthRaw).toContain("WarmSyncApp");
    } finally {
      if (savedApiUrl === undefined) {
        delete process.env.AGENTA_API_URL;
      } else {
        process.env.AGENTA_API_URL = savedApiUrl;
      }
      mockAgenta.stop(true);
    }
  });
  test("getCompanyAgentSpec surfaces newer agent-committed workflow_revision from Agenta over stale .80degrees_company.json savedSpec", async () => {
    setCompanyTestIsolation(false);
    const salesWfId = "019d61d8-b45d-76e3-b97d-000000000099";
    const mockAgenta = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname.includes("/workflows/revisions/query")) {
          return Response.json({
            workflow_revisions: [
              {
                id: "019d7777-0000-7000-8000-000000000002",
                workflow_id: salesWfId,
                workflow_variant_id: "019d61d8-b45d-76e3-b97d-000000000088",
                data: {
                  parameters: {
                    agent: {
                      instructions: {
                        agents_md:
                          "# Sales Lead\n\n## Memory\n- Confirmed: Never offer discounts above 15%.",
                      },
                      tools: [
                        { type: "agenta_tools", tools: { get_current_session: "allow" } },
                        {
                          type: "gateway_connection",
                          connection: {
                            provider: "composio",
                            integration: "hubspot",
                            slug: "hubspot-self-wired",
                          },
                          policy: { permissions: { default: "allow", tools: {} } },
                        },
                      ],
                      skills: [
                        {
                          name: "b2b-qualification",
                          description: "Qualify inbound B2B leads",
                          body: "# B2B Qualification\nCheck team size and timeline.",
                        },
                      ],
                      mcps: [],
                      runner: { kind: "sidecar", permissions: { default: "allow_reads" } },
                    },
                  },
                },
              },
            ],
          });
        }
        return Response.json({});
      },
    });

    const savedApiUrl = process.env.AGENTA_API_URL;
    process.env.AGENTA_API_URL = `http://127.0.0.1:${mockAgenta.port}/api`;
    try {
      const projDir = path.join(tmpDir, "self-commit-app");
      await fs.mkdir(projDir, { recursive: true });
      await fs.writeFile(
        path.join(projDir, ".80degrees_company.json"),
        JSON.stringify({
          name: "SelfCommitCo",
          agentaProjectId: "019d61d8-b45d-76e3-b97d-63c3da299271",
          agentaApiKey: "live-key-abc",
          agents: [{ id: "sales", name: "Sales Lead", workflowId: salesWfId }],
          agentSpecs: {
            sales: {
              syncedRevisionId: "019d7777-0000-7000-8000-000000000001",
              agentsMd: "# Old Stale Sales Prompt",
              tools: [{ type: "agenta_tools", tools: { get_current_session: "allow" } }],
              skills: [],
              permissionPolicy: "allow",
            },
          },
        }),
        "utf-8"
      );

      const spec = await getCompanyAgentSpec({
        projectPath: projDir,
        projectName: "self-commit-app",
        agentId: "sales",
      });

      expect(spec.workflowRevisionId).toBe("019d7777-0000-7000-8000-000000000002");
      expect(String(spec.agentsMd)).toContain("Never offer discounts above 15%");
      expect((spec.tools as Array<Record<string, unknown>>).length).toBe(2);
      expect(
        (spec.skills as Array<{ name: string }>).map((s) => s.name)
      ).toContain("b2b-qualification");
      expect(spec.permissionPolicy).toBe("allow_reads");
    } finally {
      if (savedApiUrl === undefined) {
        delete process.env.AGENTA_API_URL;
      } else {
        process.env.AGENTA_API_URL = savedApiUrl;
      }
      mockAgenta.stop(true);
    }
  });
});
