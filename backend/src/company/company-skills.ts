import { loadCatalogSkill, loadCatalogSkills } from "./skills-catalog/loader";

export interface InlineAgentSkillFile {
  path: string;
  content: string;
  executable?: boolean;
}

export interface InlineAgentSkill {
  name: string;
  description: string;
  body: string;
  files?: readonly InlineAgentSkillFile[];
  disable_model_invocation?: boolean;
  allow_executable_files?: boolean;
}

export const INLINE_SKILL_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const INLINE_SKILL_NAME_MAX = 64;
export const INLINE_SKILL_DESCRIPTION_MAX = 1024;
export const INLINE_SKILL_BODY_MAX = 50_000;
export const INLINE_SKILL_FILE_PATH_MAX = 255;
export const INLINE_SKILL_FILE_CONTENT_MAX = 200_000;

/**
 * Stock Agenta template skills (`seo-content-agent`, `outbound-prospecting`) that assume
 * Agenta's `00-context/` + `apps/seo-workspace/` folder layout and conflict with CRBN's
 * `company/*` workspace contract.
 */
export const STOCK_CONFLICTING_TEMPLATE_SKILLS: Record<string, true> = {
  "learn-business-context": true,
  "market-competitor-research": true,
  "technical-seo-audit": true,
  "content-planning": true,
  "content-briefing": true,
  "content-production": true,
  "editorial-seo-review": true,
  "content-refresh": true,
  "prospect-research": true,
};

export const RETIRED_SYSTEM_INLINE_SKILLS: Record<string, true> = {
  "product-marketing-context": true,
  "competitor-marketing-teardown": true,
  "seo-geo-and-pseo": true,
  "paid-acquisition-and-roas": true,
  "cro-and-experimentation": true,
  "conversion-and-social-copy": true,
  "lifecycle-email-sequences": true,
  "ad-creative-and-policy-gate": true,
  "static-ad-and-carousel-craft": true,
  "icp-prospecting-and-battlecards": true,
  "outbound-sequences-and-compliance": true,
  "customer-voc-and-pricing": true,
  "churn-and-cancellation-save": true,
};
export const PRODUCT_GTM_SKILL_SLUGS = [
  "product-marketing",
  "customer-research",
  "onboarding",
  "signup",
  "paywalls",
  "pricing",
  "marketing-council",
] as const;

export const GROWTH_SKILL_SLUGS = [
  "product-marketing",
  "marketing-plan",
  "marketing-ideas",
  "marketing-loops",
  "reverse-engineer-marketing",
  "ads",
  "seo-audit",
  "ai-seo",
  "programmatic-seo",
  "site-architecture",
  "schema",
  "link-building",
  "competitors",
  "directory-submissions",
  "aso",
  "cro",
  "ab-testing",
  "analytics",
  "attribution",
  "conversion-tracking",
  "free-tools",
  "referrals",
  "co-marketing",
] as const;

export const COPYWRITER_SKILL_SLUGS = [
  "product-marketing",
  "copywriting",
  "copy-editing",
  "marketing-psychology",
  "content-strategy",
  "social",
  "emails",
  "sms",
  "launch",
  "lead-magnets",
  "community-marketing",
  "public-relations",
  "popups",
] as const;

export const CREATIVE_SKILL_SLUGS = [
  "product-marketing",
  "ad-creative",
  "video",
  "image",
  "influencer-marketing",
  "story-video-director",
] as const;

export const SALES_SKILL_SLUGS = [
  "product-marketing",
  "prospecting",
  "cold-email",
  "sales-enablement",
  "offers",
  "events",
  "competitor-profiling",
] as const;

export const SHARED_FOUNDATION_SKILLS: readonly InlineAgentSkill[] = loadCatalogSkills([
  "product-marketing",
]);
export const OPS_AGENT_SKILLS: readonly InlineAgentSkill[] = loadCatalogSkills([
  "chief-of-staff-orchestration",
  "write-founder-report",
  "run-memory",
]);
export const PRODUCT_GTM_SKILLS: readonly InlineAgentSkill[] =
  loadCatalogSkills(PRODUCT_GTM_SKILL_SLUGS);
export const PRODUCT_AGENT_SKILLS: readonly InlineAgentSkill[] = loadCatalogSkills([
  ...PRODUCT_GTM_SKILL_SLUGS,
  "prd-and-roadmap-spec",
]);
export const CHANGELOG_AGENT_SKILLS: readonly InlineAgentSkill[] = loadCatalogSkills([
  "release-notes-and-docs-sync",
]);
export const QA_AGENT_SKILLS: readonly InlineAgentSkill[] = loadCatalogSkills([
  "code-security-and-preview-audit",
  "write-founder-report",
]);
export const GROWTH_AGENT_SKILLS: readonly InlineAgentSkill[] =
  loadCatalogSkills(GROWTH_SKILL_SLUGS);
