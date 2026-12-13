import * as crypto from "node:crypto";
import { describe, expect, test } from "bun:test";
import { AgentaProvisioner } from "../src/company/agenta-provisioner";
import { setCompanyTestIsolation } from "../src/company/company-runtime-config";
import {
  INLINE_SKILL_BODY_MAX,
  INLINE_SKILL_DESCRIPTION_MAX,
  INLINE_SKILL_FILE_CONTENT_MAX,
  STORY_VIDEO_DIRECTOR_SKILL,
  cloneInlineAgentSkill,
  extractSkillEntryCanonicalName,
  mergeDefaultAgentSkills,
  stripConflictingStockTemplateSkills,
  validateInlineAgentSkill,
  type InlineAgentSkill,
} from "../src/company/company-skills";
import { BASELINE_COMPANY_AGENTS } from "../src/company/templates";

describe("Multi-file WireSkill validation, deep cloning, and stock conflict stripping", () => {
  test("validates multi-file skills against Agenta WireSkill invariants", () => {
    expect(validateInlineAgentSkill(STORY_VIDEO_DIRECTOR_SKILL)).toEqual({
      valid: true,
      issues: [],
    });

    const multiFileSkill: InlineAgentSkill = {
      name: "seo-growth-audit",
      description: "Audit technical SEO, llms.txt, and programmatic page families.",
      body: "# SEO Audit\n\nRead `references/pseo-rubric.md` before scoring sitemaps.",
      files: [
        {
          path: "references/pseo-rubric.md",
          content: "# Programmatic SEO Rubric\n- Require unique data per URL.\n",
        },
        {
          path: "references/ai-crawlers.md",
          content: "# AI Crawlers\n- Check GPTBot, ClaudeBot, PerplexityBot.\n",
        },
      ],
    };
    expect(validateInlineAgentSkill(multiFileSkill)).toEqual({
      valid: true,
      issues: [],
    });

    // Rejects invalid slugs, path traversal, root SKILL.md collisions, duplicates, and cap breaches
    const invalidSkill: InlineAgentSkill = {
      name: "Invalid_Slug!",
      description: "x".repeat(INLINE_SKILL_DESCRIPTION_MAX + 1),
      body: "y".repeat(INLINE_SKILL_BODY_MAX + 1),
      files: [
        { path: "../escape.md", content: "bad" },
        { path: "/abs/path.md", content: "bad" },
        { path: "SKILL.md", content: "clobber" },
        { path: "references/dup.md", content: "a" },
        { path: "references/DUP.md", content: "b" },
        { path: "references/huge.md", content: "z".repeat(INLINE_SKILL_FILE_CONTENT_MAX + 1) },
      ],
    };
    const res = validateInlineAgentSkill(invalidSkill);
    expect(res.valid).toBe(false);
    expect(res.issues.length).toBe(8);
  });

  test("deep-clones bundled files and preserves registry @ag.embed promotions without duplicating", () => {
    const sourceSkill: InlineAgentSkill = {
      name: "ad-policy-check",
      description: "Check Meta, Google, TikTok, and LinkedIn ad policies.",
      body: "# Ad Policy Check v2",
      files: [{ path: "references/disclosure.md", content: "# FTC Rules" }],
    };

    const cloned = cloneInlineAgentSkill(sourceSkill) as {
      files: Array<{ path: string; content: string }>;
    };
    cloned.files[0]!.content = "MUTATED";
    expect(sourceSkill.files?.[0]?.content).toBe("# FTC Rules");

    // Registry-promoted `@ag.embed` skill is recognized by slug/name and never duplicated
    const registryPromoted = [
      {
        "@ag.embed": {
          "@ag.references": {
            workflow: { slug: "ad-policy-check-9a1b" },
          },
          "@ag.selector": { path: "parameters.skill" },
        },
      },
    ];
    const mergedWithEmbed = mergeDefaultAgentSkills(registryPromoted, [sourceSkill], {
      syncSystemManagedDefaults: true,
    });
    expect(mergedWithEmbed).toHaveLength(1);
    expect(mergedWithEmbed[0]).toEqual(registryPromoted[0]);

    // Stale inline default skill refreshes body & files when syncSystemManagedDefaults is enabled
    const staleInline = [
      { name: "ad-policy-check", description: "Old", body: "# Ad Policy Check v1" },
      { name: "founder-custom-skill", description: "Custom", body: "# Custom" },
    ];
    const refreshed = mergeDefaultAgentSkills(staleInline, [sourceSkill], {
      syncSystemManagedDefaults: true,
    }) as Array<{ name: string; body: string; files?: Array<{ path: string }> }>;
    expect(refreshed).toHaveLength(2);
    expect(refreshed[0]?.body).toBe("# Ad Policy Check v2");
    expect(refreshed[0]?.files?.[0]?.path).toBe("references/disclosure.md");
    expect(refreshed[1]?.name).toBe("founder-custom-skill");
  });

  test("strips conflicting stock seo-content-agent @ag.embed skills while keeping user skills", () => {
    const pollutedSkills = [
      {
        "@ag.embed": {
          "@ag.references": { workflow: { slug: "learn-business-context-12ab" } },
          "@ag.selector": { path: "parameters.skill" },
        },
        name: "learn-business-context",
      },
      {
        "@ag.embed": {
          "@ag.references": { workflow: { slug: "editorial-seo-review-34cd" } },
          "@ag.selector": { path: "parameters.skill" },
        },
      },
      {
        "@ag.embed": {
          "@ag.references": { workflow: { slug: "user-imported-skill-56ef" } },
          "@ag.selector": { path: "parameters.skill" },
        },
        name: "user-imported-skill",
      },
      {
        name: "inline-user-skill",
        description: "User authored",
        body: "# Custom",
      },
    ];

    const cleaned = stripConflictingStockTemplateSkills(pollutedSkills);
    expect(cleaned).toHaveLength(2);
    expect(extractSkillEntryCanonicalName(cleaned[0])).toBe("user-imported-skill");
    expect(extractSkillEntryCanonicalName(cleaned[1])).toBe("inline-user-skill");
  });

  test("provisions baseline agents via clean agenta:builtin:agent:v0 workflows without calling /agent-templates/load and cleans legacy stock skills", async () => {
    const prevApiUrl = process.env.AGENTA_API_URL;
    const prevPg = process.env.POSTGRES_URI_CORE;
    process.env.POSTGRES_URI_CORE = "disabled";
    setCompanyTestIsolation(false);
    let templateLoadCalls = 0;
    const createdWorkflows: Array<{
      id: string;
      slug: string;
      name: string;
      description: string;
      flags: Record<string, unknown>;
      meta: Record<string, unknown>;
    }> = [];
    const committedRevisionsByWf = new Map<string, Array<Record<string, unknown>>>();
    let mode: "fresh" | "legacy-polluted" = "fresh";
    const legacyGrowthWfId = "11111111-2222-4333-8444-555555555555";

    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url);
        const pathname = url.pathname;

        if (pathname === "/api/agent-templates/load") {
          templateLoadCalls += 1;
          return Response.json({ detail: "Should not be called" }, { status: 500 });
        }
        if (pathname === "/api/admin/simple/accounts/api-keys/" && req.method === "POST") {
          return Response.json({ api_keys: [{ value: "test_api_key_abc" }] });
        }
        if (pathname === "/api/workflows/query" && req.method === "POST") {
          if (mode === "legacy-polluted") {
            return Response.json({
              workflows: [
                {
                  id: legacyGrowthWfId,
                  slug: "seo-content-agent-legacy",
                  name: "Growth, SEO & Ads Lead",
                  description: "Legacy Growth",
                  flags: { is_application: true, is_chat: true },
                  meta: { _ag: { template_origin: { key: "seo-content-agent" } } },
                },
              ],
            });
          }
          return Response.json({ workflows: createdWorkflows });
        }
        if (pathname === "/api/workflows/" && req.method === "POST") {
          const body = (await req.json()) as {
            workflow?: {
              slug?: string;
              name?: string;
              description?: string;
              flags?: Record<string, unknown>;
              meta?: Record<string, unknown>;
            };
          };
          const id = crypto.randomUUID();
          createdWorkflows.push({
            id,
            slug: body.workflow?.slug || `wf-${id.slice(0, 6)}`,
            name: body.workflow?.name || "Agent",
            description: body.workflow?.description || "",
            flags: body.workflow?.flags || { is_application: true },
            meta: body.workflow?.meta || {},
          });
          return Response.json({ workflow: { id } });
        }
        if (pathname === "/api/workflows/variants/" && req.method === "POST") {
          return Response.json({ workflow_variant: { id: crypto.randomUUID() } });
        }
        if (pathname === "/api/workflows/variants/query" && req.method === "POST") {
          return Response.json({ workflow_variants: [{ id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" }] });
        }
        if (pathname === "/api/workflows/revisions/query" && req.method === "POST") {
          const body = (await req.json()) as { workflow_refs?: Array<{ id?: string }> };
          const wfId = body.workflow_refs?.[0]?.id || "";
          if (mode === "legacy-polluted" && wfId === legacyGrowthWfId) {
            return Response.json({
              workflow_revisions: [
                {
                  workflow_variant_id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
                  message: "Loaded from template seo-content-agent",
                  data: {
                    uri: "agenta:builtin:agent:v0",
                    parameters: {
                      agent: {
                        instructions: { agents_md: "# Old SEO Content Agent" },
                        llm: {},
                        tools: [],
                        skills: [
                          {
                            "@ag.embed": {
                              "@ag.references": { workflow: { slug: "learn-business-context-11aa" } },
                              "@ag.selector": { path: "parameters.skill" },
                            },
                            name: "learn-business-context",
                          },
                          {
                            "@ag.embed": {
                              "@ag.references": { workflow: { slug: "founder-kept-skill-22bb" } },
                              "@ag.selector": { path: "parameters.skill" },
                            },
                            name: "founder-kept-skill",
                          },
                        ],
                      },
                    },
                  },
                },
              ],
            });
          }
          const revs = committedRevisionsByWf.get(wfId) || [];
          return Response.json({
            workflow_revisions: revs.length > 0 ? [revs[revs.length - 1]] : [],
          });
        }
        if (pathname === "/api/workflows/revisions/commit" && req.method === "POST") {
          const body = (await req.json()) as {
            workflow_revision?: Record<string, unknown> & { workflow_id?: string };
          };
          const rev = body.workflow_revision;
          if (rev?.workflow_id) {
            const list = committedRevisionsByWf.get(rev.workflow_id) || [];
            list.push(rev);
            committedRevisionsByWf.set(rev.workflow_id, list);
          }
          return Response.json({ workflow_revision: { id: crypto.randomUUID() } });
        }
        if (pathname === "/api/mounts/agents/sign" && req.method === "POST") {
          return Response.json({
            count: 1,
            mount: { id: "cccccccc-0000-4000-8000-000000000001", name: "default", slug: "agent-files" },
          });
        }
        if (pathname.startsWith("/api/mounts/")) {
          return Response.json({ ok: true });
        }
        return Response.json({});
      },
    });

    process.env.AGENTA_API_URL = `http://127.0.0.1:${server.port}/api`;
    try {
      const provisioner = new AgentaProvisioner();
      const sessionHint = {
        userId: "00000000-0000-4000-8000-000000000010",
        orgId: "00000000-0000-4000-8000-000000000020",
        projectId: "00000000-0000-4000-8000-000000000030",
        apiKey: "test_api_key_abc",
      };

      // 1. Fresh provisioning creates all 10 baseline agents directly without calling /agent-templates/load
      const freshRes = await provisioner.provisionCompanyAgents(
        "ChairPulse",
        "chairpulse",
        BASELINE_COMPANY_AGENTS,
        "Dental clinic SMS tool",
        sessionHint
      );
      expect(freshRes.success).toBe(true);
      expect(templateLoadCalls).toBe(0);
      expect(createdWorkflows).toHaveLength(BASELINE_COMPANY_AGENTS.length);

      // Every newly created baseline workflow commits exactly 1 revision (zero redundant v0/v2 round-trips)
      for (const wf of createdWorkflows) {
        const wfRevs = committedRevisionsByWf.get(wf.id) || [];
        expect(wfRevs).toHaveLength(1);
      }
      const opsCreated = createdWorkflows.find((w) => w.name === "Chief of Staff");
      expect(opsCreated).toBeDefined();
      const opsRevData = (committedRevisionsByWf.get(opsCreated!.id)?.[0] as Record<string, unknown>)?.data as
        | { parameters?: { agent?: { tools?: Array<{ type?: string }> } } }
        | undefined;
      const opsRefTools = (opsRevData?.parameters?.agent?.tools || []).filter(
        (t) => t.type === "reference"
      );
      expect(opsRefTools).toHaveLength(6);
      const growthCreated = createdWorkflows.find((w) => w.name === "Growth, SEO & Ads Lead");
      expect(growthCreated).toBeDefined();
      const crbnMeta = growthCreated?.meta.crbn;
      expect(
        crbnMeta && typeof crbnMeta === "object" && "templateKey" in crbnMeta
          ? crbnMeta.templateKey
          : undefined
      ).toBe("seo-content-agent");

      // 2. Syncing an existing legacy `seo-content-agent-*` workflow strips stock conflicting skills
      mode = "legacy-polluted";
      provisioner.evictProjectCaches(sessionHint.projectId);
      await provisioner.provisionCompanyAgents(
        "ChairPulse",
        "chairpulse",
        BASELINE_COMPANY_AGENTS,
        "Dental clinic SMS tool",
        sessionHint,
        undefined,
        { alreadySeeded: true, previouslySeededIds: BASELINE_COMPANY_AGENTS.map((a) => a.id) }
      );

      const legacyCommits = committedRevisionsByWf.get(legacyGrowthWfId) || [];
      expect(legacyCommits.length).toBeGreaterThan(0);
      const latestLegacyCommit = legacyCommits[legacyCommits.length - 1];
      const commitData =
        latestLegacyCommit && typeof latestLegacyCommit.data === "object"
          ? latestLegacyCommit.data
          : null;
      const commitParams =
        commitData && "parameters" in commitData && typeof commitData.parameters === "object"
          ? commitData.parameters
          : null;
      const commitAgent =
        commitParams && "agent" in commitParams && typeof commitParams.agent === "object"
          ? commitParams.agent
          : null;
      const finalSkills =
        commitAgent && "skills" in commitAgent && Array.isArray(commitAgent.skills)
          ? commitAgent.skills
          : [];
      const finalSkillNames = finalSkills.map((s) => extractSkillEntryCanonicalName(s));
      expect(finalSkillNames).not.toContain("learn-business-context");
      expect(finalSkillNames).toContain("founder-kept-skill");
    } finally {
      server.stop(true);
      if (prevApiUrl === undefined) delete process.env.AGENTA_API_URL;
      else process.env.AGENTA_API_URL = prevApiUrl;
      if (prevPg === undefined) delete process.env.POSTGRES_URI_CORE;
      else process.env.POSTGRES_URI_CORE = prevPg;
      setCompanyTestIsolation(true);
    }
  });
});
