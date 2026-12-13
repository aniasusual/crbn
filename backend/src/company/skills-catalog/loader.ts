import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as yaml from "yaml";
import {
  validateInlineAgentSkill,
  type InlineAgentSkill,
  type InlineAgentSkillFile,
  type InlineSkillValidationResult,
} from "./skill-validator";
import { getSkillsRoot } from "../../prompts/loader";

const LOCAL_DESCRIPTION_MAX = 1024;

export const CURRENT_SKILLS_CATALOG_VERSION = 3;

export const SKILLS_ROOT = getSkillsRoot();
export const FIRST_PARTY_SKILLS_ROOT = path.join(SKILLS_ROOT, "first-party");
export const SKILL_OVERLAYS_ROOT = path.join(SKILLS_ROOT, "overlays");
export const VENDORED_MARKETINGSKILLS_ROOT = path.join(
  SKILLS_ROOT,
  "vendor",
  "marketingskills",
  "skills"
);

export const ENGINEERING_MARKETING_SKILL_SLUGS = [
  "schema",
  "conversion-tracking",
  "seo-audit",
  "cro",
  "signup",
  "paywalls",
] as const;

export function getEngineeringMarketingSkillDirs(): string[] {
  return ENGINEERING_MARKETING_SKILL_SLUGS.map((slug) =>
    path.join(VENDORED_MARKETINGSKILLS_ROOT, slug)
  ).filter((dir) => fs.existsSync(path.join(dir, "SKILL.md")));
}

