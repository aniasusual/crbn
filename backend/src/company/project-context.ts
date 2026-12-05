import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { getAugmentedEnv } from "../runtime-env";
import {
  BASELINE_COMPANY_AGENTS,
  getCompanyRoster,
  getDefaultSubagentIdsForParent,
  LOCAL_ENGINEERING_UUID,
  ROLE_ALIASES,
  type AgentTemplatePackage,
  type ResolvedAgentMeta,
} from "./templates";
import {
  dashboardMountPathFor,
  primaryDashboardForAgentId,
} from "./dashboard-schema";
import {
  extractProductTruth,
  readInitialPromptFromMetaOrChat,
  type ProductTruth,
  type ProductTruthCommit,
} from "./product-truth";
import { readCachedProjectScreenshots } from "./preview-capture";
import { readCompanyStateSidecar } from "./leads-service";
import { getLocalProxyBearerToken } from "./crbn-gateway-sync";
import { renderCliExecutable, renderPromptTemplate } from "../prompts/loader";

export interface SyncableMountFile {
  /** Workspace-relative path (e.g. "company/COMPANY.md", ".tools/bin/crbn-release") */
  path: string;
  content: string | Uint8Array;
  sha256: string;
}

export interface ProjectContextBundle {
  companyName: string;
  projectName: string;
  tagline: string;
  description: string;
  htmlTitle?: string;
  htmlDescription?: string;
  initialPrompt?: string;
  recentPrompts: Array<{ step: number; prompt: string; commit: string; timestamp: string }>;
  recentCommits: ProductTruthCommit[];
  techStack: string[];
  scripts: Record<string, string>;
  treeSummary: string;
  companyMd: string;
  contextReadmeMd: string;
  productTruth: ProductTruth;
  isWorkingTreeDirty: boolean;
  mountFiles: SyncableMountFile[];
  roster?: ResolvedAgentMeta[];
}

export interface BuildProjectContextOptions {
  blackboardLiveUrl?: string | null;
  githubLiveUrl?: string | null;
  probeDeployment?: boolean;
  fetchImpl?: typeof fetch;
  embedCliSecrets?: boolean;
}

const IGNORED_DIRS: Record<string, true> = {
  node_modules: true,
  ".git": true,
  dist: true,
  "dist-ssr": true,
  build: true,
  release: true,
  ".vite": true,
  ".vite-temp": true,
  ".next": true,
  ".nuxt": true,
  ".output": true,
  ".svelte-kit": true,
  ".turbo": true,
  ".vercel": true,
  ".80degrees": true,
  ".omp": true,
  ".crbn": true,
  company: true,
  coverage: true,
  __pycache__: true,
  ".venv": true,
  venv: true,
  vendor: true,
  target: true,
  ".gradle": true,
  Pods: true,
};

const IGNORED_FILES: Record<string, true> = {
  "bun.lock": true,
  "bun.lockb": true,
  "package-lock.json": true,
  "pnpm-lock.yaml": true,
  "yarn.lock": true,
  "Cargo.lock": true,
  "poetry.lock": true,
  "Gemfile.lock": true,
  "composer.lock": true,
  ".DS_Store": true,
  ".80degrees_chat.json": true,
  ".80degrees_checkpoints.json": true,
  ".80degrees_branches.json": true,
  ".80degrees_meta.json": true,
  ".80degrees_company.json": true,
  ".80degrees_company_state.json": true,
};

const BINARY_EXTENSIONS: Record<string, true> = {
  ".png": true,
  ".jpg": true,
  ".jpeg": true,
  ".gif": true,
  ".webp": true,
  ".ico": true,
  ".icns": true,
  ".mp3": true,
  ".wav": true,
  ".ogg": true,
  ".mp4": true,
  ".webm": true,
  ".mov": true,
  ".pdf": true,
  ".zip": true,
  ".tar": true,
  ".gz": true,
  ".woff": true,
  ".woff2": true,
  ".ttf": true,
  ".eot": true,
  ".otf": true,
  ".glb": true,
  ".gltf": true,
  ".fbx": true,
  ".obj": true,
  ".db": true,
  ".sqlite": true,
  ".sqlite3": true,
  ".wasm": true,
  ".node": true,
  ".dylib": true,
  ".so": true,
  ".dll": true,
  ".exe": true,
};

const MAX_SYNC_FILE_BYTES = 1_048_576; // 1 MB single-file safety guard

const GENERIC_TITLES: Record<string, true> = {
  "vite + react": true,
  "vite + react + ts": true,
  "react app": true,
  "80degrees-fullstack-app": true,
  "autonomous company application": true,
  document: true,
};

export const COMPANY_CONTEXT_START_MARKER = "<!-- 80DEGREES_COMPANY_CONTEXT_START -->";
export const COMPANY_CONTEXT_END_MARKER = "<!-- 80DEGREES_COMPANY_CONTEXT_END -->";

function makeMountFile(relPath: string, content: string | Uint8Array): SyncableMountFile {
  const normalizedPath = relPath.replace(/^\/+/, "");
  const hash = crypto.createHash("sha256");
  if (typeof content === "string") {
    hash.update(content, "utf8");
  } else {
    hash.update(content);
  }
  return {
    path: normalizedPath,
    content,
    sha256: hash.digest("hex"),
  };
}

async function runGitCommand(projectPath: string, args: string[]): Promise<string> {
  if (!fsSync.existsSync(path.join(projectPath, ".git"))) {
    return "";
  }
  try {
    const proc = Bun.spawn(["git", ...args], {
      cwd: projectPath,
      stdout: "pipe",
      stderr: "pipe",
      env: getAugmentedEnv({ GIT_TERMINAL_PROMPT: "0" }),
    });
    const out = await new Response(proc.stdout).text().catch(() => "");
    await proc.exited;
    return out.trim();
  } catch {
    return "";
  }
}

interface WalkedFileEntry {
  relPath: string;
  size: number;
  priority: number;
}