export const COPYWRITER_AGENT_SKILLS: readonly InlineAgentSkill[] =
  loadCatalogSkills(COPYWRITER_SKILL_SLUGS);
export const STORY_VIDEO_DIRECTOR_SKILL: InlineAgentSkill = loadCatalogSkill(
  "story-video-director"
);
export const CREATIVE_AGENT_SKILLS: readonly InlineAgentSkill[] =
  loadCatalogSkills(CREATIVE_SKILL_SLUGS);
export const SALES_AGENT_SKILLS: readonly InlineAgentSkill[] =
  loadCatalogSkills(SALES_SKILL_SLUGS);
export const SUPPORT_AGENT_SKILLS: readonly InlineAgentSkill[] = loadCatalogSkills([
  "code-grounded-triage",
  "churn-prevention",
  "write-founder-report",
]);
export const FINANCE_AGENT_SKILLS: readonly InlineAgentSkill[] = loadCatalogSkills([
  "revops",
  "pricing",
  "unit-economics-and-revops",
  "codebase-legal-and-privacy-audit",
  "write-founder-report",
  "run-memory",
]);

function codePointLength(value: string): number {
  return [...value].length;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isValidInlineSkillFilePath(relPath: unknown): relPath is string {
  if (typeof relPath !== "string" || !relPath) return false;
  if (codePointLength(relPath) > INLINE_SKILL_FILE_PATH_MAX) return false;
  if (relPath.startsWith("/") || relPath.endsWith("/") || relPath.includes("\\")) return false;
  const segments = relPath.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") return false;
  }
  if (segments.length === 1 && segments[0]!.toLowerCase() === "skill.md") {
    return false;
  }
  return true;
}

export interface InlineSkillValidationResult {
  valid: boolean;
  issues: string[];
}

/**
 * Validates an inline skill package against Agenta's exact `WireSkill` / `SkillTemplate` caps
 * (`agenta/services/runner/src/engines/skills.ts` & `agenta/api/oss/src/core/skills/parser.py`).
 */
export function validateInlineAgentSkill(skill: InlineAgentSkill): InlineSkillValidationResult {
  const issues: string[] = [];
  const name = typeof skill?.name === "string" ? skill.name : "";
  if (!name || codePointLength(name) > INLINE_SKILL_NAME_MAX || !INLINE_SKILL_NAME_RE.test(name)) {
    issues.push(
      `Invalid skill name '${name}' (must match ${INLINE_SKILL_NAME_RE} and be <= ${INLINE_SKILL_NAME_MAX} chars).`
    );
  }

  const description = typeof skill?.description === "string" ? skill.description : "";
  if (!description.trim()) {
    issues.push(`Skill '${name || "<unnamed>"}' requires a non-empty description.`);
  } else if (codePointLength(description) > INLINE_SKILL_DESCRIPTION_MAX) {
    issues.push(
      `Skill '${name}' description exceeds ${INLINE_SKILL_DESCRIPTION_MAX} code points (${codePointLength(
        description
      )}).`
    );
  }

  const body = typeof skill?.body === "string" ? skill.body : "";
  if (!body.trim()) {
    issues.push(`Skill '${name || "<unnamed>"}' requires a non-empty SKILL.md body.`);
  } else if (codePointLength(body) > INLINE_SKILL_BODY_MAX) {
    issues.push(
      `Skill '${name}' body exceeds ${INLINE_SKILL_BODY_MAX} code points (${codePointLength(body)}).`
    );
  }

  if (skill?.files !== undefined) {
    if (!Array.isArray(skill.files)) {
      issues.push(`Skill '${name}' files must be an array.`);
    } else {
      const seenPaths = new Set<string>();
      for (const file of skill.files) {
        const fPath = file?.path;
        if (!isValidInlineSkillFilePath(fPath)) {
          issues.push(`Skill '${name}' has invalid bundled file path '${String(fPath)}'.`);
          continue;
        }
        const lowerPath = fPath.toLowerCase();
        if (seenPaths.has(lowerPath)) {
          issues.push(`Skill '${name}' has duplicate bundled file path '${fPath}'.`);
        }
        seenPaths.add(lowerPath);

        if (typeof file?.content !== "string") {
          issues.push(`Skill '${name}' file '${fPath}' content must be a UTF-8 string.`);
        } else if (codePointLength(file.content) > INLINE_SKILL_FILE_CONTENT_MAX) {
          issues.push(
            `Skill '${name}' file '${fPath}' exceeds ${INLINE_SKILL_FILE_CONTENT_MAX} code points (${codePointLength(
              file.content
            )}).`
          );
        }
      }
    }
  }

  return { valid: issues.length === 0, issues };
}

