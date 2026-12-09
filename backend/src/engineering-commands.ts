import * as fs from "node:fs";
import * as path from "node:path";
import {
  Settings,
  type AgentSession,
  type MCPManager,
} from "../../pi-harness/packages/coding-agent/src/index";
import { cfgSkillsCustomDirectories } from "../../pi-harness/packages/coding-agent/src/extensibility/settings";
import {
  buildAvailableSlashCommands,
  type InternalAvailableSlashCommand,
} from "../../pi-harness/packages/coding-agent/src/slash-commands/available-commands";
import { executeAcpBuiltinSlashCommand } from "../../pi-harness/packages/coding-agent/src/slash-commands/acp-builtins";
import { BUILTIN_SLASH_COMMANDS_INTERNAL } from "../../pi-harness/packages/coding-agent/src/slash-commands/builtin-registry";
import type { SlashCommandRuntime } from "../../pi-harness/packages/coding-agent/src/slash-commands/types";
import {
  getSkillSlashCommandName,
  loadSkills,
  parseSkillInvocation,
  type Skill,
} from "../../pi-harness/packages/coding-agent/src/extensibility/skills";
import { loadSlashCommands } from "../../pi-harness/packages/coding-agent/src/extensibility/slash-commands";
import { SKILL_PROMPT_MESSAGE_TYPE } from "../../pi-harness/packages/coding-agent/src/session/messages";
import { reconnectMcpManagerServer } from "../../pi-harness/packages/coding-agent/src/mcp/oauth-reauth";
import { fuzzyFind } from "../../pi-harness/packages/natives/native/index.js";
import type { AttachmentService, ImageContentBlock, RawAttachment } from "./attachment-service";
import { ensureEngineeringSkillsBundleDir } from "./company/skills-catalog/loader";
import {
  listDeployCredentialStatus,
  type DeployCredentialStatusSummary,
} from "./deploy-credentials-service";
import { META_FILENAME, type ProjectDeploymentInfo } from "./project-manager";
import { renderPromptTemplate } from "./prompts/loader";

export function getEngineeringCustomSkillDirectories(existing?: readonly string[]): string[] {
  const base = Array.isArray(existing) ? [...existing] : [];
  try {
    const engDir = ensureEngineeringSkillsBundleDir();
    if (engDir && !base.includes(engDir)) {
      base.push(engDir);
    }
  } catch {}
  return base;
}

export async function buildEngineeringSessionSettings(projectPath: string): Promise<Settings> {
  const sessionSettings = await Settings.init({ cwd: projectPath });
  const nextDirs = getEngineeringCustomSkillDirectories(
    cfgSkillsCustomDirectories.get(sessionSettings)
  );
  cfgSkillsCustomDirectories.override(sessionSettings, nextDirs);
  return sessionSettings;
}

export interface EngineeringSlashCommandItem {
  name: string;
  aliases?: string[];
  description: string;
  hint?: string;
  subcommands?: Array<{ name: string; description?: string; usage?: string }>;
  source: "studio" | "builtin" | "skill" | "extension" | "custom" | "mcp_prompt" | "file";
}

export interface EngineeringAtAutocompleteItem {
  value: string;
  label: string;
  description?: string;
  isDirectory?: boolean;
  kind: "folder" | "file" | "uri" | "skill";
}

const IGNORED_DIRS: Record<string, true> = {
  ".git": true,
  node_modules: true,
  ".next": true,
  dist: true,
  build: true,
  ".turbo": true,
  ".cache": true,
  ".crbn": true,
  __pycache__: true,
  ".DS_Store": true,
};

