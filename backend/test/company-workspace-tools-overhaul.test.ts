import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { activateAdCampaignByApproval, stageAdCampaign } from "../src/company/ads-guard";
import { emitCompanyEvent } from "../src/company/company-events";
import {
  ALL_COMPANY_DOMAIN_TOOLS,
  isReadOnlyDomainToolCall,
  resolveAgentAllowedDomainTools,
} from "../src/company/company-tools-domain";
import { recordSpendEntry } from "../src/company/governance-service";
import { discoverLeads, syncLeadsToCrm, upsertLeads } from "../src/company/leads-service";
import { LocalWorkspaceExecutor } from "../src/company/local-workspace-executor";
import {
  buildProjectContextBundle,
  mergeCompanyContextIntoAgentsMd,
} from "../src/company/project-context";

const TINY_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64"
);

describe("Workspace Tools Overhaul — Steps 1..5 End-to-End Verification", () => {
  let tempDir: string;
  let mockServer: Bun.Server<undefined> | null = null;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-ws-tools-overhaul-"));
    await fs.mkdir(path.join(tempDir, "company", "artifacts", "engineering"), { recursive: true });
    await fs.mkdir(path.join(tempDir, ".80degrees", "vault", "00-charter"), { recursive: true });
    await fs.mkdir(path.join(tempDir, "src"), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, ".80degrees", "vault", "00-charter", "POLICIES.md"),
      "# Policies\n- yellow_budget_reallocation_pct: 15\n",
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "index.html"),
      "<!doctype html><html><head><title>ChairPulse</title><script>fbq('init', '1234567890');</script></head><body></body></html>",
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "src", "App.tsx"),
      'export function App() { return <main><Route path="/" /><Route path="/pricing" />ChairPulse Pro — $99/mo Automated SMS Recall</main>; }\n',
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, ".80degrees_meta.json"),
      JSON.stringify({ liveUrl: "https://chairpulse.app" }),
      "utf-8"
    );
    const runGit = async (args: string[]) => {
      const p = Bun.spawn(["git", ...args], {
        cwd: tempDir,
        stdout: "pipe",
        stderr: "pipe",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      });
      await p.exited;
    };
    await runGit(["init"]);
    await runGit(["add", "."]);
    await runGit(["commit", "-m", "feat: ship ChairPulse pricing & recall app"]);
  });

  afterEach(async () => {
    if (mockServer) {
      mockServer.stop(true);
      mockServer = null;
    }
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("per-agent workspaceTools overrides (6 core tools), CRBN_AGENT_IDENTITY tool list, SQLite bash protection, and Allow reads / Deny enforcement", async () => {
    expect(ALL_COMPANY_DOMAIN_TOOLS).toEqual([
      "blackboard",
      "crbn_research",
      "crbn_leads",
      "crbn_demo",
      "crbn_media",
      "crbn_engineering",
    ]);

    // Custom agent defaults to ["blackboard"], can toggle on crbn_research + crbn_leads, and always retains blackboard
    expect(resolveAgentAllowedDomainTools("reddit-scout", undefined)).toEqual(["blackboard"]);
    expect(
      resolveAgentAllowedDomainTools("reddit-scout", ["crbn_research", "crbn_leads"])
    ).toEqual(["blackboard", "crbn_research", "crbn_leads"]);
    // Custom agent with attached skills auto-activates matching capabilities without manual setup
    expect(
      resolveAgentAllowedDomainTools("custom-growth-scout", undefined, [
        { name: "cold-email" },
        { name: "ad-creative" },
      ])
    ).toEqual(["blackboard", "crbn_research", "crbn_leads", "crbn_demo", "crbn_media"]);

    // Context merge stamps exact enabled tools into CRBN_AGENT_IDENTITY and Authorized Tools lines
    const bundle = await buildProjectContextBundle(tempDir, "chairpulse", "ChairPulse");
    const customMd = mergeCompanyContextIntoAgentsMd(
      {
        id: "reddit-scout",
        workflowId: "11111111-1111-4111-8111-111111111111",
        name: "Reddit Scout",
        role: "Community Researcher",
      },
      bundle,
      "# Reddit Scout\nMonitor threads.",
      undefined,
      ["blackboard", "crbn_research", "crbn_leads"]
    );
    expect(customMd).toContain('"tools":["blackboard","crbn_research","crbn_leads"]');
    expect(customMd).toContain("crbn_research(");
    expect(customMd).toContain("crbn_leads(");
    expect(customMd).not.toContain("crbn_demo(");

    await fs.writeFile(
      path.join(tempDir, ".80degrees_company.json"),
      JSON.stringify({
        id: "comp_cp",
        name: "ChairPulse",
        projectName: "chairpulse",
        agents: [
          {
            id: "reddit-scout",
            name: "Reddit Scout",
            workflowId: "11111111-1111-4111-8111-111111111111",
          },
          {
            id: "finance",
            name: "Finance Lead",
            workflowId: "22222222-2222-4222-8222-222222222222",
          },
        ],
        agentSpecs: {
          "reddit-scout": {
            workspaceTools: ["blackboard", "crbn_research", "crbn_leads"],
            permissionPolicy: "allow_reads",
          },
          finance: {
            workspaceTools: ["blackboard"],
            permissionPolicy: "deny",
          },
        },
      }),
      "utf-8"
    );

    const customExec = new LocalWorkspaceExecutor({
      projectPath: tempDir,
      projectName: "chairpulse",
      actorAgentId: "reddit-scout",
      backendBaseUrl: "http://127.0.0.1:59998",
    });

    // Read-only domain calls (`blackboard` briefing with `daily_spend`) succeed under `allow_reads`
    const bbBriefing = await customExec.execute({
      tool: "blackboard",
      input: { action: "briefing" },
      actorAgentId: "reddit-scout",
    });
    expect(bbBriefing.ok).toBe(true);

    expect(isReadOnlyDomainToolCall("crbn_leads", { action: "list" })).toBe(true);
    expect(isReadOnlyDomainToolCall("crbn_leads", { action: "upsert" })).toBe(false);

    const blockedMutate = await customExec.execute({
      tool: "crbn_leads",
      input: { action: "upsert", lead: { company: "Test", domain: "test.com" } },
      actorAgentId: "reddit-scout",
    });
    expect(blockedMutate.ok).toBe(false);
    expect(blockedMutate.content[0]?.type === "text" ? blockedMutate.content[0].text : "").toContain(
      "Allow reads"
    );

    // Disabled tool (`crbn_demo`) is rejected
    const disabledDemo = await customExec.execute({
      tool: "crbn_demo",
      input: { op: "check_preview" },
      actorAgentId: "reddit-scout",
    });
    expect(disabledDemo.ok).toBe(false);
    expect(
      disabledDemo.content[0]?.type === "text" ? disabledDemo.content[0].text : ""
    ).toContain("not permitted");

    // `deny` policy blocks even read-only `blackboard` briefing
    const deniedExec = await customExec.execute({
      tool: "blackboard",
      input: { action: "briefing" },
      actorAgentId: "finance",
    });
    expect(deniedExec.ok).toBe(false);
    expect(deniedExec.content[0]?.type === "text" ? deniedExec.content[0].text : "").toContain(
      "Deny"
    );

    // Direct SQLite shell bypass (`sqlite3 .80degrees/company.sqlite`) in `bash` is blocked
    const blockedSqliteBash = await customExec.execute({
      tool: "bash",
      input: { command: 'sqlite3 -readonly .80degrees/company.sqlite "SELECT * FROM spend_ledger;"' },
      actorAgentId: "reddit-scout",
    });
    expect(blockedSqliteBash.ok).toBe(false);
    expect(
      blockedSqliteBash.content[0]?.type === "text" ? blockedSqliteBash.content[0].text : ""
    ).toContain("company.sqlite");
  });

  test("folds daily_spend into blackboard briefing and exposes blackboard events & readiness", async () => {
    await recordSpendEntry(tempDir, {
      agentId: "creative",
      category: "media",
      amountUsd: 4.25,
      detail: "Story video render",
    });
    await emitCompanyEvent(tempDir, {
      topic: "release.shipped",
      producer: "engineering",
      payload: { version: "v0.2.0" },
    });
    const staged = await stageAdCampaign(tempDir, {
      name: "Dental Recall Meta Campaign",
      platform: "meta_ads",
      destination_url: "https://chairpulse.app/pricing",
      daily_budget_usd: 15,
      kill_switch: { max_cpa_usd: 40, min_ctr_pct_after_1000_impressions: 1.0 },
      variants: [{ id: "var_weak", name: "Weak Hook", hook: "Generic dental software" }],
    });
    await activateAdCampaignByApproval(tempDir, staged.id, "appr_1");

    const executor = new LocalWorkspaceExecutor({
      projectPath: tempDir,
      projectName: "chairpulse",
      backendBaseUrl: "http://127.0.0.1:59998",
    });

    // 1. Blackboard briefing includes `daily_spend` directly
    const briefingRes = await executor.execute({
      tool: "blackboard",
      input: { action: "briefing" },
      actorAgentId: "finance",
    });
    expect(briefingRes.ok).toBe(true);
    const briefingJson = JSON.parse(
      briefingRes.content[0]?.type === "text" ? briefingRes.content[0].text : "{}"
    );
    expect(briefingJson.daily_spend.by_category.media).toBe(4.25);

    // 2. Blackboard events & readiness
    const eventsRes = await executor.execute({
      tool: "blackboard",
      input: { action: "events", limit: 10 },
      actorAgentId: "ops",
    });
    expect(eventsRes.ok).toBe(true);
    expect(
      JSON.parse(eventsRes.content[0]?.type === "text" ? eventsRes.content[0].text : "{}").events
        .length
    ).toBeGreaterThanOrEqual(1);

    const readinessRes = await executor.execute({
      tool: "blackboard",
      input: { action: "readiness" },
      actorAgentId: "ops",
    });
    expect(readinessRes.ok).toBe(true);
    expect(
      JSON.parse(readinessRes.content[0]?.type === "text" ? readinessRes.content[0].text : "{}")
        .slots
    ).toBeInstanceOf(Array);
  });

  test("discoverLeads supplements from Hacker News only when SERP under-fills limit, surfaces SERP warnings, and syncLeadsToCrm reads Vault SECRETS.env", async () => {
    const requestedUrls: string[] = [];
    let serpMode: "rate_limited" | "full" = "full";
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input);
      requestedUrls.push(u);
      if (u.includes("duckduckgo.com") || u.includes("bing.com")) {
        if (serpMode === "rate_limited") {
          return new Response("Rate limited by upstream", { status: 429 });
        }
        return new Response(
          `<html><body>
            <a class="result__a" href="https://austindentalcare.com">Austin Dental Care</a>
            <div class="result__snippet">Family dentistry in Austin TX</div>
            <a class="result__a" href="https://southcongressdental.com">South Congress Dental</a>
            <div class="result__snippet">Cosmetic & general dentists</div>
          </body></html>`,
          { status: 200, headers: { "Content-Type": "text/html" } }
        );
      }
      if (u.includes("algolia.com")) {
        return Response.json({
          hits: [
            {
              objectID: "42001",
              title: "Show HN: TraceStack Observability",
              url: "https://tracestack.io",
            },
          ],
        });
      }
      if (u.includes("api.hubapi.com/crm/v3/objects/contacts")) {
        const auth = init?.headers as Record<string, string> | undefined;
        if (auth?.Authorization === "Bearer pat-vault-hubspot-123") {
          return Response.json({ id: "hs_contact_99" }, { status: 201 });
        }
        return Response.json({ message: "Unauthorized" }, { status: 401 });
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    // 1. When primary SERP already fills `limit: 2`, Hacker News is not called
    const fullSerpRes = await discoverLeads(tempDir, "dental clinic Austin TX", {
      limit: 2,
      fetchImpl: mockFetch,
    });
    expect(fullSerpRes.discovered).toBe(2);
    expect(requestedUrls.some((u) => u.includes("algolia.com"))).toBe(false);

    // 2. When primary SERP fails (HTTP 429), discoverLeads supplements from Hacker News and surfaces the SERP 429 warning honestly
    requestedUrls.length = 0;
    serpMode = "rate_limited";
    const fallbackRes = await discoverLeads(tempDir, "B2B SaaS developer observability startup", {
      limit: 2,
      fetchImpl: mockFetch,
    });
    expect(requestedUrls.some((u) => u.includes("algolia.com"))).toBe(true);
    expect(fallbackRes.discovered).toBe(1);
    expect(fallbackRes.warnings?.[0]).toContain("429");
    // 3. Vault `00-charter/SECRETS.env` HUBSPOT_ACCESS_TOKEN is resolved by `syncLeadsToCrm`
    await fs.writeFile(
      path.join(tempDir, ".80degrees", "vault", "00-charter", "SECRETS.env"),
      "HUBSPOT_ACCESS_TOKEN=pat-vault-hubspot-123\n",
      "utf-8"
    );
    await upsertLeads(tempDir, [
      {
        company: "Bright Smile Dental",
        domain: "brightsmile.example.com",
        contact_email: "owner@brightsmile.example.com",
        email_mx_valid: true,
        stage: "qualified",
        icp_score: 82,
      },
    ]);
    let capturedAuth = "";
    const crmRes = await syncLeadsToCrm(tempDir, {
      provider: "hubspot",
      fetchImpl: (async (_url, init) => {
        capturedAuth = (init?.headers as Record<string, string>)?.Authorization || "";
        return Response.json({ id: "hs_vault_777" }, { status: 201 });
      }) as typeof fetch,
    });
    expect(capturedAuth).toBe("Bearer pat-vault-hubspot-123");
    expect(crmRes.mode).toBe("hubspot");
    expect(crmRes.synced).toBe(1);
  });

  test("crbn_demo and crbn_media default output paths to caller department and attach inline image preview blocks", async () => {
    let capturedDemoBody: Record<string, unknown> | null = null;
    mockServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname.endsWith("/company/media/demo") && req.method === "POST") {
          const body = (await req.json()) as Record<string, unknown>;
          capturedDemoBody = body;
          const outRel = String(body.outRelPath || "");
          const absOut = path.join(tempDir, outRel);
          await fs.mkdir(path.dirname(absOut), { recursive: true });
          await fs.writeFile(absOut, TINY_PNG_BYTES);
          return Response.json({
            success: true,
            op: body.op,
            path: outRel,
          });
        }
        return new Response("Not found", { status: 404 });
      },
    });

    const executor = new LocalWorkspaceExecutor({
      projectPath: tempDir,
      projectName: "chairpulse",
      backendBaseUrl: `http://127.0.0.1:${mockServer.port}`,
    });

    // @QA calling crbn_demo screenshot without `out` defaults to `company/artifacts/engineering/...`
    // AND receives an inline `{ type: "image", mimeType: "image/png" }` block right in `content`!
    const qaShot = await executor.execute({
      tool: "crbn_demo",
      input: { op: "screenshot", route: "/pricing" },
      actorAgentId: "qa",
    });
    expect(qaShot.ok).toBe(true);
    expect(capturedDemoBody?.outRelPath).toBe(
      "company/artifacts/engineering/screenshot-16x9.png"
    );
    expect(qaShot.content).toHaveLength(2);
    expect(qaShot.content[1]?.type).toBe("image");
    if (qaShot.content[1]?.type === "image") {
      expect(qaShot.content[1].mimeType).toBe("image/png");
      expect(qaShot.content[1].data).toBe(TINY_PNG_BYTES.toString("base64"));
    }
  });
});