const FORBIDDEN_CATALOG_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "gooseworks:* MCP tool reference", pattern: /\bgooseworks:[a-z0-9_]+/i },
  { label: "mcp.gooseworks.ai URL", pattern: /mcp(?:\.growth)?\.gooseworks\.ai/i },
  { label: "api.gooseworks.ai URL", pattern: /api\.gooseworks\.ai/i },
  { label: "unadapted gooseworks-local/ path", pattern: /gooseworks-local\//i },
  { label: "unadapted gooseworks-reports/ path", pattern: /gooseworks-reports\//i },
  { label: "Magister agency promo URL", pattern: /magistermarketing\.com/i },
  { label: "Conversion Factory agency promo URL", pattern: /conversionfactory\.co/i },
  {
    label: "dead marketingskills tools/REGISTRY link",
    pattern: /coreyhaines31\/marketingskills\/blob\/main\/tools\//i,
  },
];

const LOCAL_BUNDLED_FILE_LINK_RE =
  /\]\(((?:references|assets|scripts)\/[a-zA-Z0-9._/-]+)(?:#[^)]*)?\)/g;
const SIBLING_SKILL_VALIDATION_RE =
  /((?:\.\.\/)+([a-z0-9]+(?:-[a-z0-9]+)*)\/SKILL\.md|skills\/([a-z0-9]+(?:-[a-z0-9]+)*)\/SKILL\.md)\b/g;
const RELATIVE_SIBLING_MARKDOWN_LINK_RE =
  /\]\((?:\.\.\/)+([a-z0-9]+(?:-[a-z0-9]+)*)\/([^)#\s]+)(#[^)]*)?\)/g;

const overlayCache = new Map<string, string>();

function readSkillOverlay(relPath: string): string {
  const cached = overlayCache.get(relPath);
  if (cached !== undefined) return cached;
  const absPath = path.join(SKILL_OVERLAYS_ROOT, relPath);
  if (!fs.existsSync(absPath)) return "";
  const text = fs.readFileSync(absPath, "utf-8");
  overlayCache.set(relPath, text);
  return text;
}

function getEngineeringSkillPreamble(slug: string): string {
  const raw = readSkillOverlay(path.join("preambles", `engineering-${slug}.md`));
  if (!raw) return "";
  const conversionTrackingDir = path.join(VENDORED_MARKETINGSKILLS_ROOT, "conversion-tracking");
  const buildRecipePath = path.join(conversionTrackingDir, "scripts", "build_recipe.py");
  return raw
    .replaceAll("{{conversionTrackingDir}}", conversionTrackingDir)
    .replaceAll("{{buildRecipePath}}", buildRecipePath);
}


const cachedFirstPartySkills = new Map<string, InlineAgentSkill>();
const cachedMarketingSkills = new Map<string, InlineAgentSkill>();
let cachedFirstPartySlugSet: Set<string> | null = null;
let cachedAllSlugSet: Set<string> | null = null;
let cachedEngineeringSkillsBundleDir: string | null = null;

function getFirstPartySlugSet(): Set<string> {
  if (cachedFirstPartySlugSet) return cachedFirstPartySlugSet;
  if (!fs.existsSync(FIRST_PARTY_SKILLS_ROOT)) {
    cachedFirstPartySlugSet = new Set();
    return cachedFirstPartySlugSet;
  }
  const slugs = fs
    .readdirSync(FIRST_PARTY_SKILLS_ROOT, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        fs.existsSync(path.join(FIRST_PARTY_SKILLS_ROOT, entry.name, "SKILL.md"))
    )
    .map((entry) => entry.name)
    .sort();
  cachedFirstPartySlugSet = new Set(slugs);
  return cachedFirstPartySlugSet;
}
/**
 * Scrubs third-party sponsor/agency promotions and dead upstream `tools/REGISTRY.md` setup URLs
 * while keeping 100% of the upstream marketing frameworks, formulas, examples, and checklists verbatim.
 */
export function sanitizeUpstreamMarketingSkillMarkdown(raw: string): string {
  let out = raw;

  out = out.replace(/<!--\s*PARTNERS:START\s*-->[\s\S]*?<!--\s*PARTNERS:END\s*-->/gi, "");

  out = out.replace(
    /\[([^\]]+)\]\((?:https?:\/\/github\.com\/coreyhaines31\/marketingskills\/blob\/main\/|\.\.\/\.\.\/)?tools\/[^)]+\)/gi,
    "$1"
  );

  out = out
    .split(/\r?\n/)
    .filter((line) => {
      if (/marks a Verified Partner of this repository/i.test(line)) return false;
      if (/magistermarketing\.com|conversionfactory\.co|swipefiles\.com/i.test(line)) return false;
      if (/\b(?:Ploy|Converly|AISA|Omnia|Livestorm)\s*◆/.test(line)) return false;
      return true;
    })
    .join("\n");

  out = out.replace(/\s*◆/g, "");

  return out;
}

function rewriteSiblingLinksForAgentaWire(markdown: string): string {
  const validSlugs = getVendoredSlugSet();
  return markdown.replace(
    RELATIVE_SIBLING_MARKDOWN_LINK_RE,
    (full, siblingSlug: string, subRel: string, hash?: string) => {
      if (!validSlugs.has(siblingSlug)) return full;
      return `](skills/${siblingSlug}/${subRel}${hash ?? ""})`;
    }
  );
}

function rewriteSiblingLinksForHostEngineering(markdown: string): string {
  const validSlugs = getVendoredSlugSet();
  const normalizedRoot = VENDORED_MARKETINGSKILLS_ROOT.split(path.sep).join("/");
  return markdown.replace(
    RELATIVE_SIBLING_MARKDOWN_LINK_RE,
    (full, siblingSlug: string, subRel: string, hash?: string) => {
      if (!validSlugs.has(siblingSlug)) return full;
      return `](${normalizedRoot}/${siblingSlug}/${subRel}${hash ?? ""})`;
    }
  );
}

function parseSkillFrontmatter(
  rawSkillMd: string,
  fallbackSlug: string
): { name: string; description: string; body: string } {
  const trimmed = rawSkillMd.replace(/^\uFEFF/, "");
  const fmMatch = trimmed.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!fmMatch) {
    return {
      name: fallbackSlug,
      description: `Marketing skill: ${fallbackSlug}`,
      body: trimmed.trim(),
    };
  }

  let parsed: Record<string, unknown> = {};
  try {
    const doc = yaml.parse(fmMatch[1]!);
    if (doc && typeof doc === "object" && !Array.isArray(doc)) {
      parsed = doc as Record<string, unknown>;
    }
  } catch {}

  const name =
    typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : fallbackSlug;
  let description =
    typeof parsed.description === "string" && parsed.description.trim()
      ? parsed.description.replace(/\s+/g, " ").trim()
      : `Marketing skill: ${name}`;
  if ([...description].length > LOCAL_DESCRIPTION_MAX) {
    description = [...description].slice(0, LOCAL_DESCRIPTION_MAX - 1).join("") + "…";
  }

  return {
    name,
    description,
    body: fmMatch[2]!.trim(),
  };
}