const STUDIO_UI_COMMANDS: EngineeringSlashCommandItem[] = [
  {
    name: "model",
    aliases: ["models", "switch"],
    description: "Switch active model or open the Models Studio",
    hint: "[provider/model]",
    source: "studio",
  },
  {
    name: "plan",
    description: "Switch to read-only Plan mode (or plan a prompt directly)",
    hint: "[prompt]",
    source: "studio",
  },
  {
    name: "build",
    aliases: ["code"],
    description: "Switch to Build mode with full file write & tool access",
    source: "studio",
  },
  {
    name: "clear",
    description: "Clear conversation context and start fresh (with Undo)",
    source: "studio",
  },
  {
    name: "new",
    description: "Create a new conversation session in this project",
    source: "studio",
  },
  {
    name: "tree",
    aliases: ["branches"],
    description: "Open the visual Branch & Checkpoint Tree",
    source: "studio",
  },
  {
    name: "branch",
    aliases: ["fork"],
    description: "Switch or create a conversation branch from the latest checkpoint",
    hint: "<branch-name>",
    source: "studio",
  },
  {
    name: "push",
    aliases: ["sync", "github"],
    description: "Open GitHub Sync & Push modal",
    source: "studio",
  },
  {
    name: "deploy",
    aliases: ["redeploy", "domain"],
    description: "Deploy frontend, backend, database, or connect a custom domain",
    hint: "[redeploy | reconfigure | domain <hostname>]",
    source: "studio",
  },
  {
    name: "sessions",
    description: "Toggle the left Sessions drawer",
    source: "studio",
  },
];

function mapInternalCommand(cmd: InternalAvailableSlashCommand): EngineeringSlashCommandItem {
  return {
    name: cmd.name,
    aliases: cmd.aliases,
    description: cmd.description || "",
    hint: cmd.input?.hint,
    subcommands: cmd.subcommands,
    source: cmd.source,
  };
}

export async function listEngineeringSlashCommands(options: {
  session?: AgentSession | null;
  projectPath?: string | null;
}): Promise<EngineeringSlashCommandItem[]> {
  const { session, projectPath } = options;
  const out: EngineeringSlashCommandItem[] = [];
  const seen = new Set<string>();

  const push = (item: EngineeringSlashCommandItem) => {
    if (seen.has(item.name)) return;
    seen.add(item.name);
    for (const alias of item.aliases ?? []) seen.add(alias);
    out.push(item);
  };

  for (const studioCmd of STUDIO_UI_COMMANDS) {
    push(studioCmd);
  }

  if (session) {
    try {
      const available = await buildAvailableSlashCommands(session);
      for (const cmd of available) {
        push(mapInternalCommand(cmd));
      }
      return out;
    } catch (err) {
      console.warn("[EngineeringCommands] buildAvailableSlashCommands fallback:", err);
    }
  }

  for (const builtin of BUILTIN_SLASH_COMMANDS_INTERNAL) {
    if (!builtin.handle) continue;
    push({
      name: builtin.name,
      aliases: builtin.aliases,
      description: builtin.acpDescription ?? builtin.description,
      hint: builtin.acpInputHint ?? builtin.inlineHint,
      subcommands: builtin.subcommands,
      source: "builtin",
    });
  }

  const cwd = projectPath || process.cwd();
  try {
    const skillsRes = await loadSkills({
      cwd,
      customDirectories: getEngineeringCustomSkillDirectories(),
    });
    for (const skill of skillsRes.skills) {
      push({
        name: getSkillSlashCommandName(skill),
        description: skill.description || `Run ${skill.name} skill`,
        hint: "arguments",
        source: "skill",
      });
    }
  } catch {}

  try {
    const fileCommands = await loadSlashCommands({ cwd });
    for (const cmd of fileCommands) {
      push({
        name: cmd.name,
        description: cmd.description,
        hint: cmd.argumentHint,
        source: "file",
      });
    }
  } catch {}

  return out;
}

const INTERNAL_URI_SCHEMES: Array<{ value: string; label: string; description: string }> = [
  { value: "skill://", label: "skill://", description: "Read an installed omp skill definition" },
  { value: "local://", label: "local://", description: "Session-scoped shared artifact (e.g. local://PLAN.md)" },
  { value: "proc://", label: "proc://", description: "Inspect running background jobs & services" },
  { value: "agent://", label: "agent://", description: "Read subagent output or status" },
  { value: "history://", label: "history://", description: "Inspect past or nested agent transcripts" },
];