function computeFilePriority(relPath: string): number {
  const lower = relPath.toLowerCase();
  if (lower === "package.json") return 100;
  if (lower === "readme.md") return 98;
  if (lower === "index.html") return 95;
  if (
    lower === "src/app.tsx" ||
    lower === "src/app.jsx" ||
    lower === "app/page.tsx" ||
    lower === "app/index.tsx"
  ) {
    return 92;
  }
  if (
    lower === "server/index.js" ||
    lower === "server/index.ts" ||
    lower === "src/index.ts" ||
    lower === "src/main.tsx" ||
    lower === "src/main.jsx"
  ) {
    return 88;
  }
  if (lower.startsWith("src/types") || lower.startsWith("types/")) return 84;
  if (lower.startsWith("src/data/") || lower.startsWith("data/")) return 80;
  if (lower.startsWith("src/components/") && !lower.includes("/ui/")) return 76;
  if (lower.startsWith("components/") && !lower.includes("/ui/")) return 74;
  if (lower.startsWith("server/")) return 72;
  if (lower.startsWith("src/lib/") || lower.startsWith("src/utils/") || lower.startsWith("utils/")) return 68;
  if (lower.startsWith("src/")) return 60;
  if (
    lower.endsWith(".ts") ||
    lower.endsWith(".tsx") ||
    lower.endsWith(".js") ||
    lower.endsWith(".jsx") ||
    lower.endsWith(".py") ||
    lower.endsWith(".md")
  ) {
    return 50;
  }
  return 20;
}

function shouldSkipRelativePath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized) return true;
  const segments = normalized.split("/");
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!seg) return true;
    if (i < segments.length - 1) {
      if (IGNORED_DIRS[seg]) return true;
    } else {
      if (seg.startsWith(".env")) return true;
      if (IGNORED_FILES[seg]) return true;
      const ext = path.extname(seg).toLowerCase();
      if (BINARY_EXTENSIONS[ext]) return true;
    }
  }
  return false;
}

async function walkProjectFilesFs(
  rootDir: string,
  currentDir: string = rootDir,
  acc: WalkedFileEntry[] = []
): Promise<WalkedFileEntry[]> {
  let entries: fsSync.Dirent[] = [];
  try {
    entries = await fs.readdir(currentDir, { withFileTypes: true });
  } catch {
    return acc;
  }

  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const name = entry.name;
    if (name.startsWith(".env")) continue;
    if (IGNORED_DIRS[name] || IGNORED_FILES[name]) continue;

    const fullPath = path.join(currentDir, name);
    const relPath = path.relative(rootDir, fullPath).split(path.sep).join("/");

    if (entry.isDirectory()) {
      await walkProjectFilesFs(rootDir, fullPath, acc);
    } else if (entry.isFile()) {
      if (shouldSkipRelativePath(relPath)) continue;
      try {
        const st = await fs.stat(fullPath);
        if (st.size > MAX_SYNC_FILE_BYTES) continue;
        acc.push({
          relPath,
          size: st.size,
          priority: computeFilePriority(relPath),
        });
      } catch {}
    }
  }
  return acc;
}