function walkBundledSkillFiles(dirAbs: string, rootAbs: string, acc: string[] = []): string[] {
  const entries = fs.readdirSync(dirAbs, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name === ".DS_Store" || entry.isSymbolicLink()) continue;
    const full = path.join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "evals") continue;
      walkBundledSkillFiles(full, rootAbs, acc);
    } else if (entry.isFile()) {
      const rel = path.relative(rootAbs, full).split(path.sep).join("/");
      if (rel.toLowerCase() !== "skill.md") {
        acc.push(rel);
      }
    }
  }
  return acc;
}

export function listAllVendoredMarketingSkillSlugs(): string[] {
  if (!fs.existsSync(VENDORED_MARKETINGSKILLS_ROOT)) return [];
  return fs
    .readdirSync(VENDORED_MARKETINGSKILLS_ROOT, { withFileTypes: true })
    .filter(
      (d) =>
        d.isDirectory() &&
        fs.existsSync(path.join(VENDORED_MARKETINGSKILLS_ROOT, d.name, "SKILL.md"))
    )
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b));
}

function getVendoredSlugSet(): Set<string> {
  if (!cachedAllSlugSet) {
    cachedAllSlugSet = new Set(listAllVendoredMarketingSkillSlugs());
  }
  return cachedAllSlugSet;
}

/**
 * Materializes a clean, content-addressed parent directory containing strictly the 6 code-facing
 * Engineering skills (`<bundleDir>/<slug>/SKILL.md` + `references/`, `assets/`, `scripts/`) so
 * `pi-harness`'s `scanSkillsFromDir` discovers all 6 skills natively via `skills.customDirectories`
 * without polluting user git repos, mutating `vendor/marketingskills`, or disabling `skillsReloadable`.
 */
