import * as fs from "node:fs";
import * as path from "node:path";

const rootCache = new Map<string, string>();
const rawPromptCache = new Map<string, string>();
const rawCliScriptCache = new Map<string, string>();

export function resolveBackendResourceRoot(subdir: "prompts" | "skills" | "cli-bin"): string {
  const cached = rootCache.get(subdir);
  if (cached) return cached;

  const candidates = [
    ...(subdir === "cli-bin"
      ? [
          path.resolve(import.meta.dir, "../company/cli-bin"),
          path.resolve(process.cwd(), "src/company/cli-bin"),
          path.resolve(process.cwd(), "backend/src/company/cli-bin"),
        ]
      : []),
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
  const cached = rawPromptCache.get(normalized);
  if (cached !== undefined) return cached;

  const root = getPromptsRoot();
  const absPath = path.resolve(root, normalized);
  if (!absPath.startsWith(root + path.sep)) {
    throw new Error(`Prompt path escapes prompts root: ${relPath}`);
  }
  const content = fs.readFileSync(absPath, "utf-8");
  rawPromptCache.set(normalized, content);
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

export function readCliScriptAsset(fileName: string): string {
  const normalized = path.posix.basename(fileName.replace(/\\/g, "/"));
  const cached = rawCliScriptCache.get(normalized);
  if (cached !== undefined) return cached;

  const root = resolveBackendResourceRoot("cli-bin");
  const absPath = path.resolve(root, normalized);
  if (!absPath.startsWith(root + path.sep)) {
    throw new Error(`CLI script path escapes cli-bin root: ${fileName}`);
  }
  const content = fs.readFileSync(absPath, "utf-8");
  rawCliScriptCache.set(normalized, content);
  return content;
}

export function renderCliExecutable(
  scriptFileName: string,
  headerComment: string,
  config: Record<string, unknown>
): string {
  const jsSource = readCliScriptAsset(scriptFileName).trimEnd();
  const escapedConfig = JSON.stringify(config).replace(/'/g, "'\\''");
  return [
    "#!/bin/sh",
    `# ${headerComment}`,
    'export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.bun/bin:$PATH"',
    `export CRBN_CLI_CONFIG_JSON='${escapedConfig}'`,
    'NODE_BIN="$(command -v node || true)"',
    'if [ -n "$NODE_BIN" ]; then',
    "  exec \"$NODE_BIN\" --input-type=module - -- \"$@\" <<'EOF_CRBN_CLI'",
    jsSource,
    "EOF_CRBN_CLI",
    "fi",
    'BUN_BIN="$(command -v bun || true)"',
    'if [ -n "$BUN_BIN" ]; then',
    "  exec \"$BUN_BIN\" - -- \"$@\" <<'EOF_CRBN_CLI'",
    jsSource,
    "EOF_CRBN_CLI",
    "fi",
    `echo "Error: node or bun runtime required for ${scriptFileName}" >&2`,
    "exit 1",
    "",
  ].join("\n");
}
