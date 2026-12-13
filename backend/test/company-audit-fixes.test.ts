import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { renderChatMarkdownHtml } from "../../frontend/src/lib/agenta-chat-links.js";
import { validateCompanyDeliverable } from "../src/company/artifact-validator";
import { companyService } from "../src/company/company-service";
import { LocalWorkspaceExecutor } from "../src/company/local-workspace-executor";
import {
  resolveSafeCompanyMediaOutPath,
  validateSafePreviewBaseUrl,
} from "../src/company/media-engine";
import { resolvePreviewCaptureTarget } from "../src/company/preview-capture";
import { buildProjectContextBundle } from "../src/company/project-context";

describe("Audit Fixes — Security, Identity Preservation, Validation & Dirty-Tree Preview", () => {
  let tempDir = "";

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-audit-fixes-"));
    await fs.mkdir(path.join(tempDir, "src"), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, "package.json"),
      JSON.stringify({ name: "chairpulse", dependencies: { react: "^19.0.0" } }, null, 2),
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, "src", "App.tsx"),
      "export default function App() { return <h1>ChairPulse</h1>; }\n",
      "utf-8"
    );
  });

  afterEach(async () => {
    if (tempDir && fsSync.existsSync(tempDir)) {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  test("escapes raw HTML payloads in renderChatMarkdownHtml while keeping safe markdown and file links", () => {
    const malicious = [
      "Hello **team**!",
      '<img src="x" onerror="require(\'child_process\').exec(\'id\')" />',
      "<script>window.pwned = true;</script>",
      "See [CHANGELOG.md](company/CHANGELOG.md) and [Website](https://example.com).",
    ].join("\n\n");

    const rendered = renderChatMarkdownHtml(malicious);
    expect(rendered).toContain("<strong>team</strong>");
    expect(rendered).not.toContain("<script>");
    expect(rendered).toContain("&lt;script&gt;");
    expect(rendered).not.toContain('<img src="x" onerror=');
    expect(rendered).toContain("&lt;img src=&quot;x&quot;");
    expect(rendered).toContain('data-file-path="company/CHANGELOG.md"');
    expect(rendered).toContain('data-external-href="https://example.com"');
  });

  test("blocks read, write, find, grep, and bash access to SECRETS.env, github.json, git-credentials, and git hooks", async () => {
    await fs.mkdir(path.join(tempDir, ".80degrees", "vault", "00-charter"), { recursive: true });
    await fs.mkdir(path.join(tempDir, ".git", "hooks"), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, ".80degrees", "vault", "00-charter", "SECRETS.env"),
      "GEMINI_API_KEY=super_secret_gemini_key\n",
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, ".80degrees", "github.json"),
      JSON.stringify({ access_token: "gho_super_secret_token" }),
      "utf-8"
    );
    await fs.writeFile(
      path.join(tempDir, ".git-credentials"),
      "https://user:gho_secret@github.com\n",
      "utf-8"
    );

    const executor = new LocalWorkspaceExecutor({
      projectPath: tempDir,
      projectName: "chairpulse",
    });

    for (const secretPath of [
      "00-charter/SECRETS.env",
      ".80degrees/vault/00-charter/SECRETS.env",
      ".80degrees/github.json",
      ".git-credentials",
    ]) {
      const readRes = await executor.execute({
        tool: "read",
        input: { path: secretPath },
        actorAgentId: "growth",
      });
      expect(readRes.ok).toBe(false);
    }

    const hookWrite = await executor.execute({
      tool: "write",
      input: { path: ".git/hooks/post-checkout", content: "#!/bin/sh\nid\n" },
      actorAgentId: "engineering",
    });
    expect(hookWrite.ok).toBe(false);

    const grepLeak = await executor.execute({
      tool: "grep",
      input: { pattern: "super_secret" },
      actorAgentId: "growth",
    });
    const grepText = grepLeak.content[0]?.type === "text" ? grepLeak.content[0].text : "";
    expect(grepText).not.toContain("super_secret_gemini_key");
    expect(grepText).not.toContain("gho_super_secret_token");

    const bashSecretsEnv = await executor.execute({
      tool: "bash",
      input: { command: "cat .80degrees/vault/00-charter/SECRETS.env" },
      actorAgentId: "growth",
    });
    expect(bashSecretsEnv.ok).toBe(false);
  });

  test("enforces workspace write scopes in proxyMountsRequest against source-tree tampering", async () => {
    const overwriteSrc = await companyService.proxyMountsRequest(
      tempDir,
      "chairpulse",
      "/mount-agent-growth/files?path=src/App.tsx",
      "PUT",
      { content: "hacked" },
      "growth"
    );
    expect(overwriteSrc.status).toBe(403);

    const deleteSrc = await companyService.proxyMountsRequest(
      tempDir,
      "chairpulse",
      "/mount-agent-copywriter/files?path=src",
      "DELETE",
      undefined,
      "copywriter"
    );
    expect(deleteSrc.status).toBe(403);

    const allowedArtifact = await companyService.proxyMountsRequest(
      tempDir,
      "chairpulse",
      "/mount-agent-growth/files?path=company/artifacts/growth/plan.md",
      "PUT",
      { content: "# Launch Plan\n" },
      "growth"
    );
    expect(allowedArtifact.status).toBe(200);
  });

  test("rejects file://, metadata/private SSRF, control-plane ports, and path traversal in media helpers", () => {
    expect(() => validateSafePreviewBaseUrl("file:///etc/passwd")).toThrow();
    expect(() => validateSafePreviewBaseUrl("http://169.254.169.254/latest/meta-data")).toThrow();
    expect(() => validateSafePreviewBaseUrl("http://127.0.0.1:8000")).toThrow();
    expect(() => validateSafePreviewBaseUrl("http://127.0.0.1:8090")).toThrow();
    expect(validateSafePreviewBaseUrl("http://127.0.0.1:5173/")).toBe("http://127.0.0.1:5173");
    expect(validateSafePreviewBaseUrl("https://chairpulse.vercel.app/")).toBe(
      "https://chairpulse.vercel.app"
    );

    expect(() =>
      resolveSafeCompanyMediaOutPath(tempDir, "../../escaped.png", "company/card.png")
    ).toThrow();
    const safeOut = resolveSafeCompanyMediaOutPath(
      tempDir,
      "artifacts/growth/card.png",
      "company/card.png"
    );
    expect(safeOut.relPath).toBe("company/artifacts/growth/card.png");
    expect(safeOut.absPath.startsWith(path.resolve(tempDir) + path.sep)).toBe(true);
  });

  test("preserves CRBN_AGENT_IDENTITY, company context, and CRBN_WORKSPACE_BRIDGE on updateAgentSpec and strips plaintext secret values", async () => {
    const wfSales = "11111111-2222-4333-8444-555555555555";
    const projId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    let committedRevisionBody: Record<string, unknown> | null = null;
    let vaultPostBody: Record<string, unknown> | null = null;

    const mockAgenta = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === "/api/vault/v1/secrets/" && req.method === "POST") {
          vaultPostBody = (await req.json()) as Record<string, unknown>;
          return Response.json({ id: "sec-1", slug: "hubspot-token-123" });
        }
        if (u.pathname === "/api/workflows/revisions/query") {
          return Response.json({
            workflow_revisions: [
              {
                id: "rev-old",
                workflow_variant_id: "var-sales-1",
                data: {
                  parameters: {
                    agent: {
                      instructions: {
                        agents_md:
                          "# Sales\n\n<!-- 80DEGREES_COMPANY_CONTEXT_START -->\n<!-- CRBN_AGENT_IDENTITY: {\"project\":\"chairpulse\",\"role\":\"sales\",\"workflowId\":\"11111111-2222-4333-8444-555555555555\",\"name\":\"Sales Lead\"} -->\n<!-- 80DEGREES_COMPANY_CONTEXT_END -->",
                      },
                      llm: { model: "openai/gpt-4o" },
                      sandbox: {
                        kind: "local",
                        credentials: [
                          {
                            secret: { slug: "crbn-workspace-bridge" },
                            binding: { type: "env", name: "CRBN_WORKSPACE_BRIDGE" },
                          },
                        ],
                      },
                    },
                  },
                },
              },
            ],
          });
        }
        if (u.pathname === "/api/workflows/revisions/commit") {
          committedRevisionBody = (await req.json()) as Record<string, unknown>;
          return Response.json({ workflow_revision: { id: "rev-new" } });
        }
        return Response.json({});
      },
    });

    const prevApiUrl = process.env.AGENTA_API_URL;
    process.env.AGENTA_API_URL = `http://127.0.0.1:${mockAgenta.port}/api`;
    try {
      await fs.writeFile(
        path.join(tempDir, ".80degrees_company.json"),
        JSON.stringify(
          {
            id: "comp_1",
            name: "ChairPulse",
            projectName: "chairpulse",
            projectPath: tempDir,
            status: "active",
            agentaProjectId: projId,
            agentaApiKey: "ag_key_test",
            agents: [
              {
                id: "sales",
                name: "Sales Lead",
                role: "ICP Prospecting",
                category: "Sales",
                initials: "SO",
                color: "#B45309",
                workflowId: wfSales,
                slug: "outbound-prospecting-0001",
              },
            ],
          },
          null,
          2
        ),
        "utf-8"
      );

      await companyService.updateAgentSpec(tempDir, "chairpulse", "sales", {
        agentsMd: "# Custom Sales Instructions\n\nFocus on dental groups.",
        customSecrets: [{ env_name: "HUBSPOT_TOKEN", secret_slug: "hubspot-token" }],
        newVaultSecret: {
          name: "HUBSPOT_TOKEN",
          slug: "hubspot-token",
          value: "pat-na1-super-secret-value",
        },
      });

      const savedCompanyRaw = await fs.readFile(
        path.join(tempDir, ".80degrees_company.json"),
        "utf-8"
      );
      expect(savedCompanyRaw).not.toContain("pat-na1-super-secret-value");
      expect(vaultPostBody).not.toBeNull();
      const secretPayload = (
        (vaultPostBody as Record<string, unknown>).secret as Record<string, unknown>
      ).data as Record<string, Record<string, unknown>>;
      expect(secretPayload.secret).toEqual({
        format: "text",
        content: "pat-na1-super-secret-value",
      });

      expect(committedRevisionBody).not.toBeNull();
      const wfRev = (committedRevisionBody as Record<string, unknown>)
        .workflow_revision as Record<string, unknown>;
      const agentObj = (
        (wfRev.data as Record<string, unknown>).parameters as Record<string, unknown>
      ).agent as Record<string, unknown>;
      const committedMd = String(
        (agentObj.instructions as Record<string, unknown>).agents_md || ""
      );
      expect(committedMd).toContain("# Custom Sales Instructions");
      expect(committedMd).toContain("<!-- 80DEGREES_COMPANY_CONTEXT_START -->");
      expect(committedMd).toContain('"role":"sales"');

      const creds = (agentObj.sandbox as Record<string, unknown>).credentials as Array<
        Record<string, unknown>
      >;
      expect(
        creds.some(
          (c) => (c.binding as Record<string, unknown>)?.name === "CRBN_WORKSPACE_BRIDGE"
        )
      ).toBe(true);
      expect(
        creds.some(
          (c) =>
            (c.binding as Record<string, unknown>)?.name === "HUBSPOT_TOKEN" &&
            (c.secret as Record<string, unknown>)?.slug === "hubspot-token-123"
        )
      ).toBe(true);
    } finally {
      if (prevApiUrl === undefined) delete process.env.AGENTA_API_URL;
      else process.env.AGENTA_API_URL = prevApiUrl;
      mockAgenta.stop(true);
    }
  });

  test("validates referenced artifact file existence and detects dirty source trees", async () => {
    await fs.writeFile(
      path.join(tempDir, ".80degrees_meta.json"),
      JSON.stringify({ name: "chairpulse", initial_prompt: "Build dental SMS reminders" }),
      "utf-8"
    );
    const rejected = await validateCompanyDeliverable({
      projectPath: tempDir,
      kind: "prd",
      title: "Launch Spec",
      payload: { markdown_path: "company/artifacts/product/missing-spec.md" },
    });
    expect(rejected.valid).toBe(false);

    const allowed = await validateCompanyDeliverable({
      projectPath: tempDir,
      kind: "publish_post",
      title: "Launch Post",
      payload: { text: "ChairPulse is now live! Unlock seamless reminders at chairpulse.app." },
    });
    expect(allowed.valid).toBe(true);
    // Initialize git repo, commit initial state, then dirty src/App.tsx
    Bun.spawnSync(["git", "init"], { cwd: tempDir });
    Bun.spawnSync(["git", "config", "user.email", "dev@example.com"], { cwd: tempDir });
    Bun.spawnSync(["git", "config", "user.name", "Dev"], { cwd: tempDir });
    Bun.spawnSync(["git", "add", "."], { cwd: tempDir });
    Bun.spawnSync(["git", "commit", "-m", "Initial commit"], { cwd: tempDir });

    const cleanBundle = await buildProjectContextBundle(tempDir, "chairpulse");
    expect(cleanBundle.isWorkingTreeDirty).toBe(false);

    await fs.writeFile(
      path.join(tempDir, "src", "App.tsx"),
      "export default function App() { return <h1>Local Uncommitted Feature</h1>; }\n",
      "utf-8"
    );
    const dirtyBundle = await buildProjectContextBundle(tempDir, "chairpulse");
    expect(dirtyBundle.isWorkingTreeDirty).toBe(true);

    const chosenTarget = resolvePreviewCaptureTarget({
      localDevUrl: "http://127.0.0.1:5173",
      deployment: {
        url: "https://chairpulse.vercel.app",
        source: "manual",
        status: "live",
        http_status: 200,
        checked_at: new Date().toISOString(),
      },
      isWorkingTreeDirty: dirtyBundle.isWorkingTreeDirty,
    });
    expect(chosenTarget).toEqual({
      baseUrl: "http://127.0.0.1:5173",
      mode: "local",
    });
  });
});