export function ensureEngineeringSkillsBundleDir(): string {
  const markerName = ".crbn-engineering-skills-ready";
  if (
    cachedEngineeringSkillsBundleDir &&
    fs.existsSync(path.join(cachedEngineeringSkillsBundleDir, markerName))
  ) {
    return cachedEngineeringSkillsBundleDir;
  }

  const hash = crypto.createHash("sha256");
  hash.update("crbn-engineering-skills-bundle-v1");

  const prepared: Array<{
    slug: string;
    skillMdContent: string;
    files: Array<{ rel: string; buf: Buffer; mode: number }>;
  }> = [];

  for (const slug of ENGINEERING_MARKETING_SKILL_SLUGS) {
    const skillDir = path.join(VENDORED_MARKETINGSKILLS_ROOT, slug);
    const skillMdPath = path.join(skillDir, "SKILL.md");
    if (!fs.existsSync(skillMdPath)) continue;

    const rawSkillMd = fs.readFileSync(skillMdPath, "utf-8");
    const { name, description, body: rawBody } = parseSkillFrontmatter(rawSkillMd, slug);
    const preamble = getEngineeringSkillPreamble(slug);
    const rewrittenBody = rewriteSiblingLinksForHostEngineering(
      sanitizeUpstreamMarketingSkillMarkdown(rawBody).trimEnd()
    );
    const skillMdContent =
      `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description)}\n---\n\n` +
      preamble +
      rewrittenBody +
      readSkillOverlay("engineering-footer.md");

    hash.update(slug);
    hash.update(skillMdContent);

    const relFiles = walkBundledSkillFiles(skillDir, skillDir);
    const files: Array<{ rel: string; buf: Buffer; mode: number }> = [];
    for (const rel of relFiles) {
      const srcFile = path.join(skillDir, rel);
      const rawBuf = fs.readFileSync(srcFile);
      const mode = fs.statSync(srcFile).mode & 0o777;
      let finalBuf = rawBuf;
      if (!rawBuf.includes(0) && rel.endsWith(".md")) {
        const sanitized = rewriteSiblingLinksForHostEngineering(
          sanitizeUpstreamMarketingSkillMarkdown(rawBuf.toString("utf-8"))
        );
        finalBuf = Buffer.from(sanitized, "utf-8");
      }
      hash.update(rel);
      hash.update(finalBuf);
      files.push({ rel, buf: finalBuf, mode });
    }

    prepared.push({ slug, skillMdContent, files });
  }

  const digest = hash.digest("hex").slice(0, 16);
  const targetRoot = path.join(os.tmpdir(), `crbn-engineering-skills-${digest}`);
  const markerPath = path.join(targetRoot, markerName);

  if (fs.existsSync(markerPath)) {
    const allPresent = prepared.every((item) =>
      fs.existsSync(path.join(targetRoot, item.slug, "SKILL.md"))
    );
    if (allPresent) {
      cachedEngineeringSkillsBundleDir = targetRoot;
      return targetRoot;
    }
  }

  const stagingRoot = `${targetRoot}.tmp-${process.pid}-${Date.now()}`;
  fs.mkdirSync(stagingRoot, { recursive: true });
  try {
    for (const item of prepared) {
      const destSkillDir = path.join(stagingRoot, item.slug);
      fs.mkdirSync(destSkillDir, { recursive: true });
      fs.writeFileSync(path.join(destSkillDir, "SKILL.md"), item.skillMdContent, "utf-8");
      for (const file of item.files) {
        const destFile = path.join(destSkillDir, file.rel);
        fs.mkdirSync(path.dirname(destFile), { recursive: true });
        fs.writeFileSync(destFile, file.buf);
        try {
          fs.chmodSync(destFile, file.mode);
        } catch {}
      }
    }
    fs.writeFileSync(
      path.join(stagingRoot, markerName),
      JSON.stringify({ digest, skills: prepared.map((p) => p.slug) }) + "\n",
      "utf-8"
    );
    if (fs.existsSync(targetRoot)) {
      fs.rmSync(targetRoot, { recursive: true, force: true });
    }
    fs.renameSync(stagingRoot, targetRoot);
  } catch (err) {
    try {
      fs.rmSync(stagingRoot, { recursive: true, force: true });
    } catch {}
    if (!fs.existsSync(markerPath)) {
      throw err;
    }
  }

  cachedEngineeringSkillsBundleDir = targetRoot;
  return targetRoot;
}

function loadBundledSkillDirectoryFiles(
  skillDir: string,
  transformMarkdown?: (raw: string) => string
): InlineAgentSkillFile[] {
  const relFiles = walkBundledSkillFiles(skillDir, skillDir);
  const bundledFiles: InlineAgentSkillFile[] = [];
  for (const rel of relFiles) {
    const rawBuf = fs.readFileSync(path.join(skillDir, rel));
    if (rawBuf.includes(0)) continue;
    const rawContent = rawBuf.toString("utf-8");
    const content =
      rel.endsWith(".md") && transformMarkdown ? transformMarkdown(rawContent) : rawContent;
    bundledFiles.push({
      path: rel,
      content,
      executable: false,
    });
  }
  return bundledFiles;
}

