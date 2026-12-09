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

export interface InlineSkillValidationResult {
  valid: boolean;
  issues: string[];
}

export const INLINE_SKILL_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const INLINE_SKILL_NAME_MAX = 64;
export const INLINE_SKILL_DESCRIPTION_MAX = 1024;
export const INLINE_SKILL_BODY_MAX = 50_000;
export const INLINE_SKILL_FILE_PATH_MAX = 255;
export const INLINE_SKILL_FILE_CONTENT_MAX = 200_000;

function codePointLength(value: string): number {
  return [...value].length;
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