export async function autocompleteEngineeringAtToken(options: {
  projectPath: string;
  query: string;
  session?: AgentSession | null;
  limit?: number;
}): Promise<EngineeringAtAutocompleteItem[]> {
  const { projectPath, session, limit = 40 } = options;
  const rawQuery = options.query.replace(/^@"?/, "").replace(/"$/, "").replace(/\\/g, "/");
  const lowerQuery = rawQuery.toLowerCase();
  const items: EngineeringAtAutocompleteItem[] = [];

  if (lowerQuery.startsWith("skill://")) {
    const skillFilter = lowerQuery.slice("skill://".length);
    let skills: ReadonlyArray<Skill> = session?.skills ?? [];
    if (skills.length === 0) {
      try {
        skills = (
          await loadSkills({
            cwd: projectPath,
            customDirectories: getEngineeringCustomSkillDirectories(),
          })
        ).skills;
      } catch {}
    }
    for (const s of skills) {
      if (!skillFilter || s.name.toLowerCase().includes(skillFilter)) {
        items.push({
          value: `skill://${s.name}`,
          label: `skill://${s.name}`,
          description: s.description || "Skill instructions",
          isDirectory: false,
          kind: "skill",
        });
        if (items.length >= limit) break;
      }
    }
    return items;
  }

  if (!rawQuery.includes("/") || rawQuery.includes("://")) {
    for (const uri of INTERNAL_URI_SCHEMES) {
      if (!lowerQuery || uri.value.startsWith(lowerQuery)) {
        items.push({
          value: uri.value,
          label: uri.label,
          description: uri.description,
          isDirectory: uri.value.endsWith("://"),
          kind: "uri",
        });
      }
    }
  }

  if (rawQuery === "" || rawQuery.endsWith("/")) {
    const relDir = rawQuery.replace(/^\/+/, "");
    const targetDir = path.resolve(projectPath, relDir);
    const rootResolved = path.resolve(projectPath);
    if (targetDir === rootResolved || targetDir.startsWith(rootResolved + path.sep)) {
      try {
        const entries = fs.readdirSync(targetDir, { withFileTypes: true });
        const dirs: EngineeringAtAutocompleteItem[] = [];
        const files: EngineeringAtAutocompleteItem[] = [];
        for (const ent of entries) {
          if (IGNORED_DIRS[ent.name] || ent.name.startsWith(".80degrees")) continue;
          const childRel = relDir ? `${relDir}${ent.name}` : ent.name;
          if (ent.isDirectory()) {
            dirs.push({
              value: `${childRel}/`,
              label: `${ent.name}/`,
              description: relDir ? relDir.replace(/\/$/, "") : "folder",
              isDirectory: true,
              kind: "folder",
            });
          } else if (ent.isFile()) {
            files.push({
              value: childRel,
              label: ent.name,
              description: relDir ? relDir.replace(/\/$/, "") : "workspace root",
              isDirectory: false,
              kind: "file",
            });
          }
        }
        dirs.sort((a, b) => a.label.localeCompare(b.label));
        files.sort((a, b) => a.label.localeCompare(b.label));
        return [...dirs, ...files, ...items].slice(0, limit);
      } catch {}
    }
    return items.slice(0, limit);
  }

  try {
    const res = await fuzzyFind({
      query: rawQuery,
      path: projectPath,
      maxResults: limit,
      hidden: true,
      gitignore: true,
      cache: true,
      timeoutMs: 1200,
    });
    const matches = Array.isArray(res?.matches) ? res.matches : [];
    const fileItems: EngineeringAtAutocompleteItem[] = [];
    for (const m of matches) {
      const relPath = String(m.path || "").replace(/\\/g, "/").replace(/^\.\//, "");
      if (!relPath || relPath.startsWith(".80degrees") || relPath.includes("/.80degrees")) continue;
      const isDir = Boolean(m.isDirectory) || relPath.endsWith("/");
      const cleanRel = isDir ? (relPath.endsWith("/") ? relPath : `${relPath}/`) : relPath;
      const base = path.posix.basename(cleanRel.replace(/\/$/, ""));
      const dir = path.posix.dirname(cleanRel.replace(/\/$/, ""));
      fileItems.push({
        value: cleanRel,
        label: isDir ? `${base}/` : base,
        description: dir && dir !== "." ? dir : "workspace root",
        isDirectory: isDir,
        kind: isDir ? "folder" : "file",
      });
    }
    return [...fileItems, ...items].slice(0, limit);
  } catch {
    const fallback: EngineeringAtAutocompleteItem[] = [];
    const walk = (dir: string, depth: number) => {
      if (depth > 4 || fallback.length >= limit) return;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (IGNORED_DIRS[ent.name] || ent.name.startsWith(".80degrees")) continue;
        const full = path.join(dir, ent.name);
        const rel = path.relative(projectPath, full).replace(/\\/g, "/");
        const isDir = ent.isDirectory();
        if (rel.toLowerCase().includes(lowerQuery)) {
          fallback.push({
            value: isDir ? `${rel}/` : rel,
            label: isDir ? `${ent.name}/` : ent.name,
            description: path.posix.dirname(rel) !== "." ? path.posix.dirname(rel) : "workspace root",
            isDirectory: isDir,
            kind: isDir ? "folder" : "file",
          });
        }
        if (isDir && fallback.length < limit) walk(full, depth + 1);
      }
    };
    walk(projectPath, 0);
    return [...fallback, ...items].slice(0, limit);
  }
}

