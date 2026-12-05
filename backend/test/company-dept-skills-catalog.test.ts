import { describe, expect, test } from "bun:test";
import { skillDraftError } from "../../frontend/src/components/company/AgentaSkillsSection.jsx";
import {
  CHANGELOG_AGENT_SKILLS,
  FINANCE_AGENT_SKILLS,
  OPS_AGENT_SKILLS,
  PRODUCT_AGENT_SKILLS,
  QA_AGENT_SKILLS,
  SUPPORT_AGENT_SKILLS,
} from "../src/company/company-skills";
import { lintSkillPack } from "../src/company/skills-catalog/loader";
import { BASELINE_COMPANY_AGENTS } from "../src/company/templates";

describe("Department Skills Catalog — Task 4 Non-Marketing Roles", () => {
  test("Phase 4.1: validates Chief of Staff (ops) and Product Lead (product) multi-file skill packs", () => {
    expect(lintSkillPack(OPS_AGENT_SKILLS)).toEqual({ valid: true, issues: [] });
    expect(OPS_AGENT_SKILLS.map((s) => s.name)).toEqual([
      "chief-of-staff-orchestration",
      "write-founder-report",
      "run-memory",
    ]);

    expect(lintSkillPack(PRODUCT_AGENT_SKILLS)).toEqual({ valid: true, issues: [] });
    expect(PRODUCT_AGENT_SKILLS.map((s) => s.name)).toEqual([
      "product-marketing",
      "customer-research",
      "onboarding",
      "signup",
      "paywalls",
      "pricing",
      "marketing-council",
      "prd-and-roadmap-spec",
    ]);
  });

  test("Phase 4.2: validates QA & Security (qa) and Release Manager (changelog) multi-file skill packs", () => {
    expect(lintSkillPack(QA_AGENT_SKILLS)).toEqual({ valid: true, issues: [] });
    expect(QA_AGENT_SKILLS.map((s) => s.name)).toEqual([
      "code-security-and-preview-audit",
      "write-founder-report",
    ]);

    expect(lintSkillPack(CHANGELOG_AGENT_SKILLS)).toEqual({ valid: true, issues: [] });
    expect(CHANGELOG_AGENT_SKILLS.map((s) => s.name)).toEqual([
      "release-notes-and-docs-sync",
    ]);
  });

  test("Phase 4.3: validates Support (support) and Finance & Legal Ops (finance) multi-file skill packs", () => {
    expect(lintSkillPack(SUPPORT_AGENT_SKILLS)).toEqual({ valid: true, issues: [] });
    expect(SUPPORT_AGENT_SKILLS.map((s) => s.name)).toEqual([
      "code-grounded-triage",
      "churn-prevention",
      "write-founder-report",
    ]);

    expect(lintSkillPack(FINANCE_AGENT_SKILLS)).toEqual({ valid: true, issues: [] });
    expect(FINANCE_AGENT_SKILLS.map((s) => s.name)).toEqual([
      "revops",
      "pricing",
      "unit-economics-and-revops",
      "codebase-legal-and-privacy-audit",
      "write-founder-report",
      "run-memory",
    ]);
  });

  test("Phase 4.4: 100% of BASELINE_COMPANY_AGENTS (10/10) carry validated multi-file defaultSkills with zero stub roles", () => {
    expect(BASELINE_COMPANY_AGENTS).toHaveLength(10);
    for (const agent of BASELINE_COMPANY_AGENTS) {
      expect(agent.defaultSkills).toBeDefined();
      expect((agent.defaultSkills?.length ?? 0) >= 1).toBe(true);
      expect(lintSkillPack(agent.defaultSkills!)).toEqual({ valid: true, issues: [] });
      for (const skill of agent.defaultSkills!) {
        expect(skillDraftError(skill)).toBeUndefined();
      }
    }
  });
});
