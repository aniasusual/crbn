import { signWorkspaceAgentIdentity } from "./workspace-identity-auth";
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
  isMeaningfulUserPrompt,
  readInitialPromptFromMetaOrChat,
  type ProductTruth,
  type ProductTruthCommit,
} from "./product-truth";
import { readCachedProjectScreenshots } from "./preview-capture";
import { listLeads, readCompanyReleaseState } from "./leads-service";
import { renderPromptTemplate } from "../prompts/loader";
import {
  isCompanyToolAllowedForAgent,
  resolveAgentAllowedDomainTools,
} from "./company-tools-domain";
export interface SyncableMountFile {
  /** Workspace-relative path (e.g. "company/COMPANY.md") */
  path: string;
  content: string | Uint8Array;
  sha256: string;
}

export interface ProjectOnboardingProfile {
  northStar?: string;
  audience?: string;
  audienceDetail?: string;
  wedges?: string[];
  voice?: string;
  monetization?: string;
  stage?: string;
  guardrails?: string[];
  priorities?: string[];
  instructions?: string;
}

export interface ProjectContextBundle {
  companyName: string;
  projectName: string;
  tagline: string;
  description: string;
  htmlTitle?: string;
  htmlDescription?: string;
  initialPrompt?: string;
  founderGoal?: string;
  onboardingProfile?: ProjectOnboardingProfile;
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
  founderGoal?: string | null;
  onboardingProfile?: ProjectOnboardingProfile | null;
  fetchImpl?: typeof fetch;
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
  "80degrees — web preview": true,
  "80degrees - web preview": true,
  "80degrees – web preview": true,
  "3d game preview": true,
  "standing by": true,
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

/**
 * Universal, stack-agnostic check verifying whether a project contains any real user work
 * or imported source files beyond an untouched starter template scaffold.
 */
export async function inspectProjectHasRealContent(projectPath: string): Promise<boolean> {
  const walkedFiles = await walkProjectFiles(projectPath);
  if (walkedFiles.length === 0) {
    return false;
  }
  if (!fsSync.existsSync(path.join(projectPath, ".git"))) {
    return true;
  }

  const [gitSubjectsRaw, gitRemoteRaw, gitPorcelainRaw] = await Promise.all([
    runGitCommand(projectPath, ["log", "-n", "15", "--pretty=format:%s"]),
    runGitCommand(projectPath, ["remote"]),
    runGitCommand(projectPath, ["status", "--porcelain"]),
  ]);

  const dirtyAppPaths = gitPorcelainRaw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/^[MADRCU?!]{1,2}\s+/, "").replace(/^"|"$/g, ""))
    .filter((rel) => {
      const base = path.basename(rel);
      if (Object.hasOwn(IGNORED_FILES, base)) return false;
      if (
        rel.startsWith(".80degrees") ||
        rel === "company" ||
        rel.startsWith("company/") ||
        rel.startsWith(".agents/") ||
        rel === ".agents" ||
        rel.startsWith(".omp/") ||
        rel.startsWith(".crbn/")
      ) {
        return false;
      }
      return true;
    });

  const nonBadgeDirtyPaths: string[] = [];
  for (const rel of dirtyAppPaths) {
    if (rel.toLowerCase() === "index.html") {
      try {
        const html = await fs.readFile(path.join(projectPath, rel), "utf-8");
        if (
          /<title>\s*80degrees\s*[—–-]\s*Web Preview\s*<\/title>/i.test(html) ||
          /<title>\s*3D Game Preview\s*<\/title>/i.test(html)
        ) {
          continue;
        }
      } catch {}
    }
    nonBadgeDirtyPaths.push(rel);
  }
  if (nonBadgeDirtyPaths.length > 0) {
    return true;
  }

  if (gitRemoteRaw.trim().length > 0) {
    return true;
  }

  try {
    const metaPath = path.join(projectPath, ".80degrees_meta.json");
    if (fsSync.existsSync(metaPath)) {
      const meta = JSON.parse(await fs.readFile(metaPath, "utf-8")) as { template?: unknown };
      if (meta.template === "local_import") {
        return true;
      }
    }
  } catch {}

  const subjects = gitSubjectsRaw
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const hasNonScaffoldCommit = subjects.some((msg) => {
    const low = msg.toLowerCase();
    return (
      low !== "initial project state" &&
      low !== "initial repository state" &&
      low !== "initial commit" &&
      !low.startsWith("chore: initial")
    );
  });
  if (hasNonScaffoldCommit) {
    return true;
  }

  try {
    const cpPath = path.join(projectPath, ".80degrees_checkpoints.json");
    if (fsSync.existsSync(cpPath)) {
      const cpData = JSON.parse(await fs.readFile(cpPath, "utf-8")) as {
        steps?: Array<{ prompt?: string; step_number?: number }>;
      };
      const steps = Array.isArray(cpData.steps) ? cpData.steps : [];
      const hasUserStep = steps.some(
        (s) =>
          (typeof s.step_number === "number" && s.step_number > 0) ||
          (s.prompt &&
            s.prompt !== "Initial Project State" &&
            s.prompt !== "Initial Repository State" &&
            isMeaningfulUserPrompt(s.prompt))
      );
      if (hasUserStep) {
        return true;
      }
    }
  } catch {}

  return false;
}