export async function resolvePromptAtMentions(options: {
  promptText: string;
  projectPath?: string | null;
  attachmentService: AttachmentService;
}): Promise<{ promptAdditions: string; images: ImageContentBlock[] }> {
  const { promptText, projectPath, attachmentService } = options;
  if (!projectPath || !promptText.includes("@")) {
    return { promptAdditions: "", images: [] };
  }

  const rootResolved = path.resolve(projectPath);
  const tokenRegex = /(?:^|\s)@(?:"([^"]+)"|([^\s"'`]+))/g;
  const seenPaths = new Set<string>();
  const fileAttachments: RawAttachment[] = [];
  const dirBlocks: string[] = [];

  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(promptText)) !== null) {
    const rawRef = (match[1] ?? match[2] ?? "").trim().replace(/[.,;:!?)]+$/, "");
    if (!rawRef || rawRef.includes("://")) continue;

    const candidate = path.resolve(rootResolved, rawRef);
    if (candidate !== rootResolved && !candidate.startsWith(rootResolved + path.sep)) {
      continue;
    }
    if (seenPaths.has(candidate)) continue;

    let stat: fs.Stats | undefined;
    try {
      stat = fs.statSync(candidate);
    } catch {
      continue;
    }
    seenPaths.add(candidate);
    const rel = path.relative(rootResolved, candidate).replace(/\\/g, "/") || ".";

    if (stat.isDirectory()) {
      try {
        const entries = fs
          .readdirSync(candidate, { withFileTypes: true })
          .filter((e) => !IGNORED_DIRS[e.name])
          .slice(0, 80)
          .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
        dirBlocks.push(`<directory path="${rel}">\n${entries.join("\n")}\n</directory>`);
      } catch {}
    } else if (stat.isFile()) {
      fileAttachments.push({
        name: path.basename(candidate),
        path: candidate,
        size: stat.size,
      });
    }
  }

  const processed =
    fileAttachments.length > 0
      ? await attachmentService.processAttachments(fileAttachments, rootResolved)
      : { promptAdditions: "", images: [] };

  const additions = [processed.promptAdditions, ...dirBlocks].filter(Boolean).join("\n\n");
  return {
    promptAdditions: additions,
    images: processed.images,
  };
}

function parseShellSigil(text: string): { command: string; excludeFromContext: boolean } | null {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("!")) return null;
  const isDouble = trimmed.startsWith("!!");
  const command = (isDouble ? trimmed.slice(2) : trimmed.slice(1)).trim();
  if (!command) return null;
  return { command, excludeFromContext: isDouble };
}

function parsePythonSigil(text: string): { code: string; excludeFromContext: boolean } | null {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("$")) return null;
  const isDouble = trimmed.startsWith("$$");
  const rest = isDouble ? trimmed.slice(2) : trimmed.slice(1);
  if (!/^\s/.test(rest)) return null;
  const code = rest.trim();
  if (!code) return null;
  return { code, excludeFromContext: isDouble };
}

export type EngineeringCommandDispatchResult =
  | { kind: "not_command" }
  | { kind: "consumed_output"; markdown: string }
  | { kind: "agent_dispatched" }
  | { kind: "rewrite_prompt"; prompt: string };

