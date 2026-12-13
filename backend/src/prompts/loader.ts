import * as fs from "node:fs";
import * as path from "node:path";

const rootCache = new Map<string, string>();
const rawPromptCache = new Map<string, { mtimeMs: number; content: string }>();
export function resolveBackendResourceRoot(subdir: "prompts" | "skills"): string {
  const cached = rootCache.get(subdir);
  if (cached) return cached;

  const candidates = [
    path.resolve(import.meta.dir, "..", subdir),
    path.resolve(import.meta.dir, "../..", subdir),
    path.resolve(import.meta.dir, "../../..", subdir),
    path.resolve(process.cwd(), subdir),
    path.resolve(process.cwd(), "backend", subdir),
  ];

  const srcSelfSuffix = path.join("src", subdir);
  for (const candidate of candidates) {
    if (candidate.endsWith(srcSelfSuffix)) continue;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      rootCache.set(subdir, candidate);
      return candidate;
    }
  }

  throw new Error(
    `Could not locate backend resource directory '${subdir}' (checked: ${candidates.join(", ")})`
  );
}

export function getPromptsRoot(): string {
  return resolveBackendResourceRoot("prompts");
}

export function getSkillsRoot(): string {
  return resolveBackendResourceRoot("skills");
}

export function readPromptAsset(relPath: string): string {
  const normalized = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const root = getPromptsRoot();
  const absPath = path.resolve(root, normalized);
  if (!absPath.startsWith(root + path.sep)) {
    throw new Error(`Prompt path escapes prompts root: ${relPath}`);
  }
  const mtimeMs = fs.statSync(absPath).mtimeMs;
  const cached = rawPromptCache.get(normalized);
  if (cached !== undefined && cached.mtimeMs === mtimeMs) {
    return cached.content;
  }
  const content = fs.readFileSync(absPath, "utf-8");
  rawPromptCache.set(normalized, { mtimeMs, content });
  return content;
}

export type PromptTemplateVars = Record<string, string | number | boolean | null | undefined>;

export function renderPromptTemplate(relPath: string, vars: PromptTemplateVars = {}): string {
  const template = readPromptAsset(relPath);
  const rendered = template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    const val = Object.hasOwn(vars, key) ? vars[key] : undefined;
    if (val === undefined || val === null || val === false) return "";
    return String(val);
  });
  return rendered.replace(/\n{3,}/g, "\n\n");
}

export function renderAgentInstructions(
  agentId: string,
  projectName: string,
  projectDesc?: string
): string {
  return renderPromptTemplate(`agents/${agentId}/AGENTS.md`, {
    projectName,
    projectDescClause: projectDesc ? ` (${projectDesc})` : "",
  });
}

export function readAgentSetupGuide(agentId: string): string {
  return readPromptAsset(`agents/${agentId}/SETUP.md`);
}

export function renderCustomAgentInstructions(params: {
  name: string;
  role: string;
  projectName: string;
}): string {
  return renderPromptTemplate("agents/_default/AGENTS.md", {
    agentName: params.name,
    agentRole: params.role,
    projectName: params.projectName,
  });
}