export async function buildProjectContextBundle(
  projectPath: string,
  projectName: string,
  companyName?: string,
  taglineInput?: string,
  activeAgents?: Array<Partial<ResolvedAgentMeta>>,
  options?: BuildProjectContextOptions
): Promise<ProjectContextBundle> {
  let persistedName: string | undefined;
  let persistedTagline: string | undefined;
  let persistedGoal: string | undefined;
  let persistedAgents: Array<Partial<ResolvedAgentMeta>> | undefined;
  let persistedProfile: ProjectOnboardingProfile | undefined;
  try {
    const compFile = path.join(projectPath, ".80degrees_company.json");
    if (fsSync.existsSync(compFile)) {
      const rawComp = JSON.parse(await fs.readFile(compFile, "utf-8")) as {
        name?: unknown;
        tagline?: unknown;
        founderGoal?: unknown;
        onboardingProfile?: unknown;
        agents?: unknown;
      };
      if (typeof rawComp.name === "string" && rawComp.name.trim()) {
        persistedName = rawComp.name.trim();
      }
      if (typeof rawComp.tagline === "string" && rawComp.tagline.trim()) {
        persistedTagline = rawComp.tagline.trim();
      }
      if (typeof rawComp.founderGoal === "string" && rawComp.founderGoal.trim()) {
        persistedGoal = rawComp.founderGoal.trim();
      }
      if (
        rawComp.onboardingProfile &&
        typeof rawComp.onboardingProfile === "object" &&
        !Array.isArray(rawComp.onboardingProfile)
      ) {
        persistedProfile = rawComp.onboardingProfile as ProjectOnboardingProfile;
      }
      if (Array.isArray(rawComp.agents)) {
        persistedAgents = rawComp.agents as Array<Partial<ResolvedAgentMeta>>;
      }
    }
  } catch {}

  const effectiveCompanyNameInput = companyName || persistedName;
  const effectiveTaglineInput = taglineInput ?? persistedTagline;
  const effectiveActiveAgents = activeAgents ?? persistedAgents;
  const onboardingProfile = options?.onboardingProfile || persistedProfile || undefined;
  const founderGoal =
    (typeof options?.founderGoal === "string" && options.founderGoal.trim()) ||
    persistedGoal ||
    undefined;
  const rawInputName = (effectiveCompanyNameInput || projectName).trim();
  let formattedCompanyName =
    effectiveCompanyNameInput?.trim() ||
    rawInputName
      .split(/[-_]+/)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ")
      .trim() ||
    projectName;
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
          s.prompt !== "Initial Repository State" &&
          isMeaningfulUserPrompt(s.prompt)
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
    effectiveTaglineInput && !effectiveTaglineInput.startsWith("Autonomous business ")
      ? effectiveTaglineInput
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
  const [gitCommitsRaw, gitPorcelainRaw, releaseState, projectLeads] = await Promise.all([
    runGitCommand(projectPath, [
      "log",
      "-n",
      "30",
      "--abbrev=8",
      "--date=short",
      "--pretty=format:%h%x1f%ad%x1f%s%x1e",
    ]),
    runGitCommand(projectPath, ["status", "--porcelain"]),
    readCompanyReleaseState(projectPath).catch(() => null),
    listLeads(projectPath, { includeDisqualified: true }).catch(() => []),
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
    releaseState: releaseState || null,
    probeDeployment: options?.probeDeployment,
    fetchImpl: options?.fetchImpl,
  });
  if (onboardingProfile?.audience && !productTruth.target_buyer) {
    productTruth.target_buyer = onboardingProfile.audienceDetail
      ? `${onboardingProfile.audience} — ${onboardingProfile.audienceDetail}`
      : onboardingProfile.audience;
  }
  if (onboardingProfile?.wedges && onboardingProfile.wedges.length > 0) {
    productTruth.core_wedge = onboardingProfile.wedges.join(" · ");
  }
  if (onboardingProfile?.voice) {
    productTruth.brand_voice = onboardingProfile.voice;
  }
  if (onboardingProfile?.northStar) {
    productTruth.north_star_goal = onboardingProfile.northStar;
  }
  if (onboardingProfile?.guardrails && onboardingProfile.guardrails.length > 0) {
    productTruth.growth_guardrails = onboardingProfile.guardrails;
  }
  if (onboardingProfile?.monetization) {
    productTruth.monetization_model = onboardingProfile.monetization;
  }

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
  const roster = getCompanyRoster(effectiveActiveAgents);
  const departmentLines = roster
    .map((ag) => `- **${ag.name} (\`${ag.id}\` / \`${ag.initials}\`)**: ${ag.role}`)
    .join("\n");

  const optionalMetaLines: string[] = [];
  if (onboardingProfile?.northStar) {
    optionalMetaLines.push(`- **30-Day North Star Goal**: ${onboardingProfile.northStar}`);
  }
  if (onboardingProfile?.audience) {
    const audLabel = onboardingProfile.audienceDetail
      ? `${onboardingProfile.audience} (${onboardingProfile.audienceDetail})`
      : onboardingProfile.audience;
    optionalMetaLines.push(`- **Target Audience**: ${audLabel}`);
  }
  if (onboardingProfile?.wedges && onboardingProfile.wedges.length > 0) {
    optionalMetaLines.push(
      `- **Core Product Wedge (Why We Win)**: ${onboardingProfile.wedges.join(" · ")}`
    );
  }
  if (onboardingProfile?.voice) {
    optionalMetaLines.push(`- **Public Brand Voice & Tone**: ${onboardingProfile.voice}`);
  }
  if (onboardingProfile?.monetization) {
    optionalMetaLines.push(`- **Monetization Model**: ${onboardingProfile.monetization}`);
  }
  if (onboardingProfile?.stage) {
    optionalMetaLines.push(`- **Founder-Reported Stage**: ${onboardingProfile.stage}`);
  }
  if (onboardingProfile?.guardrails && onboardingProfile.guardrails.length > 0) {
    optionalMetaLines.push(
      `- **Founder Boundaries & Guardrails**: ${onboardingProfile.guardrails.join(" · ")}`
    );
  }
  if (onboardingProfile?.priorities && onboardingProfile.priorities.length > 0) {
    optionalMetaLines.push(
      `- **Immediate Priorities**: ${onboardingProfile.priorities.join(" · ")}`
    );
  }
  if (onboardingProfile?.instructions) {
    optionalMetaLines.push(`- **Founder Instructions**: "${onboardingProfile.instructions}"`);
  } else if (founderGoal) {
    optionalMetaLines.push(`- **Founder's Stated Situation & Goal**: "${founderGoal}"`);
  }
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

  const syncedLeadsSnapshot: SyncableMountFile[] =
    projectLeads.length > 0
      ? [makeMountFile("company/artifacts/sales/leads.json", JSON.stringify(projectLeads, null, 2))]
      : [];

  const mountFiles: SyncableMountFile[] = [
    makeMountFile("company/PRODUCT_TRUTH.json", JSON.stringify(productTruth, null, 2)),
    makeMountFile("company/COMPANY.md", companyMd),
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
    ...(founderGoal ? { founderGoal } : {}),
    ...(onboardingProfile ? { onboardingProfile } : {}),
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
  const opsList: string[] = [];
  if (isCoordinator) {
    if (!primaryInstructions.includes('action: "briefing"')) opsList.push("`briefing`");
    opsList.push("`agents`", "`tasks`");
  }
  if (!primaryInstructions.includes('action: "task_create"')) opsList.push("`task_create`");
  if (!primaryInstructions.includes('action: "task_update"')) opsList.push("`task_update`");
  if (!primaryInstructions.includes('action: "artifact_create"')) {
    opsList.push("`artifact_create`", "`artifacts`");
  } else if (!primaryInstructions.includes('action: "artifacts"')) {
    opsList.push("`artifacts`");
  }
  const lines: string[] = [];
  if (opsList.length > 0) {
    lines.push(`- Actions: ${opsList.join(", ")} (full schema in \`blackboard\` tool).`);
  }
  if (approvalActions && !primaryInstructions.includes('action: "approval_request"')) {
    lines.push(
      `- Approvals: \`blackboard({ action: "approval_request", actionType: "${approvalActions}", payload, taskId })\`.`
    );
  }
  return lines.length > 0 ? `## Blackboard (\`blackboard\`)\n${lines.join("\n")}` : "";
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
  attachedSubagents?: AttachedSubagentSummary[],
  workspaceTools?: readonly string[]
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
    "- **Direct Subagent Delegation (When Attached)**: Only invoke or claim specialist Subagents that are explicitly present in your current tool list; if none are attached, execute directly with your own tools or coordinate via the `blackboard` tool."
  );

  const meaningfulPrompts = bundle.recentPrompts.filter((m) => {
    const p = (m.prompt || "").trim();
    if (!p || p === "Initial Project State" || /^con(?:ti|it)nue$/i.test(p)) return false;
    if (/^(?:\d+\)\s*run\s+bash|\d+\)\s*call\s+`?crbn_|use\s+crbn_media\s*\(do\s+not\s+edit)/i.test(p)) {
      return false;
    }
    return true;
  });
  const recentMilestonesPreview =
    meaningfulPrompts.length > 0
      ? meaningfulPrompts
          .slice(-3)
          .map((m) => `  - Step ${m.step} (\`${m.commit || "latest"}\`): ${truncateContextLine(m.prompt, 110)}`)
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
    ? `## Attached Subagents (Direct Tool Delegation)\nCallable specialist subagent tools (invoke independent subagents in parallel; answer code-verifiable subagent questions yourself before asking the founder):\n${subagentRosterLines}`
    : "";
  const ownedDept = canonicalAgentId === "creative" ? null : primaryDashboardForAgentId(agent.id);
  const dashboardSection = ownedDept
    ? `## Live Department Dashboard (\`${dashboardMountPathFor(ownedDept)}\`)\n- Keep \`${dashboardMountPathFor(ownedDept)}\` scannable in 5s: \`summary\` <= 18 plain-English words; \`kpis\` <= 3 key metrics (labels/values <= 14 chars, no filler counts); \`sections\` <= 2 sections (<= 5 items each, save files in \`company/artifacts/${ownedDept}/${ownedDept === "hq" ? "`, no duplicate task tables" : "`"}).`
    : "";

  const truth = bundle.productTruth;
  const stageGuardRule =
    truth.stage === "idea_only"
      ? `- **STAGE RULE (\`idea_only\`)**: No user-facing code has shipped yet (Turn 1 building). Never claim shipped features, fabricate release notes, or stage public launch/ad campaigns; ground all work in \`founder_initial_prompt\`.`
      : `- **STAGE RULE (\`${truth.stage}\`)**: Claim **only** features, routes, and pricing verified in \`company/PRODUCT_TRUTH.json\` or workspace source files. Never invent capabilities or use AI filler buzzwords.`;

  const projectMetaLines: string[] = [];
  if (bundle.onboardingProfile?.northStar) {
    projectMetaLines.push(
      `- **30-Day North Star Goal**: ${truncateContextLine(bundle.onboardingProfile.northStar)}`
    );
  }
  if (bundle.onboardingProfile?.audience) {
    const audLabel = bundle.onboardingProfile.audienceDetail
      ? `${bundle.onboardingProfile.audience} (${bundle.onboardingProfile.audienceDetail})`
      : bundle.onboardingProfile.audience;
    projectMetaLines.push(`- **Target Audience**: ${truncateContextLine(audLabel)}`);
  }
  if (bundle.onboardingProfile?.wedges && bundle.onboardingProfile.wedges.length > 0) {
    projectMetaLines.push(
      `- **Core Product Wedge**: ${truncateContextLine(bundle.onboardingProfile.wedges.join(" · "))}`
    );
  }
  if (bundle.onboardingProfile?.voice) {
    projectMetaLines.push(
      `- **Public Voice & Tone**: ${truncateContextLine(bundle.onboardingProfile.voice)}`
    );
  }
  if (bundle.onboardingProfile?.monetization) {
    projectMetaLines.push(
      `- **Monetization Model**: ${truncateContextLine(bundle.onboardingProfile.monetization)}`
    );
  }
  if (bundle.onboardingProfile?.stage) {
    projectMetaLines.push(
      `- **Founder-Reported Stage**: ${truncateContextLine(bundle.onboardingProfile.stage)}`
    );
  }
  if (
    bundle.onboardingProfile?.guardrails &&
    bundle.onboardingProfile.guardrails.length > 0
  ) {
    projectMetaLines.push(
      `- **Founder Boundaries (MUST OBEY)**: ${truncateContextLine(bundle.onboardingProfile.guardrails.join(" · "))}`
    );
  }
  if (
    bundle.onboardingProfile?.priorities &&
    bundle.onboardingProfile.priorities.length > 0
  ) {
    projectMetaLines.push(
      `- **Immediate Priorities**: ${truncateContextLine(bundle.onboardingProfile.priorities.join(" · "))}`
    );
  }
  if (bundle.onboardingProfile?.instructions) {
    projectMetaLines.push(
      `- **Founder Instructions**: "${truncateContextLine(bundle.onboardingProfile.instructions)}"`
    );
  } else if (bundle.founderGoal) {
    projectMetaLines.push(
      `- **Founder's Current Situation & Goal**: "${truncateContextLine(bundle.founderGoal)}"`
    );
  }
  if (truth.deployment.url) {
    projectMetaLines.push(
      `- **Live Deployment**: ${truth.deployment.url} (\`${truth.deployment.status}\`, source: \`${truth.deployment.source}\`)`
    );
  }
  const isScratchDiagnosticPrompt =
    Boolean(bundle.initialPrompt) &&
    /^(?:do\s+not\s+edit\s+src\/|\d+\)\s*run\s+bash|\d+\)\s*call\s+`?crbn_|use\s+crbn_media\s*\(do\s+not\s+edit)/i.test(
      bundle.initialPrompt!.trim()
    );
  const descAlreadyContainsPrompt =
    Boolean(bundle.initialPrompt) &&
    bundle.description.toLowerCase().includes(bundle.initialPrompt!.slice(0, 40).toLowerCase());
  if (bundle.initialPrompt && !descAlreadyContainsPrompt && !isScratchDiagnosticPrompt) {
    projectMetaLines.push(`- **Founder Prompt**: "${truncateContextLine(bundle.initialPrompt)}"`);
  }

  const effectiveTools = resolveAgentAllowedDomainTools(
    canonicalAgentId,
    workspaceTools
  );

  const identityPayload = JSON.stringify({
    project: bundle.projectName,
    role: agent.id,
    workflowId: agent.workflowId || "",
    name: agent.name,
    tools: effectiveTools,
    sig: signWorkspaceAgentIdentity({
      project: bundle.projectName,
      role: agent.id,
    }),
  });

  const hasTool = (toolName: Parameters<typeof isCompanyToolAllowedForAgent>[0]): boolean =>
    effectiveTools.includes(toolName);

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
    hasTool("crbn_engineering") &&
    !primaryInstructions.includes("crbn_engineering")
  ) {
    authorizedTools.push(
      `- \`crbn_engineering({ prompt, taskId })\`: Dispatch coding work to the local Engineering Agent.`
    );
  }
  if (
    hasTool("crbn_demo") &&
    !primaryInstructions.includes("crbn_demo")
  ) {
    authorizedTools.push(
      `- \`crbn_demo({ op: "inspect" | "screenshot" | "record" | "check_preview", route, aspect, out })\`: Inspect live DOM, capture screenshots, or record demo \`.mp4\` videos.`
    );
  }
  if (
    hasTool("crbn_media") &&
    !primaryInstructions.includes("crbn_media")
  ) {
    authorizedTools.push(
      `- \`crbn_media({ op: "card" | "carousel" | "image" | "bg_image" | "tts" | "music" | "ai_clip" | "compose", spec, out })\`: Render branded social cards, 4:5 PNG/PDF carousels, AI images, audio, and story videos.`
    );
  }
  if (
    hasTool("crbn_research") &&
    !primaryInstructions.includes("crbn_research")
  ) {
    authorizedTools.push(
      `- \`crbn_research({ source: "teardown" | "diff" | "evidence" | "content" | "reddit" | "hn" | "youtube" | "producthunt" | "ad_library" | "serp", query, url })\`: Cited competitor teardowns, ad-library, and Reddit/HN/YouTube/SERP research.`
    );
  }
  if (
    hasTool("crbn_leads") &&
    !primaryInstructions.includes("crbn_leads")
  ) {
    authorizedTools.push(
      `- \`crbn_leads({ action: "discover" | "enrich" | "list" | "upsert" | "suppress", ... })\`: Discover, enrich, and manage deduplicated ICP leads in the Sales Pipeline.`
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