async function walkProjectFiles(rootDir: string): Promise<WalkedFileEntry[]> {
  // Inside a Git repo, use `git ls-files --cached --others --exclude-standard -z` to respect .gitignore
  // automatically without any artificial file count or depth cap.
  if (fsSync.existsSync(path.join(rootDir, ".git"))) {
    try {
      const proc = Bun.spawn(
        ["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
        {
          cwd: rootDir,
          stdout: "pipe",
          stderr: "pipe",
          env: getAugmentedEnv({ GIT_TERMINAL_PROMPT: "0" }),
        }
      );
      const raw = await new Response(proc.stdout).text();
      const exitCode = await proc.exited;
      if (exitCode === 0) {
        const paths = raw
          .split("\0")
          .map((p) => p.trim())
          .filter(Boolean);
        const seen = new Set<string>();
        const acc: WalkedFileEntry[] = [];
        for (const rel of paths) {
          const normalized = rel.split(path.sep).join("/");
          if (seen.has(normalized) || shouldSkipRelativePath(normalized)) continue;
          seen.add(normalized);
          const fullPath = path.join(rootDir, normalized);
          try {
            const st = await fs.lstat(fullPath);
            if (!st.isFile() || st.size > MAX_SYNC_FILE_BYTES) continue;
            acc.push({
              relPath: normalized,
              size: st.size,
              priority: computeFilePriority(normalized),
            });
          } catch {}
        }
        acc.sort((a, b) => a.relPath.localeCompare(b.relPath));
        return acc;
      }
    } catch {}
  }
  return await walkProjectFilesFs(rootDir);
}

function buildCompanyProxyCli(
  scriptFileName: string,
  headerComment: string,
  projectName: string,
  port: number,
  options?: { embedSecrets?: boolean }
): string {
  const embeddedToken = options?.embedSecrets === false ? "" : getLocalProxyBearerToken();
  return renderCliExecutable(scriptFileName, headerComment, {
    port,
    projectEncoded: encodeURIComponent(projectName),
    embeddedToken,
  });
}

export function buildReleaseCliScript(
  projectName: string,
  port: number,
  options?: { embedSecrets?: boolean }
): string {
  return buildCompanyProxyCli(
    "crbn-release.mjs",
    "80degrees Release & GitHub Context CLI (.tools/bin/crbn-release)",
    projectName,
    port,
    options
  );
}

export function buildEngineeringCliScript(
  projectName: string,
  port: number,
  options?: { embedSecrets?: boolean }
): string {
  return buildCompanyProxyCli(
    "crbn-engineering.mjs",
    "80degrees Chief of Staff -> Local Engineering (pi-harness) Dispatch Bridge",
    projectName,
    port,
    options
  );
}

export function buildDemoCliScript(
  projectName: string,
  port: number,
  options?: { embedSecrets?: boolean }
): string {
  return buildCompanyProxyCli(
    "crbn-demo.mjs",
    "80degrees Live-App Demo Video & Inspector CLI (.tools/bin/crbn-demo)",
    projectName,
    port,
    options
  );
}

export function buildMediaCliScript(
  projectName: string,
  port: number,
  options?: { embedSecrets?: boolean }
): string {
  return buildCompanyProxyCli(
    "crbn-media.mjs",
    "80degrees Branded Creative Engine CLI (.tools/bin/crbn-media)",
    projectName,
    port,
    options
  );
}

export function buildResearchCliScript(
  projectName: string,
  port: number,
  options?: { embedSecrets?: boolean }
): string {
  return buildCompanyProxyCli(
    "crbn-research.mjs",
    "80degrees Social, Competitor Ad Library & SEO/GEO Research CLI (.tools/bin/crbn-research)",
    projectName,
    port,
    options
  );
}

export function buildLeadsCliScript(
  projectName: string,
  port: number,
  options?: { embedSecrets?: boolean }
): string {
  return buildCompanyProxyCli(
    "crbn-leads.mjs",
    "80degrees Deduplicated ICP Leads CLI (.tools/bin/crbn-leads)",
    projectName,
    port,
    options
  );
}

export const ALL_MANAGED_CLI_TOOL_PATHS = [
  ".tools/bin/blackboard",
  ".tools/bin/crbn-release",
  ".tools/bin/crbn-engineering",
  ".tools/bin/crbn-demo",
  ".tools/bin/crbn-media",
  ".tools/bin/crbn-research",
  ".tools/bin/crbn-leads",
] as const;

const ROLE_ALLOWED_CLI_TOOLS: Record<string, readonly string[]> = {
  ops: [
    ".tools/bin/blackboard",
    ".tools/bin/crbn-release",
    ".tools/bin/crbn-engineering",
    ".tools/bin/crbn-research",
  ],
  product: [
    ".tools/bin/blackboard",
    ".tools/bin/crbn-engineering",
    ".tools/bin/crbn-research",
  ],
  growth: [
    ".tools/bin/blackboard",
    ".tools/bin/crbn-release",
    ".tools/bin/crbn-engineering",
    ".tools/bin/crbn-demo",
    ".tools/bin/crbn-media",
    ".tools/bin/crbn-research",
    ".tools/bin/crbn-leads",
  ],
  sales: [
    ".tools/bin/blackboard",
    ".tools/bin/crbn-research",
    ".tools/bin/crbn-leads",
  ],
  support: [
    ".tools/bin/blackboard",
    ".tools/bin/crbn-engineering",
  ],
  finance: [".tools/bin/blackboard"],
  qa: [
    ".tools/bin/blackboard",
    ".tools/bin/crbn-engineering",
    ".tools/bin/crbn-demo",
  ],
  copywriter: [".tools/bin/blackboard"],
  creative: [
    ".tools/bin/blackboard",
    ".tools/bin/crbn-demo",
    ".tools/bin/crbn-media",
  ],
  changelog: [".tools/bin/blackboard", ".tools/bin/crbn-release"],
};

/**
 * Least-privilege filter: mounts only the `.tools/bin/*` CLI binaries permitted
 * for a given agent role so Tier-2 and non-engineering agents cannot call out-of-scope CLIs.
 */
export function getAllowedCliToolPathsForRole(agentRole?: string | null): readonly string[] {
  const raw = (agentRole || "").trim().toLowerCase();
  const canonical = ROLE_ALIASES[raw] || raw;
  if (
    canonical === "founder" ||
    canonical === "human" ||
    canonical === "admin" ||
    canonical === "engineering"
  ) {
    return ALL_MANAGED_CLI_TOOL_PATHS;
  }
  return ROLE_ALLOWED_CLI_TOOLS[canonical] || [".tools/bin/blackboard"];
}

export function isCliToolAllowedForRole(
  toolNameOrPath: string,
  agentRole?: string | null
): boolean {
  const baseName = path.posix.basename(toolNameOrPath.trim().replace(/\\/g, "/"));
  if (!baseName) return false;
  const canonicalMountPath = `.tools/bin/${baseName}`;
  if (!(ALL_MANAGED_CLI_TOOL_PATHS as readonly string[]).includes(canonicalMountPath)) {
    return true;
  }
  return getAllowedCliToolPathsForRole(agentRole).includes(canonicalMountPath);
}

export function filterMountFilesForAgentRole(
  mountFiles: SyncableMountFile[],
  agentRole?: string
): SyncableMountFile[] {
  const allowedSet = new Set<string>(getAllowedCliToolPathsForRole(agentRole));
  return mountFiles.filter((f) => {
    if (!f.path.startsWith(".tools/bin/")) return true;
    return allowedSet.has(f.path);
  });
}

export interface BlackboardCliOptions {
  selfRole?: string;
  selfAgentId?: string;
  selfAgentName?: string;
  roleUuidMap?: Record<string, string>;
  embedSecrets?: boolean;
}

export function buildBlackboardCliScript(
  projectName: string,
  port: number,
  projId: string,
  authHeader: string,
  options?: BlackboardCliOptions
): SyncableMountFile {
  const selfRole = options?.selfRole || "";
  const selfAgentId = options?.selfAgentId || "";
  const selfAgentName = options?.selfAgentName || "";
  const roleUuidMap = options?.roleUuidMap || {};
  const embedSecrets = options?.embedSecrets !== false;
  const embeddedAuthHeader = embedSecrets ? authHeader : "";
  const embeddedProxyToken = embedSecrets ? getLocalProxyBearerToken() : "";

  const script = renderCliExecutable(
    "blackboard.mjs",
    "80degrees Multi-Agent Blackboard CLI (.tools/bin/blackboard)",
    {
      projId,
      projectName,
      port,
      embeddedAuthHeader,
      embeddedProxyToken,
      selfRole,
      selfAgentId,
      selfAgentName,
      roleUuidMap,
      roleAliases: ROLE_ALIASES,
      localEngUuid: LOCAL_ENGINEERING_UUID,
    }
  );
  return makeMountFile(".tools/bin/blackboard", script);
}

const GENERATED_SYSTEM_EXACT_MOUNT_PATHS_LOWER: Record<string, true> = {
  "product_truth.json": true,
  "company.md": true,
  "company/product_truth.json": true,
  "company/company.md": true,
  "company/codebase_map.md": true,
  "company/git_history.md": true,
  "project/company.md": true,
  "project/codebase_map.md": true,
  "project/git_history.md": true,
};

const GENERATED_SYSTEM_MOUNT_PREFIXES_LOWER: readonly string[] = [
  "00-context/",
  ".tools/bin/",
  "company/screenshots/",
  "project/screenshots/",
];

/**
 * True when `mountPath` (relative to `agent-files/`) is a deterministic context or CLI file
 * generated one-way by `crbn` (`crbn` -> Cloud only; never pulled onto `<projectPath>/`).
 */
export function isGeneratedSystemMountPath(mountPath: string): boolean {
  const clean = mountPath.replace(/\\/g, "/").replace(/^\/+/, "").replace(/^agent-files\/+/i, "").replace(/\/+$/, "");
  if (!clean) return false;
  const lower = clean.toLowerCase();
  if (GENERATED_SYSTEM_EXACT_MOUNT_PATHS_LOWER[lower]) return true;
  return GENERATED_SYSTEM_MOUNT_PREFIXES_LOWER.some((prefix) => lower.startsWith(prefix));
}

export async function buildProjectContextBundle(
  projectPath: string,
  projectName: string,
  companyName?: string,
  taglineInput?: string,
  activeAgents?: Array<Partial<ResolvedAgentMeta>>,
  options?: BuildProjectContextOptions
): Promise<ProjectContextBundle> {
  const rawInputName = (companyName || projectName).trim();
  let formattedCompanyName =
    rawInputName
      .split(/[-_]+/)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ")
      .trim() || projectName;
  let pkgDesc = "";
  let scripts: Record<string, string> = {};
  const techStackSet = new Set<string>();

  // 1. Parse package.json
  try {
    const pkgPath = path.join(projectPath, "package.json");
    if (fsSync.existsSync(pkgPath)) {
      const pkg = JSON.parse(await fs.readFile(pkgPath, "utf-8"));
      if (typeof pkg.description === "string") pkgDesc = pkg.description.trim();
      if (pkg.scripts && typeof pkg.scripts === "object") {
        scripts = pkg.scripts as Record<string, string>;
      }
      const allDeps = {
        ...(pkg.dependencies || {}),
        ...(pkg.devDependencies || {}),
      };
      for (const dep of Object.keys(allDeps)) {
        if (dep === "react") techStackSet.add("React");
        else if (dep === "next") techStackSet.add("Next.js");
        else if (dep === "vite") techStackSet.add("Vite");
        else if (dep.includes("tailwind")) techStackSet.add("Tailwind CSS");
        else if (dep === "three" || dep.startsWith("@react-three")) techStackSet.add("Three.js / 3D WebGL");
        else if (dep === "express") techStackSet.add("Express API");
        else if (dep === "framer-motion" || dep === "gsap") techStackSet.add(dep);
        else if (dep === "recharts") techStackSet.add("Recharts");
        else if (dep === "lucide-react") techStackSet.add("Lucide Icons");
        else if (dep === "expo" || dep === "react-native") techStackSet.add("React Native / Expo");
      }
    }
  } catch {}

  // 2. Parse index.html (<title> and <meta name="description">)
  let htmlTitle: string | undefined;
  let htmlDescription: string | undefined;
  try {
    const indexPath = path.join(projectPath, "index.html");
    if (fsSync.existsSync(indexPath)) {
      const html = await fs.readFile(indexPath, "utf-8");
      const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      if (titleMatch?.[1]) {
        const cleaned = titleMatch[1].replace(/\s+/g, " ").trim();
        if (cleaned && !GENERIC_TITLES[cleaned.toLowerCase()]) {
          htmlTitle = cleaned;
        }
      }
      const descMatch =
        html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) ||
        html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i);
      if (descMatch?.[1]) {
        const cleaned = descMatch[1].replace(/\s+/g, " ").trim();
        if (cleaned) {
          htmlDescription = cleaned;
        }
      }
    }
  } catch {}

  // 3. Parse README.md
  let readmeSummary = "";
  try {
    const readmePath = path.join(projectPath, "README.md");
    if (fsSync.existsSync(readmePath)) {
      const readmeContent = await fs.readFile(readmePath, "utf-8");
      const lines = readmeContent
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      for (const line of lines) {
        if (!line.startsWith("#") && line.length > 20) {
          readmeSummary = line.slice(0, 240);
          break;
        }
      }
    }
  } catch {}

  // 4. Resolve Minute-0 initial prompt from .80degrees_meta.json -> .80degrees_chat.json -> .80degrees_checkpoints.json
  const metaAndChat = await readInitialPromptFromMetaOrChat(projectPath);
  let initialPrompt: string | undefined = metaAndChat.initialPrompt;
  let hasUserCheckpoints = false;
  const recentPrompts: Array<{ step: number; prompt: string; commit: string; timestamp: string }> = [];
  try {
    const cpPath = path.join(projectPath, ".80degrees_checkpoints.json");
    if (fsSync.existsSync(cpPath)) {
      const cpData = JSON.parse(await fs.readFile(cpPath, "utf-8")) as {
        steps?: Array<{
          step_number?: number;
          commit_hash?: string;
          prompt?: string;
          timestamp?: string;
        }>;
      };
      const steps = Array.isArray(cpData.steps) ? cpData.steps : [];
      const userSteps = steps.filter(
        (s) =>
          s.prompt &&
          s.prompt !== "Initial Project State" &&
          s.prompt.toLowerCase() !== "continue"
      );
      hasUserCheckpoints = userSteps.length > 0;
      if (!initialPrompt && userSteps[0]?.prompt) {
        initialPrompt = userSteps[0].prompt.trim();
      }
      for (const s of steps.slice(-15)) {
        if (!s.prompt) continue;
        recentPrompts.push({
          step: s.step_number ?? 0,
          prompt: s.prompt,
          commit: (s.commit_hash || "").slice(0, 8),
          timestamp: s.timestamp || "",
        });
      }
    }
  } catch {}

  // If the folder/input name looks like a raw prompt or URL slug (e.g. "httpslearnarduinoredvercelappiwantyou" or "buildmeanotesapp"),
  // prefer the clean product name from <title> in index.html when available.
  const compactSlug = projectName.toLowerCase().replace(/[-_\s]+/g, "");
  const looksLikePromptOrUrlSlug =
    /^https?/i.test(compactSlug) ||
    /^(build|buidl|create|make|clone|design)me/i.test(compactSlug) ||
    compactSlug.includes("vercelapp") ||
    compactSlug.includes("iwantyou") ||
    (!projectName.includes("-") && !projectName.includes("_") && projectName.length > 18);
  const normalizedInput = rawInputName.toLowerCase().replace(/[-_\s]+/g, "");
  if (htmlTitle && looksLikePromptOrUrlSlug && normalizedInput === compactSlug) {
    const brandPart = htmlTitle.split(/\s+[—–|-]\s+/)[0]?.trim() || htmlTitle;
    if (brandPart.length >= 2 && brandPart.length <= 48) {
      formattedCompanyName = brandPart;
    }
  }

  // Resolve best human-readable product description
  const resolvedDescription =
    (pkgDesc && !GENERIC_TITLES[pkgDesc.toLowerCase()] ? pkgDesc : "") ||
    htmlDescription ||
    readmeSummary ||
    htmlTitle ||
    (initialPrompt ? `Built from founder vision: "${initialPrompt}"` : "") ||
    `Full-stack application for ${formattedCompanyName}`;

  const tagline =
    taglineInput && !taglineInput.startsWith("Autonomous business ")
      ? taglineInput
      : htmlTitle || resolvedDescription.slice(0, 120);
  // 5. Walk project source files & read high-signal files for deterministic PRODUCT_TRUTH.json extraction
  const walkedFiles = await walkProjectFiles(projectPath);
  const treeLines = walkedFiles.map(
    (f) => `- \`${f.relPath}\` (${f.size >= 1024 ? `${(f.size / 1024).toFixed(1)} KB` : `${f.size} B`})`
  );
  const treeSummary = treeLines.length > 0 ? treeLines.join("\n") : "- (No source files detected yet)";

  const priorityFilesForTruth = [...walkedFiles]
    .sort((a, b) => b.priority - a.priority)
    .slice(0, 60);
  const readableSourcesForTruth: Array<{ relPath: string; content: string }> = [];

  for (const fileEntry of priorityFilesForTruth) {
    try {
      const abs = path.join(projectPath, fileEntry.relPath);
      const rawBuf = await fs.readFile(abs);
      if (rawBuf.includes(0)) continue;
      readableSourcesForTruth.push({
        relPath: fileEntry.relPath,
        content: rawBuf.toString("utf-8"),
      });
    } catch {}
  }

  const cachedScreenshots = await readCachedProjectScreenshots(projectPath);
  const syncedScreenshotFiles: SyncableMountFile[] = cachedScreenshots.map((sc) =>
    makeMountFile(
      sc.relPath.replace(/^project\/screenshots\//, "company/screenshots/"),
      sc.bytes
    )
  );

  // 6. Lightweight commit list + release state sidecar for PRODUCT_TRUTH.json (agents run native git directly for full diffs/logs)
  const [gitCommitsRaw, gitPorcelainRaw, companyStateSidecar] = await Promise.all([
    runGitCommand(projectPath, [
      "log",
      "-n",
      "30",
      "--abbrev=8",
      "--date=short",
      "--pretty=format:%h%x1f%ad%x1f%s%x1e",
    ]),
    runGitCommand(projectPath, ["status", "--porcelain"]),
    readCompanyStateSidecar(projectPath).catch(() => null),
  ]);
  const isWorkingTreeDirty = gitPorcelainRaw
    .split("\n")
    .map((line) => line.trim())
    .some((line) => {
      if (!line) return false;
      const rel = line.replace(/^[MADRCU?!]{1,2}\s+/, "").replace(/^"|"$/g, "");
      if (
        rel.startsWith(".80degrees") ||
        rel === "company" ||
        rel.startsWith("company/")
      ) {
        return false;
      }
      return true;
    });
  const recentCommits: ProductTruthCommit[] = gitCommitsRaw
    .split("\x1e")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [hash = "", date = "", message = ""] = entry.split("\x1f");
      return { hash: hash.trim(), date: date.trim(), message: message.trim() };
    })
    .filter((c) => Boolean(c.hash && c.message));

  const productTruth = await extractProductTruth({
    projectPath,
    productName: formattedCompanyName,
    tagline,
    founderInitialPrompt: initialPrompt,
    hasUserCheckpoints,
    sourceFiles: readableSourcesForTruth,
    gitCommits: recentCommits,
    screenshotMountPaths: cachedScreenshots.map((s) => s.relPath),
    manualLiveUrl: metaAndChat.manualLiveUrl,
    blackboardLiveUrl: options?.blackboardLiveUrl,
    githubLiveUrl: options?.githubLiveUrl,
    releaseState: companyStateSidecar?.releaseState || null,
    probeDeployment: options?.probeDeployment,
    fetchImpl: options?.fetchImpl,
  });

  const techStack = Array.from(techStackSet);
  const milestoneLines =
    recentPrompts.length > 0
      ? recentPrompts
          .map((m) => `- **Step ${m.step}** (\`${m.commit || "work"}\`): ${m.prompt}`)
          .join("\n")
      : productTruth.recent_commits.length > 0
      ? productTruth.recent_commits
          .slice(0, 10)
          .map((c) => `- \`${c.hash}\` (${c.date}): ${c.message}`)
          .join("\n")
      : "- Initial project scaffolding";
  const roster = getCompanyRoster(activeAgents);
  const departmentLines = roster
    .map((ag) => `- **${ag.name} (\`${ag.id}\` / \`${ag.initials}\`)**: ${ag.role}`)
    .join("\n");

  const optionalMetaLines: string[] = [];
  if (productTruth.deployment.url) {
    optionalMetaLines.push(
      `- **Live Deployment**: ${productTruth.deployment.url} (\`${productTruth.deployment.status}\`, source: \`${productTruth.deployment.source}\`)`
    );
  }
  if (htmlTitle && htmlTitle !== tagline) {
    optionalMetaLines.push(`- **Application Title**: ${htmlTitle}`);
  }
  if (htmlDescription && htmlDescription !== resolvedDescription) {
    optionalMetaLines.push(`- **Meta Description**: ${htmlDescription}`);
  }
  if (initialPrompt) {
    optionalMetaLines.push(`- **Founder's Initial Build Prompt**: "${initialPrompt}"`);
  }
  const fileTreePreview = `${treeLines.slice(0, 40).join("\n")}${
    treeLines.length > 40
      ? `\n- ... (${treeLines.length - 40} more files — use \`find\` or \`ls\` to explore)`
      : ""
  }`;
  const companyMd = `${renderPromptTemplate("runtime/company-overview.md", {
    companyName: formattedCompanyName,
    tagline,
    description: resolvedDescription,
    stage: productTruth.stage,
    optionalMetaBlock: optionalMetaLines.join("\n"),
    projectName,
    techStackLine:
      techStack.length > 0
        ? techStack.join(", ")
        : "TypeScript / JavaScript, Vite, React, Bun",
    milestoneLines,
    fileCount: walkedFiles.length,
    fileTreePreview,
    departmentLines,
  })}\n`;

  const activePort = Number(process.env.BACKEND_PORT || process.env.PORT || 8000);
  const cliOpts = { embedSecrets: options?.embedCliSecrets !== false };
  const releaseBridgeContent = buildReleaseCliScript(projectName, activePort, cliOpts);
  const engBridgeContent = buildEngineeringCliScript(projectName, activePort, cliOpts);
  const demoBridgeContent = buildDemoCliScript(projectName, activePort, cliOpts);
  const mediaBridgeContent = buildMediaCliScript(projectName, activePort, cliOpts);
  const researchBridgeContent = buildResearchCliScript(projectName, activePort, cliOpts);
  const leadsBridgeContent = buildLeadsCliScript(projectName, activePort, cliOpts);
  const syncedLeadsSnapshot: SyncableMountFile[] =
    companyStateSidecar && companyStateSidecar.leads.length > 0
      ? [makeMountFile("company/artifacts/sales/leads.json", JSON.stringify(companyStateSidecar.leads, null, 2))]
      : [];

  const mountFiles: SyncableMountFile[] = [
    makeMountFile("company/PRODUCT_TRUTH.json", JSON.stringify(productTruth, null, 2)),
    makeMountFile("company/COMPANY.md", companyMd),
    makeMountFile(".tools/bin/crbn-release", releaseBridgeContent),
    makeMountFile(".tools/bin/crbn-engineering", engBridgeContent),
    makeMountFile(".tools/bin/crbn-demo", demoBridgeContent),
    makeMountFile(".tools/bin/crbn-media", mediaBridgeContent),
    makeMountFile(".tools/bin/crbn-research", researchBridgeContent),
    makeMountFile(".tools/bin/crbn-leads", leadsBridgeContent),
    ...syncedLeadsSnapshot,
    ...syncedScreenshotFiles,
  ];

  return {
    companyName: formattedCompanyName,
    projectName,
    tagline,
    description: resolvedDescription,
    htmlTitle,
    htmlDescription,
    initialPrompt,
    recentPrompts,
    recentCommits: productTruth.recent_commits,
    techStack,
    scripts,
    treeSummary,
    companyMd,
    contextReadmeMd: companyMd,
    productTruth,
    isWorkingTreeDirty,
    mountFiles,
    roster,
  };
}

/**
 * Merges the live 80degrees company & codebase context block into an agent's AGENTS.md
 * while preserving the underlying Agenta template's native skill/workflow playbook.
 */
export interface AttachedSubagentSummary {
  slug: string;
  name: string;
  initials?: string;
  role?: string;
  description?: string;
  isCustom?: boolean;
}

const ROLE_ALLOWED_APPROVAL_ACTIONS: Record<string, string> = {
  ops: "deploy_prod|publish_release|publish_post|launch_ad_campaign|send_campaign|refund",
  changelog: "publish_release",
  growth: "launch_ad_campaign|ad_spend_change|publish_post",
  copywriter: "publish_post|send_campaign",
  sales: "send_campaign|send_proposal",
  finance: "refund",
};

function buildBlackboardSectionForRole(
  canonicalAgentId: string,
  primaryInstructions: string
): string {
  const isCoordinator = canonicalAgentId === "ops" || canonicalAgentId === "growth";
  const approvalActions = ROLE_ALLOWED_APPROVAL_ACTIONS[canonicalAgentId];
  const lines: string[] = [];
  if (isCoordinator) {
    if (!primaryInstructions.includes("blackboard briefing")) {
      lines.push("- `.tools/bin/blackboard briefing` — Situational summary & active counts");
    }
    lines.push(
      "- `.tools/bin/blackboard agents` — Active company agents & IDs",
      "- `.tools/bin/blackboard tasks [status]` — List Kanban tasks"
    );
  }
  if (!primaryInstructions.includes("blackboard task-create")) {
    lines.push(
      '- `.tools/bin/blackboard task-create "<title>" "<desc>" [low|medium|high|urgent] [dep_uuid_csv] [assignee]`'
    );
  }
  if (!primaryInstructions.includes("blackboard task-update")) {
    lines.push(
      "- `.tools/bin/blackboard task-update <task_id> <backlog|in_progress|review|done|blocked> [commit_hash]`"
    );
  }
  if (!primaryInstructions.includes("blackboard artifact-create")) {
    lines.push(
      '- `.tools/bin/blackboard artifact-create <bug_reproduction|live_url|launch_kit|research|git_milestone|generic> "<title>" \'<json>\' [task_id]` (or call the structured `blackboard` tool directly; list with `artifacts [type]`)'
    );
  } else if (!primaryInstructions.includes("blackboard artifacts")) {
    lines.push("- `.tools/bin/blackboard artifacts [type]` — List existing Blackboard artifacts");
  }
  if (approvalActions && !primaryInstructions.includes("blackboard approval-request")) {
    lines.push(
      `- \`.tools/bin/blackboard approval-request <${approvalActions}> '<json>' [task_id]\``
    );
  }
  return lines.length > 0
    ? `## Blackboard CLI (\`.tools/bin/blackboard\`)\n${lines.join("\n")}`
    : "";
}