export function loadFirstPartySkill(slug: string): InlineAgentSkill {
  const cached = cachedFirstPartySkills.get(slug);
  if (cached) return cached;

  const skillDir = path.join(FIRST_PARTY_SKILLS_ROOT, slug);
  const skillMdPath = path.join(skillDir, "SKILL.md");
  if (!fs.existsSync(skillMdPath)) {
    throw new Error(`First-party skill '${slug}' not found at ${skillMdPath}`);
  }

  const rawSkillMd = fs.readFileSync(skillMdPath, "utf-8");
  const { name, description, body } = parseSkillFrontmatter(rawSkillMd, slug);
  const bundledFiles = loadBundledSkillDirectoryFiles(skillDir);
  const compiled: InlineAgentSkill = {
    name,
    description,
    body: `${body.trimEnd()}\n`,
    ...(bundledFiles.length > 0 ? { files: bundledFiles } : {}),
  };
  cachedFirstPartySkills.set(slug, compiled);
  return compiled;
}

export function loadVendoredMarketingSkill(slug: string): InlineAgentSkill {
  const cached = cachedMarketingSkills.get(slug);
  if (cached) return cached;

  const skillDir = path.join(VENDORED_MARKETINGSKILLS_ROOT, slug);
  const skillMdPath = path.join(skillDir, "SKILL.md");
  if (!fs.existsSync(skillMdPath)) {
    throw new Error(`Vendored marketing skill '${slug}' not found at ${skillMdPath}`);
  }

  const rawSkillMd = fs.readFileSync(skillMdPath, "utf-8");
  const { name, description, body: rawBody } = parseSkillFrontmatter(rawSkillMd, slug);
  const preamble = readSkillOverlay(path.join("preambles", `${slug}.md`));
  const cleanBody =
    preamble +
    rewriteSiblingLinksForAgentaWire(sanitizeUpstreamMarketingSkillMarkdown(rawBody).trimEnd()) +
    readSkillOverlay("company-footer.md");

  const bundledFiles = loadBundledSkillDirectoryFiles(skillDir, (md) =>
    rewriteSiblingLinksForAgentaWire(sanitizeUpstreamMarketingSkillMarkdown(md))
  );

  const compiled: InlineAgentSkill = {
    name,
    description,
    body: cleanBody,
    ...(bundledFiles.length > 0 ? { files: bundledFiles } : {}),
  };

  cachedMarketingSkills.set(slug, compiled);
  return compiled;
}

export function loadCatalogSkill(slug: string): InlineAgentSkill {
  if (getFirstPartySlugSet().has(slug)) {
    return loadFirstPartySkill(slug);
  }
  return loadVendoredMarketingSkill(slug);
}

export function loadCatalogSkills(slugs: readonly string[]): InlineAgentSkill[] {
  const seen = new Set<string>();
  const out: InlineAgentSkill[] = [];
  for (const slug of slugs) {
    if (seen.has(slug)) continue;
    seen.add(slug);
    out.push(loadCatalogSkill(slug));
  }
  return out;
}

export function loadVendoredMarketingSkills(slugs: readonly string[]): InlineAgentSkill[] {
  const seen = new Set<string>();
  const out: InlineAgentSkill[] = [];
  for (const slug of slugs) {
    if (seen.has(slug)) continue;
    seen.add(slug);
    out.push(loadVendoredMarketingSkill(slug));
  }
  return out;
}
/**
 * Resolves cross-role read-only skill lookups (e.g. `copywriting/SKILL.md`, `../copywriting/SKILL.md`,
 * `skills/copywriting/SKILL.md`, or `.agents/skills/social/references/listening-sources-template.md`)
 * directly from the vendored 53-skill catalog so any company agent can read cross-referenced sibling skills.
 */
