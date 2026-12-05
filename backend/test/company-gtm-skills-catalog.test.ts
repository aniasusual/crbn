import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, test } from "bun:test";
import {
  COPYWRITER_AGENT_SKILLS,
  CREATIVE_AGENT_SKILLS,
  GROWTH_AGENT_SKILLS,
  PRODUCT_GTM_SKILLS,
  SALES_AGENT_SKILLS,
  SHARED_FOUNDATION_SKILLS,
  type InlineAgentSkill,
} from "../src/company/company-skills";
import {
  checkWorkspaceWriteScope,
  materializeLocalWorkspaceContext,
} from "../src/company/local-workspace-executor";
import { cfgSkillsCustomDirectories } from "../../pi-harness/packages/coding-agent/src/extensibility/settings";
import { buildEngineeringSessionSettings } from "../src/engineering-commands";
import { LocalWorkspaceExecutor } from "../src/company/local-workspace-executor";
import {
  ensureEngineeringSkillsBundleDir,
  lintCatalogSkill,
  lintSkillPack,
  listAllVendoredMarketingSkillSlugs,
  loadVendoredMarketingSkill,
} from "../src/company/skills-catalog/loader";
import { BASELINE_COMPANY_AGENTS } from "../src/company/templates";

describe("Marketingskills Verbatim Catalog — Phase MS-2 Disk Loader & 53-Skill Coverage", () => {
  test("discovers and validates all 53 verbatim coreyhaines31/marketingskills packages from disk", () => {
    const allSlugs = listAllVendoredMarketingSkillSlugs();
    expect(allSlugs).toHaveLength(53);

    let totalBundledFiles = 0;
    for (const slug of allSlugs) {
      const skill = loadVendoredMarketingSkill(slug);
      totalBundledFiles += skill.files?.length ?? 0;
      expect(lintCatalogSkill(skill)).toEqual({ valid: true, issues: [] });
      expect(skill.body).toContain("## CRBN Workspace & Tool Execution Contract");
    }
    expect(totalBundledFiles).toBeGreaterThanOrEqual(350);
  });

  test("maps 100% of all 53 vendored marketingskills across BASELINE_COMPANY_AGENTS with zero orphaned skills", () => {
    const allSlugs = listAllVendoredMarketingSkillSlugs();
    const assignedNames = new Set<string>();
    for (const agent of BASELINE_COMPANY_AGENTS) {
      for (const s of agent.defaultSkills ?? []) {
        assignedNames.add(s.name);
      }
    }
    const unassigned = allSlugs.filter((slug) => !assignedNames.has(slug));
    expect(unassigned).toEqual([]);
  });

  test("rejects vendor lock-in leaks, agency promo URLs, missing bundled references, and unattached sibling links", () => {
    const leakySkill: InlineAgentSkill = {
      name: "leaky-skill",
      description: "Test skill",
      body: [
        "Call gooseworks:brand_read and https://mcp.gooseworks.ai/mcp.",
        "Visit https://magistermarketing.com and [guide](references/missing-doc.md).",
        "Also open ../unattached-sibling/SKILL.md.",
      ].join("\n"),
    };

    const single = lintCatalogSkill(leakySkill);
    expect(single.valid).toBe(false);
    expect(single.issues.some((i) => i.includes("gooseworks:* MCP"))).toBe(true);
    expect(single.issues.some((i) => i.includes("mcp.gooseworks.ai"))).toBe(true);
    expect(single.issues.some((i) => i.includes("Magister agency promo"))).toBe(true);
    expect(single.issues.some((i) => i.includes("references/missing-doc.md"))).toBe(true);

    const pack = lintSkillPack([leakySkill]);
    expect(pack.issues.some((i) => i.includes("../unattached-sibling/SKILL.md"))).toBe(true);
  });

  test("validates Growth (23), Copywriter (13), Creative (6), Sales (7), and Product GTM (7) verbatim skill packs", () => {
    expect(lintSkillPack(SHARED_FOUNDATION_SKILLS)).toEqual({ valid: true, issues: [] });
    expect(lintSkillPack(GROWTH_AGENT_SKILLS)).toEqual({ valid: true, issues: [] });
    expect(GROWTH_AGENT_SKILLS).toHaveLength(23);

    expect(lintSkillPack(COPYWRITER_AGENT_SKILLS)).toEqual({ valid: true, issues: [] });
    expect(COPYWRITER_AGENT_SKILLS).toHaveLength(13);

    expect(lintSkillPack(CREATIVE_AGENT_SKILLS)).toEqual({ valid: true, issues: [] });
    expect(CREATIVE_AGENT_SKILLS).toHaveLength(6);
    const adCreative = CREATIVE_AGENT_SKILLS.find((s) => s.name === "ad-creative")!;
    expect((adCreative.files?.length ?? 0) >= 11).toBe(true);
    expect(adCreative.files?.some((f) => f.path === "references/imessage-video-ads.md")).toBe(true);
    expect(adCreative.files?.some((f) => f.path === "references/static-ad-templates.md")).toBe(true);

    expect(lintSkillPack(SALES_AGENT_SKILLS)).toEqual({ valid: true, issues: [] });
    expect(SALES_AGENT_SKILLS).toHaveLength(7);

    expect(lintSkillPack(PRODUCT_GTM_SKILLS)).toEqual({ valid: true, issues: [] });
    expect(PRODUCT_GTM_SKILLS).toHaveLength(7);
  });

  test("Phase MS-3: auto-seeds .agents/product-marketing.md and .agents/brand.md (create-if-missing) and enforces narrow write ACLs", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-ms3-seed-"));
    try {
      await fs.writeFile(
        path.join(tmpDir, ".80degrees_meta.json"),
        JSON.stringify({ initialPrompt: "Build DentFlow: 2-way SMS reminders for dental clinics" }),
        "utf-8"
      );
      await materializeLocalWorkspaceContext({
        projectPath: tmpDir,
        projectName: "dentflow",
        force: true,
      });

      const pmPath = path.join(tmpDir, ".agents", "product-marketing.md");
      const brandPath = path.join(tmpDir, ".agents", "brand.md");
      const pmContent = await fs.readFile(pmPath, "utf-8");
      const brandContent = await fs.readFile(brandPath, "utf-8");

      expect(pmContent).toContain("# Product Marketing Context");
      expect(pmContent).toContain("**Document version:** v1");
      expect(pmContent).toContain("dental clinics");
      expect(brandContent).toContain("# Brand & Visual Guidelines");

      // Create-if-missing invariant: subsequent syncs preserve user/agent v2 edits
      await fs.writeFile(pmPath, "# Product Marketing Context\n\n**Document version:** v2\nCustom positioning.", "utf-8");
      await materializeLocalWorkspaceContext({
        projectPath: tmpDir,
        projectName: "dentflow",
        force: true,
      });
      const afterResync = await fs.readFile(pmPath, "utf-8");
      expect(afterResync).toContain("**Document version:** v2");
      expect(afterResync).toContain("Custom positioning.");

      // Narrow ACL: marketing/product leads may update .agents/product-marketing.md & brand.md, but NEVER .agents/skills/*
      expect(checkWorkspaceWriteScope(".agents/product-marketing.md", "product").allowed).toBe(true);
      expect(checkWorkspaceWriteScope(".agents/brand.md", "creative").allowed).toBe(true);
      expect(checkWorkspaceWriteScope(".agents/skills/solid/SKILL.md", "growth").allowed).toBe(false);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  test("Phase A-0: seeds all 14 canonical sections, unlocks .agents/* state subpaths, resolves cross-skill reads, materializes conversion-tracking scripts, and attaches Engineering Agent skills", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-a0-verify-"));
    try {
      await fs.writeFile(
        path.join(tmpDir, ".80degrees_meta.json"),
        JSON.stringify({ initial_prompt: "Build DentFlow: 2-way SMS reminders for dental clinics" }),
        "utf-8"
      );
      await materializeLocalWorkspaceContext({
        projectPath: tmpDir,
        projectName: "dentflow",
        force: true,
      });

      // 1. All 14 canonical Corey Haines product-marketing sections exist on initial seed
      const pmContent = await fs.readFile(path.join(tmpDir, ".agents", "product-marketing.md"), "utf-8");
      for (const heading of [
        "## Product Overview",
        "## Target Audience",
        "## Personas",
        "## Problems & Pain Points",
        "## Competitive Landscape",
        "## Differentiation",
        "## Objections",
        "## Switching Dynamics",
        "## Customer Language",
        "## Brand Voice",
        "## Proof Points",
        "## Goals",
        "## Paid Ads (optional)",
        "## Learnings",
        "## Changelog",
      ]) {
        expect(pmContent).toContain(heading);
      }

      // 2. All 7+ .agents/* marketing state subpaths are writable while .agents/skills/* & .agents/plugins/* stay blocked
      const executor = new LocalWorkspaceExecutor({
        projectPath: tmpDir,
        projectName: "dentflow",
      });
      for (const allowedRel of [
        ".agents/voice/founder.md",
        ".agents/advisors/david-ogilvy.md",
        ".agents/listening-sources.md",
        ".agents/media-list.md",
        ".agents/loops/weekly-seo.json",
        ".agents/outbound/batch-1.csv",
        ".agents/seo/reports/2026-12-05.md",
        ".agents/teardowns/savvycal/moves.csv",
        ".agents/inputs/reviews/g2.md",
        ".agents/outputs/2026-12-05/ad-batch.md",
      ]) {
        const wr = await executor.execute({
          tool: "write",
          actorAgentId: "growth",
          input: { path: allowedRel, content: `ok:${allowedRel}` },
        });
        expect(wr.ok).toBe(true);
      }
      for (const blockedRel of [
        ".agents/skills/malicious/SKILL.md",
        ".agents/plugins/marketplace.json",
        "src/App.tsx",
      ]) {
        const blocked = await executor.execute({
          tool: "write",
          actorAgentId: "growth",
          input: { path: blockedRel, content: "nope" },
        });
        expect(blocked.ok).toBe(false);
      }

      // 3. Cross-role sibling skill & reference read resolution works seamlessly for any role
      const siblingSkillRead = await executor.execute({
        tool: "read",
        actorAgentId: "growth",
        input: { path: "../copywriting/SKILL.md" },
      });
      expect(siblingSkillRead.ok).toBe(true);
      expect(siblingSkillRead.content[0]?.text).toContain("# Copywriting");

      const dotAgentsSkillRefRead = await executor.execute({
        tool: "read",
        actorAgentId: "copywriter",
        input: { path: ".agents/skills/social/references/listening-sources-template.md" },
      });
      expect(dotAgentsSkillRefRead.ok).toBe(true);
      expect((dotAgentsSkillRefRead.content[0]?.text || "").length).toBeGreaterThan(100);

      // 4. Docker-safe script overrides + materialized .80degrees/tools/conversion-tracking/scripts/build_recipe.py
      const remSkill = loadVendoredMarketingSkill("reverse-engineer-marketing");
      expect(remSkill.body.startsWith("> **CRBN Native Teardown Override")).toBe(true);
      expect(remSkill.body).toContain('crbn_research({ source: "teardown"');

      const ctSkill = loadVendoredMarketingSkill("conversion-tracking");
      expect(ctSkill.body.startsWith("> **CRBN Workspace Path Note")).toBe(true);
      const checkScriptRes = await executor.execute({
        tool: "bash",
        actorAgentId: "growth",
        input: {
          command: "python3 company/.tools/conversion-tracking/scripts/check_recipes.py",
        },
      });
      expect(checkScriptRes.ok).toBe(true);

      // 5. Built-in Engineering Agent materializes a clean 6-skill parent bundle wired into Settings
      const bundleDir = ensureEngineeringSkillsBundleDir();
      const entries = (await fs.readdir(bundleDir)).filter((n) => !n.startsWith(".")).sort();
      expect(entries).toEqual([
        "conversion-tracking",
        "cro",
        "paywalls",
        "schema",
        "seo-audit",
        "signup",
      ]);
      const engSettings = await buildEngineeringSessionSettings(tmpDir);
      expect(cfgSkillsCustomDirectories.get(engSettings)).toContain(bundleDir);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });
});