function truncateContextLine(text: string, maxChars = 360): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > maxChars ? `${clean.slice(0, maxChars - 1)}…` : clean;
}

export function mergeCompanyContextIntoAgentsMd(
  agent: {
    id: string;
    workflowId?: string;
    name: string;
    role?: string;
    description?: string;
    instructionsPrompt?: (projectName: string, projectDesc?: string) => string;
  },
  bundle: ProjectContextBundle,
  existingAgentsMd?: string,
  attachedSubagents?: AttachedSubagentSummary[]
): string {
  const canonicalAgentId =
    ROLE_ALIASES[agent.id.trim().toLowerCase()] || agent.id.trim().toLowerCase();
  const baselineTpl =
    typeof agent.instructionsPrompt !== "function"
      ? BASELINE_COMPANY_AGENTS.find((b) => b.id.toLowerCase() === canonicalAgentId)
      : undefined;
  const instructionsFn = agent.instructionsPrompt || baselineTpl?.instructionsPrompt;
  const defaultRolePrompt =
    typeof instructionsFn === "function"
      ? instructionsFn(bundle.companyName, bundle.description).trim()
      : `# ${agent.name}\n\nYou are **${agent.name}** (${agent.role || agent.description || "Specialist Agent"}) for **${bundle.companyName}**.`;

  let strippedExisting = (existingAgentsMd || "").trim();
  if (
    strippedExisting.includes(COMPANY_CONTEXT_START_MARKER) &&
    strippedExisting.includes(COMPANY_CONTEXT_END_MARKER)
  ) {
    const startIdx = strippedExisting.indexOf(COMPANY_CONTEXT_START_MARKER);
    const endIdx =
      strippedExisting.indexOf(COMPANY_CONTEXT_END_MARKER) + COMPANY_CONTEXT_END_MARKER.length;
    strippedExisting = (strippedExisting.slice(0, startIdx) + strippedExisting.slice(endIdx))
      .replace(/^(?:\s*---\s*)+/, "")
      .trim();
  }

  const rawPrimary = strippedExisting || defaultRolePrompt;
  const primaryInstructions = rawPrimary.replace(
    /- \*\*Direct Subagent Delegation \(Immediate Execution\)\*\*:[^\n]*/g,
    "- **Direct Subagent Delegation (When Attached)**: Only invoke or claim specialist Subagents that are explicitly present in your current tool list; if none are attached, execute directly with your own tools or coordinate via `.tools/bin/blackboard`."
  );

  const meaningfulPrompts = bundle.recentPrompts.filter(
    (m) =>
      m.prompt &&
      m.prompt !== "Initial Project State" &&
      !/^con(?:ti|it)nue$/i.test(m.prompt.trim())
  );
  const recentMilestonesPreview =
    meaningfulPrompts.length > 0
      ? meaningfulPrompts
          .slice(-5)
          .map((m) => `  - Step ${m.step} (\`${m.commit || "latest"}\`): ${truncateContextLine(m.prompt, 120)}`)
          .join("\n")
      : "";

  const rosterPool = bundle.roster || getCompanyRoster();
  const defaultChildIds = getDefaultSubagentIdsForParent(agent.id, rosterPool);
  const effectiveSubagents: AttachedSubagentSummary[] = Array.isArray(attachedSubagents)
    ? attachedSubagents
    : defaultChildIds
    ? defaultChildIds.flatMap((childId) => {
        const found = rosterPool.find(
          (r) => !r.isEngineering && r.id.toLowerCase() === childId.toLowerCase()
        );
        if (!found) return [];
        const grandchildIds = getDefaultSubagentIdsForParent(found.id, rosterPool) || [];
        const grandchildLabels = grandchildIds
          .map((gid) => {
            const gc = rosterPool.find(
              (r) => !r.isEngineering && r.id.toLowerCase() === gid.toLowerCase()
            );
            if (!gc) return "";
            return `${gc.name} (\`${gc.slug || gc.templateKey || gc.id}\`)`;
          })
          .filter(Boolean);
        const baseRoleDesc = found.role || "Attached specialist subagent";
        const fullDesc =
          grandchildLabels.length > 0
            ? `${baseRoleDesc}; orchestrates ${grandchildLabels.join(", ")}`
            : baseRoleDesc;
        return [
          {
            slug: found.slug || found.templateKey || found.id,
            name: found.name,
            initials: found.initials,
            role: found.role,
            description: fullDesc,
            isCustom: found.isCustom,
          },
        ];
      })
    : [];
  const subagentRosterLines = effectiveSubagents
    .map(
      (r) =>
        `- **${r.name}** (\`${r.slug}\`${r.initials ? ` / \`${r.initials}\`` : ""}${
          r.isCustom ? ", Custom Agent" : ""
        }): ${r.description || r.role || "Attached specialist subagent"}`
    )
    .join("\n");

  const subagentSection = subagentRosterLines
    ? `## Attached Subagents (Direct Tool Delegation)\nOnly the following specialist subagents are attached and callable as tools:\n${subagentRosterLines}\n- Call independent subagents in parallel when a request spans multiple domains.\n- Answer subagent clarifying questions from workspace files yourself; ask the founder only when human business input is required.`
    : "";
  const ownedDept = canonicalAgentId === "creative" ? null : primaryDashboardForAgentId(agent.id);
  const dashboardSection = ownedDept
    ? `## Live Department Dashboard (\`${dashboardMountPathFor(ownedDept)}\`)\n- Keep \`${dashboardMountPathFor(ownedDept)}\` (\`title\`, \`summary\`, \`updatedAt\`, \`kpis[]\`, \`sections[]\`) updated and save deliverables under \`company/artifacts/${ownedDept}/\`.\n- Write concise, founder-facing dashboard copy: 1-sentence summary, short KPI values (<=16 chars), human deliverable titles, and no raw UUIDs, commit hashes, or JSON sidecar manifests.`
    : "";

  const truth = bundle.productTruth;
  const stageGuardRule =
    truth.stage === "idea_only"
      ? `- **STAGE RULE (\`idea_only\`)**: No user-facing code has shipped yet (Turn 1 building). Never claim shipped features, fabricate release notes, or stage public launch/ad campaigns; ground all work in \`founder_initial_prompt\`.`
      : `- **STAGE RULE (\`${truth.stage}\`)**: Claim **only** features, routes, and pricing verified in \`company/PRODUCT_TRUTH.json\` or workspace source files. Never invent capabilities or use AI filler buzzwords.`;

  const projectMetaLines: string[] = [];
  if (truth.deployment.url) {
    projectMetaLines.push(
      `- **Live Deployment**: ${truth.deployment.url} (\`${truth.deployment.status}\`, source: \`${truth.deployment.source}\`)`
    );
  }
  const descAlreadyContainsPrompt =
    Boolean(bundle.initialPrompt) &&
    bundle.description.toLowerCase().includes(bundle.initialPrompt!.slice(0, 40).toLowerCase());
  if (bundle.initialPrompt && !descAlreadyContainsPrompt) {
    projectMetaLines.push(`- **Founder Prompt**: "${truncateContextLine(bundle.initialPrompt)}"`);
  }

  const identityPayload = JSON.stringify({
    project: bundle.projectName,
    role: agent.id,
    workflowId: agent.workflowId || "",
    name: agent.name,
  });

  const authorizedTools: string[] = [
    `- \`company/PRODUCT_TRUTH.json\`: Ground truth (stage,${
      canonicalAgentId === "creative" ? "" : " `release_state`,"
    } routes, features, pricing, brand tokens, screenshots).`,
  ];
  if (canonicalAgentId !== "creative") {
    authorizedTools.push(
      `- **Native Read-Only Git (\`bash\`)**: \`git status --short\`, \`git log --stat -n 20\`, \`git show <sha>\`, \`git diff <from>..<to>\`, \`git tag -l\`.`
    );
  }
  if (
    isCliToolAllowedForRole("crbn-release", canonicalAgentId) &&
    canonicalAgentId === "changelog" &&
    !primaryInstructions.includes(".tools/bin/crbn-release")
  ) {
    authorizedTools.push(
      `- \`.tools/bin/crbn-release context\`: Release watermark, tags, unreleased commits, and GitHub releases/PRs.`
    );
  }
  if (canonicalAgentId === "ops" && !primaryInstructions.includes(".tools/bin/crbn-engineering")) {
    authorizedTools.push(
      `- \`.tools/bin/crbn-engineering "<coding task>" [task_uuid]\`: Dispatch coding work to the local Engineering Agent (\`omp\`).`
    );
  }
  if (
    isCliToolAllowedForRole("crbn-demo", canonicalAgentId) &&
    !primaryInstructions.includes(".tools/bin/crbn-demo")
  ) {
    authorizedTools.push(
      `- \`.tools/bin/crbn-demo <inspect|record|screenshot|check-preview> --route <path> --aspect <16:9|9:16> --out <company/artifacts/growth/...>\`: Inspect live DOM, capture screenshots, or record demo \`.mp4\` videos.`
    );
  }
  if (
    isCliToolAllowedForRole("crbn-media", canonicalAgentId) &&
    !primaryInstructions.includes(".tools/bin/crbn-media")
  ) {
    authorizedTools.push(
      `- \`.tools/bin/crbn-media <card|carousel|tts|bg-image> --spec '<json>' --out <company/artifacts/growth/...>\`: Render branded social cards, 4:5 PNG/PDF carousels, thumbnails, and \`og:image\` graphics.`
    );
  }
  if (
    isCliToolAllowedForRole("crbn-research", canonicalAgentId) &&
    canonicalAgentId !== "ops" &&
    !primaryInstructions.includes(".tools/bin/crbn-research")
  ) {
    authorizedTools.push(
      `- \`.tools/bin/crbn-research <reddit|hn|youtube|producthunt|ad-library|serp|seo-audit> "<query>" [--limit N] [--min-days 30]\`: Cited buyer-pain, ad-library, and SEO/GEO research.`
    );
  }
  if (
    isCliToolAllowedForRole("crbn-leads", canonicalAgentId) &&
    canonicalAgentId === "sales" &&
    !primaryInstructions.includes(".tools/bin/crbn-leads")
  ) {
    authorizedTools.push(
      `- \`.tools/bin/crbn-leads <discover|enrich|list|upsert|sync-crm> ...\`: Discover, enrich, and manage deduplicated ICP leads.`
    );
  }

  const workspaceGuidanceBlock = renderPromptTemplate("runtime/workspace-context.md", {
    identityPayload,
    subagentSection,
    companyName: bundle.companyName,
    productSummary: truncateContextLine(bundle.description),
    stage: truth.stage,
    stackSummary:
      bundle.techStack.length > 0 ? bundle.techStack.join(", ") : "React, Vite, TypeScript",
    projectMetaLines: projectMetaLines.join("\n"),
    stageGuardRule,
    recentMilestonesBlock: recentMilestonesPreview
      ? `- **Recent Milestones**:\n${recentMilestonesPreview}`
      : "",
    authorizedToolsLines: authorizedTools.join("\n"),
    dashboardSection,
    blackboardSection: buildBlackboardSectionForRole(canonicalAgentId, primaryInstructions),
  });
  return `${primaryInstructions}\n\n${workspaceGuidanceBlock}`;
}
