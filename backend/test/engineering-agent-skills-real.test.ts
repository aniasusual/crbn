import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, test } from "bun:test";
import {
  AgentRegistry,
  createAgentSession,
  SessionManager,
} from "../../pi-harness/packages/coding-agent/src/index";
import {
  autocompleteEngineeringAtToken,
  buildEngineeringSessionSettings,
  listEngineeringSlashCommands,
} from "../src/engineering-commands";
import { SessionBridge } from "../src/session-bridge";
import { BASELINE_COMPANY_AGENTS } from "../src/company/templates";
import {
  ENGINEERING_MARKETING_SKILL_SLUGS,
  ensureEngineeringSkillsBundleDir,
  loadVendoredMarketingSkill,
} from "../src/company/skills-catalog/loader";

describe("Real Non-Mocked Engineering Agent & 10-Agent Prompt Parity Verification", () => {
  test("10/10 baseline Agenta company agents explicitly name 100% of their attached defaultSkills and .agents/* context in instructionsPrompt", () => {
    expect(BASELINE_COMPANY_AGENTS).toHaveLength(10);

    let totalVerifiedSkills = 0;
    for (const agent of BASELINE_COMPANY_AGENTS) {
      const prompt = agent.instructionsPrompt("DentFlow", "2-way SMS recall for dental clinics");
      const skills = agent.defaultSkills ?? [];
      expect(skills.length).toBeGreaterThan(0);

      for (const skill of skills) {
        expect(prompt).toContain(skill.name);
        totalVerifiedSkills += 1;
      }

      if (["ops", "product", "growth", "copywriter", "creative", "sales", "support", "finance"].includes(agent.id)) {
        expect(prompt).toContain(".agents/product-marketing.md");
      }
      if (["product", "growth", "copywriter", "creative"].includes(agent.id)) {
        expect(prompt).toContain(".agents/brand.md");
      }
    }

    // 3 (ops) + 8 (product) + 1 (changelog) + 2 (qa) + 23 (growth) + 13 (copywriter) + 6 (creative) + 7 (sales) + 3 (support) + 6 (finance) = 72
    expect(totalVerifiedSkills).toBe(72);
  });

  test("Agenta wire bundled references rewrite ../../<sibling>/ links to skills/<sibling>/ while preserving local ../assets/ links", () => {
    const ads = loadVendoredMarketingSkill("ads");
    const creativeResearchRef = ads.files?.find(
      (f) => f.path === "references/creative-research-automation.md"
    );
    expect(creativeResearchRef).toBeDefined();
    expect(creativeResearchRef!.content).not.toContain("../../ad-creative/SKILL.md");
    expect(creativeResearchRef!.content).toContain("](skills/ad-creative/SKILL.md)");
    expect(creativeResearchRef!.content).toContain("](skills/competitor-profiling/SKILL.md)");

    // Local relative asset link inside the same skill (`../assets/...`) stays untouched
    const adCreative = loadVendoredMarketingSkill("ad-creative");
    const reviewPageRef = adCreative.files?.find(
      (f) => f.path === "references/creative-review-page.md"
    );
    expect(reviewPageRef).toBeDefined();
    expect(reviewPageRef!.content).toContain("](../assets/creative-review-template.html)");
  });

  test("Engineering Agent loads all 6 skills in a REAL createAgentSession(), preserves skillsReloadable on reload(), resolves cross-skill host links, and powers cold + warm slash/@skill:// autocomplete", async () => {
    const tmpProject = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-real-eng-session-"));
    const tmpAgentDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-real-eng-agentdir-"));

    try {
      await fs.writeFile(
        path.join(tmpProject, "package.json"),
        JSON.stringify({ name: "dentflow-app", private: true }),
        "utf-8"
      );

      // 1. Cold (session: null) slash commands & @skill:// autocomplete include all 6 skills
      const coldCommands = await listEngineeringSlashCommands({
        session: null,
        projectPath: tmpProject,
      });
      const coldCommandNames = new Set(coldCommands.map((c) => c.name));
      for (const slug of ENGINEERING_MARKETING_SKILL_SLUGS) {
        expect(
          coldCommandNames.has(`skill:${slug}`) || coldCommandNames.has(slug)
        ).toBe(true);
      }

      const coldAtSkills = await autocompleteEngineeringAtToken({
        projectPath: tmpProject,
        query: "@skill://",
        session: null,
        limit: 100,
      });
      const coldSkillUris = new Set(coldAtSkills.map((i) => i.value));
      for (const slug of ENGINEERING_MARKETING_SKILL_SLUGS) {
        expect(coldSkillUris.has(`skill://${slug}`)).toBe(true);
      }

      // 2. Every markdown link inside the 6 materialized Engineering skills + their references resolves on host disk
      const bundleDir = ensureEngineeringSkillsBundleDir();
      const mdLinkRe = /\]\(([^)#\s]+\.(?:md|html|js|py|json))(?:#[^)]*)?\)/g;
      for (const slug of ENGINEERING_MARKETING_SKILL_SLUGS) {
        const skillDir = path.join(bundleDir, slug);
        const skillMd = await fs.readFile(path.join(skillDir, "SKILL.md"), "utf-8");
        expect(skillMd).not.toContain("](../");
        for (const m of skillMd.matchAll(mdLinkRe)) {
          const target = m[1]!;
          if (/^(?:https?:|skill:|mailto:)/i.test(target)) continue;
          const resolved = path.isAbsolute(target) ? target : path.resolve(skillDir, target);
          expect(fsSync.existsSync(resolved)).toBe(true);
        }
      }

      // 3. REAL pi-harness createAgentSession() (zero mocks!)
      const sessionSettings = await buildEngineeringSessionSettings(tmpProject);
      const bridge = new SessionBridge(() => {});
      const appendSystemPrompt = bridge.buildEngineeringGrowthSkillsSystemPrompt();
      const sessionManager = await SessionManager.continueRecent(tmpProject);

      const { session } = await createAgentSession({
        cwd: tmpProject,
        agentDir: tmpAgentDir,
        settings: sessionSettings,
        sessionManager,
        appendSystemPrompt,
        bindProcessState: false,
        disableExtensionDiscovery: true,
        agentRegistry: new AgentRegistry(),
        agentId: "agent_real_verify",
      });

      try {
        const loadedNames = session.skills.map((s) => s.name);
        for (const slug of ENGINEERING_MARKETING_SKILL_SLUGS) {
          expect(loadedNames).toContain(slug);
        }
        // Unrelated non-engineering marketing skills do NOT bloat Engineering Agent's prompt
        expect(loadedNames).not.toContain("cold-email");
        expect(loadedNames).not.toContain("influencer-marketing");

        // Real rendered system prompt array contains `<skills>`, all 6 skills, and our GTM routing guide
        const fullPromptText = Array.isArray(session.systemPrompt)
          ? session.systemPrompt.join("\n\n")
          : String(session.systemPrompt);
        expect(fullPromptText).toContain("<skills>");
        expect(fullPromptText).toContain("# Built-In Product, SEO, CRO & Conversion Engineering Skills");
        for (const slug of ENGINEERING_MARKETING_SKILL_SLUGS) {
          expect(fullPromptText).toContain(`- ${slug}:`);
          expect(fullPromptText).toContain(`skill://${slug}`);
        }

        // Warm slash commands & @skill:// autocomplete work against the live AgentSession
        const warmCommands = await listEngineeringSlashCommands({
          session,
          projectPath: tmpProject,
        });
        const warmNames = new Set(warmCommands.map((c) => c.name));
        for (const slug of ENGINEERING_MARKETING_SKILL_SLUGS) {
          expect(warmNames.has(`skill:${slug}`) || warmNames.has(slug)).toBe(true);
        }

        const warmAtSkills = await autocompleteEngineeringAtToken({
          projectPath: tmpProject,
          query: "@skill://conversion",
          session,
        });
        expect(warmAtSkills.some((i) => i.value === "skill://conversion-tracking")).toBe(true);

        // Reloading the session (same path used by Marketplace plugin installation) keeps all 6 skills intact
        await session.reload();
        const postReloadNames = session.skills.map((s) => s.name);
        for (const slug of ENGINEERING_MARKETING_SKILL_SLUGS) {
          expect(postReloadNames).toContain(slug);
        }

        // Project directory stays 100% clean (no untracked .agents/skills clutter written into user repo)
        const projectFiles = await fs.readdir(tmpProject);
        expect(projectFiles).toEqual(["package.json"]);
      } finally {
        await session.dispose();
      }
    } finally {
      await fs.rm(tmpProject, { recursive: true, force: true }).catch(() => {});
      await fs.rm(tmpAgentDir, { recursive: true, force: true }).catch(() => {});
    }
  });
});