export async function tryDispatchEngineeringCommand(options: {
  promptText: string;
  images?: ImageContentBlock[];
  session: AgentSession | null;
  projectPath: string;
  mcpManager: MCPManager | null;
  setMode: (mode: "build" | "plan") => Promise<void>;
  reloadPlugins: () => Promise<unknown>;
  refreshCommands: () => Promise<void>;
  onTitleChanged: () => Promise<void>;
  onConfigChanged: () => Promise<void>;
}): Promise<EngineeringCommandDispatchResult> {
  const {
    promptText,
    images,
    session,
    projectPath,
    mcpManager,
    setMode,
    reloadPlugins,
    refreshCommands,
    onTitleChanged,
    onConfigChanged,
  } = options;

  const trimmed = promptText.trim();
  if (!trimmed) return { kind: "not_command" };

  const shellCmd = parseShellSigil(trimmed);
  if (shellCmd) {
    if (session) {
      try {
        const res = await session.executeBash(shellCmd.command, undefined, {
          excludeFromContext: shellCmd.excludeFromContext,
        });
        const rawOut = (res?.output || "").trim();
        const exitCode = res?.exitCode ?? 0;
        const header = `\`\`\`bash\n$ ${shellCmd.command}\n${rawOut || "(no output)"}\n\`\`\``;
        const footer = exitCode !== 0 ? `\n\n*Exit code: ${exitCode}*` : "";
        return { kind: "consumed_output", markdown: `${header}${footer}` };
      } catch (err) {
        return {
          kind: "consumed_output",
          markdown: `⚠️ **Shell Command Error**\n\n\`\`\`\n${err instanceof Error ? err.message : String(err)}\n\`\`\``,
        };
      }
    }
    const proc = Bun.spawn(["bash", "-lc", shellCmd.command], {
      cwd: projectPath,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    const combined = [stdout.trimEnd(), stderr.trimEnd()].filter(Boolean).join("\n");
    const footer = exitCode !== 0 ? `\n\n*Exit code: ${exitCode}*` : "";
    return {
      kind: "consumed_output",
      markdown: `\`\`\`bash\n$ ${shellCmd.command}\n${combined || "(no output)"}\n\`\`\`${footer}`,
    };
  }

  const pyCmd = parsePythonSigil(trimmed);
  if (pyCmd) {
    const proc = Bun.spawn(["python3", "-c", pyCmd.code], {
      cwd: projectPath,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    const combined = [stdout.trimEnd(), stderr.trimEnd()].filter(Boolean).join("\n");
    const footer = exitCode !== 0 ? `\n\n*Exit code: ${exitCode}*` : "";
    return {
      kind: "consumed_output",
      markdown: `\`\`\`python\n>>> ${pyCmd.code}\n${combined || "(no output)"}\n\`\`\`${footer}`,
    };
  }

  if (!trimmed.startsWith("/")) {
    return { kind: "not_command" };
  }

  const modeMatch = /^\/(build|code|plan)(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (modeMatch) {
    const verb = modeMatch[1].toLowerCase();
    const rest = (modeMatch[2] || "").trim();
    if (verb === "build" || verb === "code") {
      await setMode("build");
      if (rest) return { kind: "rewrite_prompt", prompt: rest };
      return { kind: "consumed_output", markdown: "⚡ Switched to **Build** mode." };
    }
    if (verb === "plan") {
      await setMode("plan");
      if (rest) return { kind: "rewrite_prompt", prompt: rest };
      return {
        kind: "consumed_output",
        markdown: "📐 Switched to **Plan** mode. Working tree is read-only until you approve the proposed plan.",
      };
    }
  }
  const deployMatch = /^\/(deploy|redeploy)(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (deployMatch) {
    await setMode("build");
    const verb = deployMatch[1].toLowerCase();
    const rawArgs = (deployMatch[2] || "").trim();
    let mode: DeployWorkflowMode = verb === "redeploy" ? "redeploy" : "initial";
    let customDomain: string | undefined;
    let extraNote: string | undefined;

    if (/^redeploy\b/i.test(rawArgs)) {
      mode = "redeploy";
      extraNote = rawArgs.replace(/^redeploy\b/i, "").trim() || undefined;
    } else if (/^(?:reconfigure|switch|change)\b/i.test(rawArgs)) {
      mode = "reconfigure";
      extraNote = rawArgs.replace(/^(?:reconfigure|switch|change)\b/i, "").trim() || undefined;
    } else if (/^verify[-_\s]?domain(?:\s+(\S+))?/i.test(rawArgs)) {
      const m = /^verify[-_\s]?domain(?:\s+(\S+))?/i.exec(rawArgs);
      mode = "verify_domain";
      const argDom = m?.[1]?.trim();
      customDomain = argDom && argDom.toLowerCase() !== "current" ? argDom : undefined;
    } else if (/^domain\s+(\S+)/i.test(rawArgs)) {
      const m = /^domain\s+(\S+)/i.exec(rawArgs);
      mode = "custom_domain";
      customDomain = m?.[1]?.trim();
    } else if (rawArgs) {
      extraNote = rawArgs;
    }

    const workflowPrompt = await buildDeploymentWorkflowPrompt({
      projectPath,
      mode,
      customDomain,
      extraNote,
    });
    return { kind: "rewrite_prompt", prompt: workflowPrompt };
  }


  if (!session) {
    return { kind: "not_command" };
  }

  if (trimmed === "/retry") {
    const didRetry = await session.retry();
    if (!didRetry) {
      return { kind: "consumed_output", markdown: "Nothing to retry in this session." };
    }
    await session.waitForIdle();
    return { kind: "agent_dispatched" };
  }

  let skillInvocationText = trimmed;
  if (!trimmed.startsWith("/skill:")) {
    const slashMatch = /^\/([a-zA-Z0-9._-]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
    if (slashMatch) {
      const candidateName = slashMatch[1];
      const candidateArgs = slashMatch[2] || "";
      const isBuiltin = BUILTIN_SLASH_COMMANDS_INTERNAL.some(
        (b) => b.name === candidateName || b.aliases?.includes(candidateName)
      );
      if (!isBuiltin) {
        const matchedSkill = session.skills.find((s) => s.name === candidateName);
        if (matchedSkill) {
          skillInvocationText = candidateArgs
            ? `/skill:${matchedSkill.name} ${candidateArgs}`
            : `/skill:${matchedSkill.name}`;
        }
      }
    }
  }

  const parsedSkill = parseSkillInvocation(skillInvocationText);
  if (parsedSkill) {
    const matchedSkill = session.skills.find((s) => s.name === parsedSkill.name);
    if (matchedSkill) {
      const built = await session.buildUserSkillPrompt(matchedSkill, parsedSkill);
      const promptContent =
        images && images.length > 0
          ? [{ type: "text" as const, text: built.message }, ...images]
          : built.message;
      await session.promptCustomMessage(
        {
          customType: SKILL_PROMPT_MESSAGE_TYPE,
          content: promptContent,
          display: true,
          details: built.details,
          attribution: "user",
        },
        { streamingBehavior: "followUp", queueChipText: trimmed }
      );
      await session.waitForIdle();
      return { kind: "agent_dispatched" };
    }
  }

  const outputs: string[] = [];
  const backgroundTasks: Promise<void>[] = [];
  const runtime: SlashCommandRuntime = {
    session,
    sessionManager: session.sessionManager,
    settings: session.settings,
    cwd: session.sessionManager.getCwd() || projectPath,
    output: (text: string) => {
      if (text && text.trim()) outputs.push(text.trimEnd());
    },
    refreshCommands,
    reloadPlugins: async () => {
      await reloadPlugins();
    },
    mcpManager: mcpManager ?? undefined,
    reconnectMcpServer: mcpManager
      ? async (mcpName, selected) => {
          const state = await reconnectMcpManagerServer(mcpManager, mcpName, selected);
          if (state) {
            await session.refreshMCPTools(mcpManager.getTools());
          }
          return state;
        }
      : undefined,
    runCommandInBackground: (task) => {
      backgroundTasks.push(task());
    },
    notifyTitleChanged: onTitleChanged,
    notifyConfigChanged: onConfigChanged,
  };

  const builtinResult = await executeAcpBuiltinSlashCommand(trimmed, runtime);
  if (backgroundTasks.length > 0) {
    await Promise.allSettled(backgroundTasks);
  }

  if (builtinResult === false) {
    try {
      const fileCommands = await loadSlashCommands({
        cwd: session.sessionManager.getCwd() || projectPath,
        extensionRoots: session.effectiveExtensionRoots,
      });
      session.setSlashCommands(fileCommands);
    } catch {}
    return { kind: "not_command" };
  }

  if ("prompt" in builtinResult) {
    return { kind: "rewrite_prompt", prompt: builtinResult.prompt };
  }

  if (builtinResult.agentInvoked) {
    await session.waitForIdle();
    if (outputs.length > 0) {
      return { kind: "consumed_output", markdown: outputs.join("\n\n") };
    }
    return { kind: "agent_dispatched" };
  }

  const combinedOut = outputs.join("\n\n").trim();
  return {
    kind: "consumed_output",
    markdown: combinedOut || `✓ Executed \`${trimmed}\``,
  };
}
export type DeployWorkflowMode =
  | "initial"
  | "redeploy"
  | "reconfigure"
  | "custom_domain"
  | "verify_domain";

function formatDeployAuthSummary(
  status: DeployCredentialStatusSummary,
  githubRepo?: string | null
): string {
  const lines: string[] = [];
  if (status.configuredEnvKeys.length > 0) {
    lines.push(
      `- Saved Shell Tokens: ${status.configuredEnvKeys
        .map((k) => `\`$${k.envKey}\` (${k.scope})`)
        .join(", ")}`
    );
  } else {
    lines.push("- Saved Shell Tokens: None yet (use `deployment_credentials` to request when needed)");
  }
  if (status.authenticatedClis.length > 0) {
    lines.push(
      `- Logged-in Host CLIs: ${status.authenticatedClis
        .map((c) => `\`${c.cli}\` (${c.provider}${c.account ? `: ${c.account}` : ""})`)
        .join(", ")}`
    );
  } else {
    lines.push("- Logged-in Host CLIs: None pre-authenticated");
  }
  if (githubRepo) {
    lines.push(`- Linked GitHub Repository: \`${githubRepo}\``);
  }
  return lines.join("\n");
}

export async function buildDeploymentWorkflowPrompt(params: {
  projectPath: string;
  mode?: DeployWorkflowMode;
  customDomain?: string;
  extraNote?: string;
}): Promise<string> {
  const projectName = path.basename(params.projectPath);
  let existingDeployment: ProjectDeploymentInfo | null = null;
  let githubRepo: string | null = null;

  const metaPath = path.join(params.projectPath, META_FILENAME);
  if (fs.existsSync(metaPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as Record<string, unknown>;
      if (raw.deployment && typeof raw.deployment === "object" && !Array.isArray(raw.deployment)) {
        existingDeployment = raw.deployment as ProjectDeploymentInfo;
      }
      if (typeof raw.github_repo === "string" && raw.github_repo.trim()) {
        githubRepo = raw.github_repo.trim();
      }
    } catch {}
  }

  let effectiveMode: DeployWorkflowMode = params.mode || "initial";
  if (effectiveMode === "initial" && existingDeployment?.live_url && !params.customDomain) {
    effectiveMode = "redeploy";
  }

  const credStatus = await listDeployCredentialStatus(projectName);
  const cleanDomain = params.customDomain
    ? params.customDomain
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, "")
        .replace(/\/.*$/, "")
    : "";

  const customDomainDirective =
    effectiveMode === "custom_domain" && cleanDomain
      ? `Target Custom Domain to Attach: \`${cleanDomain}\` — attach this domain on the active hosting provider, retrieve exact required DNS records (A / CNAME / TXT), verify HTTPS if already pointing, and call \`register_deployment\` with \`custom_domain\`.`
      : effectiveMode === "verify_domain"
      ? `Verify Custom Domain DNS & SSL: \`${
          cleanDomain || existingDeployment?.custom_domain?.domain || ""
        }\` — check DNS propagation and SSL certificate status on the active provider, test HTTPS reachability, and update \`register_deployment\` (\`status: "active"\` if live, or updated \`dns_records\` if still pending).`
      : cleanDomain
      ? `Also attach custom domain \`${cleanDomain}\` after deployment succeeds.`
      : "";

  const rendered = renderPromptTemplate("engineering/deploy-workflow.md", {
    mode: effectiveMode,
    customDomainDirective,
    existingDeploymentJson: existingDeployment
      ? JSON.stringify(existingDeployment, null, 2)
      : "null",
    authSummary: formatDeployAuthSummary(credStatus, githubRepo),
  });

  return params.extraNote ? `${rendered}\n\nAdditional User Request: ${params.extraNote}` : rendered;
}