export function cloneInlineAgentSkill(skill: InlineAgentSkill): Record<string, unknown> {
  const cloned: Record<string, unknown> = {
    name: skill.name,
    description: skill.description,
    body: skill.body,
  };
  if (Array.isArray(skill.files) && skill.files.length > 0) {
    cloned.files = skill.files.map((f) => ({
      path: f.path,
      content: f.content,
      ...(f.executable ? { executable: true } : {}),
    }));
  }
  if (skill.disable_model_invocation) {
    cloned.disable_model_invocation = true;
  }
  if (skill.allow_executable_files) {
    cloned.allow_executable_files = true;
  }
  return cloned;
}

export function cloneInlineAgentSkills(
  skills: readonly InlineAgentSkill[] | undefined
): Array<Record<string, unknown>> {
  if (!skills || skills.length === 0) return [];
  return skills.map((s) => cloneInlineAgentSkill(s));
}

export function extractSkillEntryCanonicalName(entry: unknown): string | undefined {
  if (!isPlainRecord(entry)) return undefined;
  if (typeof entry.name === "string" && entry.name.trim()) {
    return entry.name.trim().toLowerCase();
  }
  const embed = isPlainRecord(entry["@ag.embed"]) ? entry["@ag.embed"] : undefined;
  const refs = embed && isPlainRecord(embed["@ag.references"]) ? embed["@ag.references"] : undefined;
  if (!refs) return undefined;
  const wf = isPlainRecord(refs.workflow)
    ? refs.workflow
    : isPlainRecord(refs.workflow_revision)
    ? refs.workflow_revision
    : undefined;
  if (!wf) return undefined;
  if (typeof wf.name === "string" && wf.name.trim()) {
    return wf.name.trim().toLowerCase();
  }
  if (typeof wf.slug === "string" && wf.slug.trim()) {
    const rawSlug = wf.slug.trim().toLowerCase();
    return rawSlug.replace(/-[0-9a-f]{4,12}$/, "");
  }
  return undefined;
}

export function stripConflictingStockTemplateSkills(
  existingSkills: unknown[] | undefined,
  desiredDefaults?: readonly InlineAgentSkill[]
): unknown[] {
  if (!Array.isArray(existingSkills) || existingSkills.length === 0) return [];
  const desiredSet = desiredDefaults
    ? new Set(desiredDefaults.map((d) => d.name.toLowerCase()))
    : null;
  return existingSkills.filter((entry) => {
    if (!isPlainRecord(entry)) return true;
    const canonical = extractSkillEntryCanonicalName(entry);
    if (!canonical) return true;
    if (Object.hasOwn(RETIRED_SYSTEM_INLINE_SKILLS, canonical)) return false;
    if (
      desiredSet &&
      (canonical === "write-founder-report" || canonical === "run-memory") &&
      !desiredSet.has(canonical)
    ) {
      return false;
    }
    if ("@ag.embed" in entry && Object.hasOwn(STOCK_CONFLICTING_TEMPLATE_SKILLS, canonical)) {
      return false;
    }
    return true;
  });
}

export interface MergeDefaultSkillsOptions {
  syncSystemManagedDefaults?: boolean;
}

export function mergeDefaultAgentSkills(
  existingSkills: unknown[] | undefined,
  defaultSkills: readonly InlineAgentSkill[] | undefined,
  options?: MergeDefaultSkillsOptions
): unknown[] {
  const current = Array.isArray(existingSkills) ? [...existingSkills] : [];
  if (!defaultSkills || defaultSkills.length === 0) return current;

  const defaultByName = new Map<string, InlineAgentSkill>();
  for (const defSkill of defaultSkills) {
    defaultByName.set(defSkill.name.trim().toLowerCase(), defSkill);
  }

  const seenNames = new Set<string>();
  const updated = current.map((entry) => {
    const canonical = extractSkillEntryCanonicalName(entry);
    if (!canonical) return entry;
    seenNames.add(canonical);
    if (
      options?.syncSystemManagedDefaults &&
      isPlainRecord(entry) &&
      !("@ag.embed" in entry) &&
      defaultByName.has(canonical)
    ) {
      return cloneInlineAgentSkill(defaultByName.get(canonical)!);
    }
    return entry;
  });

  for (const defSkill of defaultSkills) {
    const key = defSkill.name.trim().toLowerCase();
    if (!seenNames.has(key)) {
      updated.push(cloneInlineAgentSkill(defSkill));
      seenNames.add(key);
    }
  }
  return updated;
}