export function resolveVendoredMarketingSkillFile(
  rawPath: string
): { canonicalPath: string; content: string } | null {
  if (typeof rawPath !== "string" || !rawPath.trim()) return null;
  let cleaned = rawPath.trim().replace(/\\/g, "/");
  // Strip Pi runner skill snapshot roots (`/tmp/agenta-pi-skills/<hex>/` or `agents/skills/<hex>/`)
  cleaned = cleaned.replace(
    /^(?:\/?(?:private\/)?tmp\/agenta-pi-skills|\/?var\/folders\/[^/]+\/[^/]+\/T\/agenta-pi-skills|(?:.*\/)?agents\/skills)\/[a-f0-9]{16,128}\//i,
    ""
  );
  // Strip leading `./` or `../` prefixes when pointing to a sibling skill
  cleaned = cleaned.replace(/^(?:\.\.?\/)+/, "").replace(/^\/+/, "");
  // Strip optional `.agents/skills/`, `.claude/skills/`, or `skills/` prefix
  cleaned = cleaned.replace(/^(?:\.(?:agents|claude)\/)?skills\//i, "");
  if (!cleaned || cleaned.includes("..")) return null;

  const slashIdx = cleaned.indexOf("/");
  const slug = slashIdx < 0 ? cleaned : cleaned.slice(0, slashIdx);
  const subRel = slashIdx < 0 ? "SKILL.md" : cleaned.slice(slashIdx + 1);
  const isFirstParty = getFirstPartySlugSet().has(slug);
  const isVendored = getVendoredSlugSet().has(slug);
  if (!slug || !subRel || (!isFirstParty && !isVendored)) {
    return null;
  }

  const skill = isFirstParty ? loadFirstPartySkill(slug) : loadVendoredMarketingSkill(slug);
  if (subRel.toLowerCase() === "skill.md") {
    return {
      canonicalPath: `skills/${slug}/SKILL.md`,
      content: `---\nname: ${JSON.stringify(skill.name)}\ndescription: ${JSON.stringify(
        skill.description
      )}\n---\n\n${skill.body}`,
    };
  }

  const matched = skill.files?.find((f) => f.path === subRel);
  if (matched) {
    return {
      canonicalPath: `skills/${slug}/${matched.path}`,
      content: matched.content,
    };
  }
  return null;
}

export function lintCatalogSkill(skill: InlineAgentSkill): InlineSkillValidationResult {
  const base = validateInlineAgentSkill(skill);
  const issues = [...base.issues];

  const scanForForbidden = (content: string, location: string) => {
    for (const rule of FORBIDDEN_CATALOG_PATTERNS) {
      if (rule.pattern.test(content)) {
        issues.push(`Skill '${skill.name}' (${location}) contains forbidden ${rule.label}.`);
      }
    }
  };

  scanForForbidden(skill.description || "", "description");
  scanForForbidden(skill.body || "", "SKILL.md");

  const bundledPaths = new Set((skill.files ?? []).map((f) => f.path.trim()));
  for (const file of skill.files ?? []) {
    scanForForbidden(file.content || "", file.path);
  }

  for (const match of (skill.body || "").matchAll(LOCAL_BUNDLED_FILE_LINK_RE)) {
    const refPath = match[1]!;
    if (!bundledPaths.has(refPath)) {
      issues.push(
        `Skill '${skill.name}' links to missing bundled file '${refPath}' (not present in skill.files).`
      );
    }
  }

  return { valid: issues.length === 0, issues };
}

export function lintSkillPack(skills: readonly InlineAgentSkill[]): InlineSkillValidationResult {
  const issues: string[] = [];
  const attachedNames = new Set<string>();

  for (const s of skills) {
    if (attachedNames.has(s.name)) {
      issues.push(`Duplicate skill '${s.name}' in skill pack.`);
    }
    attachedNames.add(s.name);
  }

  for (const s of skills) {
    const single = lintCatalogSkill(s);
    issues.push(...single.issues);

    for (const match of (s.body || "").matchAll(SIBLING_SKILL_VALIDATION_RE)) {
      const rawTarget = match[1]!;
      const sibling = (match[2] ?? match[3])!;
      if (!attachedNames.has(sibling) && !getVendoredSlugSet().has(sibling)) {
        issues.push(
          `Skill '${s.name}' links to '${rawTarget}', which is neither attached nor in the vendored catalog.`
        );
      }
    }
  }

  return { valid: issues.length === 0, issues };
}
