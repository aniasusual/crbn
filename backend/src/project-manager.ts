import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { SessionManager } from "../../pi-harness/packages/coding-agent/src/index";
import { CheckpointManager } from "./checkpoint-manager";
import type { DevServerManager } from "./dev-server";
import { getAugmentedEnv } from "./runtime-env";
import { TemplateService } from "./templates/template-service";
import { telemetry } from "./telemetry-service";
import { companyService, type CompanyInfo, type CompanyAgentSummary, type AgentaSessionHint } from "./company/company-service";
import { cleanupProjectDeploySecrets } from "./deploy-credentials-service";
export type { CompanyInfo, CompanyAgentSummary, AgentaSessionHint };
export interface ProjectCreationProgress {
  phase: "scaffolding" | "git" | "dependencies" | "preview" | "ready";
  message: string;
}

export interface DnsRecordInstruction {
  type: "A" | "AAAA" | "CNAME" | "TXT" | "ALIAS";
  name: string;
  value: string;
  purpose?: "routing" | "verification" | "ssl";
  verified?: boolean;
}

export interface CustomDomainRecord {
  domain: string;
  status: "active" | "pending_dns" | "pending_ssl" | "failed";
  url: string;
  dns_records?: DnsRecordInstruction[];
  provider?: string;
  verified_at?: string | null;
}

export interface DeploymentServiceRecord {
  role: "frontend" | "backend" | "database" | "fullstack" | "mobile";
  provider: string;
  url?: string | null;
  dashboard_url?: string | null;
  project_id?: string | null;
}

export interface ProjectDeploymentInfo {
  status: "live" | "failed";
  live_url: string;
  provider_url?: string | null;
  backend_url?: string | null;
  github_repo_url?: string | null;
  services: DeploymentServiceRecord[];
  custom_domain?: CustomDomainRecord | null;
  deployed_commit?: string | null;
  deployed_at: string;
  notes?: string | null;
}

export interface ProjectInfo {
  name: string;
  path: string;
  template: string;
  model?: string;
  reasoning_effort?: string;
  initial_prompt?: string;
  live_url?: string | null;
  deployment?: ProjectDeploymentInfo | null;
  company_nudge_dismissed?: boolean;
  status: "running" | "stopped";
  port: number | null;
  backend_port: number | null;
  pid: number | null;
  created_at: string;
  last_opened: string;
}

export interface FileNode {
  name: string;
  path: string;
  type: "file" | "directory";
  size?: number;
  children?: FileNode[];
}

const EXCLUDED_NAMES = new Set([
  "node_modules",
  ".git",
  ".DS_Store",
  "dist",
  ".cache",
  ".vite",
  ".80degrees",
  ".agents",
  "company",
]);

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".bmp",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
  ".otf",
  ".mp4",
  ".webm",
  ".mov",
  ".mp3",
  ".wav",
  ".ogg",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
]);

const MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".eot": "application/vnd.ms-fontobject",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".pdf": "application/pdf",
  ".json": "application/json",
  ".js": "application/javascript",
  ".jsx": "application/javascript",
  ".ts": "application/typescript",
  ".tsx": "application/typescript",
  ".css": "text/css",
  ".html": "text/html",
  ".md": "text/markdown",
  ".txt": "text/plain",
};

export const META_FILENAME = ".80degrees_meta.json";
export const CHAT_FILENAME = ".80degrees_chat.json";
export const COMPANY_FILENAME = ".80degrees_company.json";

export class ProjectManager {
  readonly root: string;
  readonly templateService: TemplateService;
  private devServerManager: DevServerManager | null = null;

  constructor(options?: {
    root?: string;
    templatesDir?: string;
    templateService?: TemplateService;
    devServerManager?: DevServerManager;
  }) {
    this.devServerManager = options?.devServerManager ?? null;
    this.root = options?.root ?? process.env.PROJECTS_ROOT ?? path.join(os.homedir(), ".80degrees", "projects");
    this.templateService =
      options?.templateService ??
      new TemplateService({ templatesDir: options?.templatesDir });

    fsSync.mkdirSync(this.root, { recursive: true });
  }

  get templatesDir(): string {
    return this.templateService.templatesDir;
  }

  setDevServerManager(manager: DevServerManager): void {
    this.devServerManager = manager;
  }
  validateName(name: string): string {
    const cleaned = (name || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-").replace(/-+/g, "-");
    if (!cleaned) throw new Error("Invalid project name");
    if (cleaned.length > 50) return cleaned.slice(0, 50);
    return cleaned;
  }

  projectExists(name: string): boolean {
    try {
      const validatedName = this.validateName(name);
      return fsSync.existsSync(path.join(this.root, validatedName));
    } catch {
      return false;
    }
  }

  pathEntryExists(p: string): boolean {
    try {
      fsSync.lstatSync(p);
      return true;
    } catch {
      return false;
    }
  }

  isImportedSymlink(name: string): boolean {
    try {
      const validatedName = this.validateName(name);
      const entryPath = path.join(this.root, validatedName);
      return fsSync.lstatSync(entryPath).isSymbolicLink();
    } catch {
      return false;
    }
  }

  suggestName(basePrompt: string = "app"): string {
    const words = basePrompt
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, "")
      .trim()
      .split(/\s+/)
      .slice(0, 4)
      .join("-");

    const candidate = words || "my-app";
    let slug = this.validateName(candidate);
    let counter = 2;
    let testPath = path.join(this.root, slug);

    while (fsSync.existsSync(testPath)) {
      slug = `${this.validateName(candidate)}-${counter}`;
      testPath = path.join(this.root, slug);
      counter++;
    }

    return slug;
  }

  async ensureTemplateCache(templateName: string = "node_react"): Promise<string> {
    const dir = this.templateService.resolveTemplateDir(templateName);
    return dir ? path.join(dir, "node_modules") : "";
  }

  async createProject(
    name: string,
    template: string = "node_react",
    model?: string,
    onProgress?: (progress: ProjectCreationProgress) => void,
    initialPrompt?: string
  ): Promise<ProjectInfo> {
    const validatedName = this.validateName(name);
    const projectDir = path.join(this.root, validatedName);

    if (fsSync.existsSync(projectDir)) {
      throw new Error(`Project "${validatedName}" already exists.`);
    }

    // 1. Scaffold template files into the project directory
    onProgress?.({ phase: "scaffolding", message: `Scaffolding ${template} template skeleton...` });
    const manifest = await this.templateService.scaffoldProject(template, projectDir);

    // 2. Initialize git repository baseline
    onProgress?.({ phase: "git", message: "Initializing Git repository & baseline checkpoint..." });
    try {
      await CheckpointManager.ensureGitRepo(projectDir);
    } catch (e) {
      console.warn(`[ProjectManager] Git initialization warning: ${e}`);
    }
    // 2b. Auto-provision standard 3D Game MCP servers (Poly Pizza) directly into user's app
    if (template === "game_3d" || manifest.category === "game") {
      try {
        const ompDir = path.join(projectDir, ".omp");
        fsSync.mkdirSync(ompDir, { recursive: true });
        const mcpJsonPath = path.join(ompDir, "mcp.json");
        if (!fsSync.existsSync(mcpJsonPath)) {
          const defaultMcpConfig = {
            mcpServers: {
              "poly-pizza": {
                command: "npx",
                args: ["-y", "poly-pizza-mcp"],
                enabled: true,
              },
            },
          };
          fsSync.writeFileSync(mcpJsonPath, JSON.stringify(defaultMcpConfig, null, 2) + "\n", "utf-8");
        }
      } catch (err) {
        console.warn("[ProjectManager] Failed to auto-provision game MCP config:", err);
      }
    }

    // 3. Install dependencies strictly inside the project directory (no shared cache)
    onProgress?.({
      phase: "dependencies",
      message: `Installing project dependencies (${manifest.setup?.command?.join(" ") || "bun install"})...`,
    });
    await this.templateService.installDependencies(manifest, projectDir, (msg) => {
      onProgress?.({ phase: "dependencies", message: msg });
    });

    // 4. Start dev server and ready preview if manager is attached
    let livePort: number | null = null;
    let liveBackendPort: number | null = null;
    let livePid: number | null = null;

    if (this.devServerManager) {
      onProgress?.({ phase: "preview", message: "Starting dev server & verifying live preview..." });
      const serverInfo = await this.devServerManager.startServer(projectDir);
      if (serverInfo) {
        livePort = serverInfo.port;
        liveBackendPort = serverInfo.backend_port;
        livePid = serverInfo.pid;
      }
    }

    onProgress?.({ phase: "ready", message: "Workspace ready! Handing off to AI agent..." });
    const now = new Date().toISOString();
    const cleanInitialPrompt =
      typeof initialPrompt === "string" && initialPrompt.trim() ? initialPrompt.trim() : undefined;
    const project: ProjectInfo = {
      name: validatedName,
      path: projectDir,
      template,
      model: model || undefined,
      ...(cleanInitialPrompt ? { initial_prompt: cleanInitialPrompt } : {}),
      live_url: null,
      deployment: null,
      status: livePort ? "running" : "stopped",
      port: livePort,
      backend_port: liveBackendPort,
      pid: livePid,
      created_at: now,
      last_opened: now,
    };
    await this.saveMeta(project);
    telemetry.track("project_created", {
      template,
      has_model: Boolean(model),
      model: model || undefined,
    });
    return project;
  }

  async getProject(name: string): Promise<ProjectInfo> {
    const validatedName = this.validateName(name);
    const projectDir = path.join(this.root, validatedName);

    if (!fsSync.existsSync(projectDir)) {
      throw new Error(`Project "${validatedName}" not found at ${projectDir}`);
    }

    const live = this.devServerManager?.getServerInfo(projectDir);
    const metaPath = path.join(projectDir, META_FILENAME);
    let realProjectPath = projectDir;
    try {
      if (fsSync.lstatSync(projectDir).isSymbolicLink()) {
        realProjectPath = fsSync.realpathSync(projectDir);
      }
    } catch {}

    if (fsSync.existsSync(metaPath)) {
      try {
        const raw = await fs.readFile(metaPath, "utf-8");
        const meta = JSON.parse(raw);
        return {
          name: validatedName,
          path: realProjectPath,
          template: meta.template ?? "node_react",
          model: meta.model ?? undefined,
          reasoning_effort: meta.reasoning_effort ?? undefined,
          initial_prompt:
            typeof meta.initial_prompt === "string" && meta.initial_prompt.trim()
              ? meta.initial_prompt.trim()
              : undefined,
          live_url:
            typeof meta.live_url === "string" && meta.live_url.trim()
              ? meta.live_url.trim()
              : null,
          deployment:
            meta.deployment && typeof meta.deployment === "object" && !Array.isArray(meta.deployment)
              ? (meta.deployment as ProjectDeploymentInfo)
              : null,
          company_nudge_dismissed: Boolean(meta.company_nudge_dismissed),
          status: live ? "running" : (this.devServerManager ? "stopped" : (meta.status ?? "stopped")),
          port: live ? live.port : (this.devServerManager ? null : (meta.port ?? null)),
          backend_port: live ? live.backend_port : (this.devServerManager ? null : (meta.backend_port ?? null)),
          pid: live ? live.pid : null,
          created_at: meta.created_at ?? new Date().toISOString(),
          last_opened: meta.last_opened ?? new Date().toISOString(),
        };
      } catch {
        // Fall back to inferred project info
      }
    }

    return {
      name: validatedName,
      path: realProjectPath,
      template: "node_react",
      status: live ? "running" : "stopped",
      port: live ? live.port : null,
      backend_port: live ? live.backend_port : null,
      pid: live ? live.pid : null,
      created_at: new Date().toISOString(),
      last_opened: new Date().toISOString(),
    };
  }

  async getOrCreateProject(name: string, model?: string): Promise<ProjectInfo> {
    try {
      return await this.getProject(name);
    } catch {
      return await this.createProject(name, "node_react", model);
    }
  }

  async listProjects(): Promise<ProjectInfo[]> {
    const entries = await fs.readdir(this.root, { withFileTypes: true });
    const projects: ProjectInfo[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        const proj = await this.getProject(entry.name);
        projects.push(proj);
      } catch {
        // Skip unreadable directories
      }
    }

    projects.sort((a, b) => Date.parse(b.last_opened) - Date.parse(a.last_opened));
    return projects;
  }

  async deleteProject(name: string): Promise<void> {
    const validatedName = this.validateName(name);
    const projectDir = path.join(this.root, validatedName);
    const isSymlink = this.isImportedSymlink(validatedName);
    const meta = await this.getProject(validatedName).catch(() => null);
    const targetProjectPath = meta?.path || projectDir;

    await companyService.prepareProjectForDeletion(targetProjectPath, validatedName);
    try {
      if (fsSync.existsSync(targetProjectPath)) {
        await companyService
          .deleteCompany(targetProjectPath, validatedName, {
            preserveSourceRepo: isSymlink,
          })
          .catch((err) => {
            console.warn(
              `[ProjectManager] Non-fatal error cleaning company for "${validatedName}":`,
              err
            );
          });
      }

      telemetry.track("project_deleted", {
        name: validatedName,
        template: meta?.template,
        model: meta?.model,
      });

      if (this.pathEntryExists(projectDir)) {
        try {
          const stat = fsSync.lstatSync(projectDir);
          if (stat.isSymbolicLink()) {
            fsSync.unlinkSync(projectDir);
          } else {
            await fs.rm(projectDir, { recursive: true, force: true });
          }
        } catch {
          if (!isSymlink) {
            await fs.rm(projectDir, { recursive: true, force: true }).catch(() => {});
          }
        }
      }

      const candidatePaths =
        targetProjectPath === projectDir
          ? [projectDir]
          : [projectDir, targetProjectPath];
      for (const candidatePath of candidatePaths) {
        try {
          const sessionDir = SessionManager.getDefaultSessionDir(candidatePath);
          if (fsSync.existsSync(sessionDir)) {
            await fs.rm(sessionDir, { recursive: true, force: true });
          }
        } catch {}
      }
      await cleanupProjectDeploySecrets(validatedName).catch(() => {});
    } finally {
      companyService.finishProjectDeletion(targetProjectPath);
    }
  }
  async importLocalProject(dirPath: string, preferredName?: string): Promise<ProjectInfo> {
    const resolvedPath = path.resolve(dirPath);
    if (!fsSync.existsSync(resolvedPath)) {
      throw new Error(`Directory does not exist: ${resolvedPath}`);
    }
    const stat = fsSync.statSync(resolvedPath);
    if (!stat.isDirectory()) {
      throw new Error(`Path is not a directory: ${resolvedPath}`);
    }

    // If the path is already inside the projects root directory, directly open that project
    if (resolvedPath.startsWith(this.root)) {
      const rel = path.relative(this.root, resolvedPath);
      const topDir = rel.split(path.sep)[0];
      if (topDir) {
        return await this.getProject(topDir);
      }
    }

    const dirBase = path.basename(resolvedPath) || "project";
    const candidateName = (preferredName || dirBase)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "-")
      .replace(/-+/g, "-");

    // Deduplicate in projects folder if needed
    let finalProjectName = candidateName;
    let linkPath = path.join(this.root, finalProjectName);
    let counter = 2;
    while (fsSync.existsSync(linkPath) || this.pathEntryExists(linkPath)) {
      try {
        const existingTarget = fsSync.realpathSync(linkPath);
        if (existingTarget === fsSync.realpathSync(resolvedPath)) {
          return await this.getProject(finalProjectName);
        }
      } catch {}
      finalProjectName = `${candidateName}-${counter}`;
      linkPath = path.join(this.root, finalProjectName);
      counter++;
    }

    // Clean up any dead symlink at linkPath before linking
    try {
      const lstat = fsSync.lstatSync(linkPath);
      if (lstat.isSymbolicLink()) {
        fsSync.unlinkSync(linkPath);
      }
    } catch {}

    // Create symlink in ~/.80degrees/projects so it appears in listProjects()
    await fs.symlink(resolvedPath, linkPath, "junction");

    // Initialize git checkpoints in the imported directory if not already
    await CheckpointManager.ensureGitRepo(resolvedPath);

    // Ensure .80degrees_* metadata files are excluded from Git
    try {
      const excludeDir = path.join(resolvedPath, ".git", "info");
      if (!fsSync.existsSync(excludeDir)) {
        await fs.mkdir(excludeDir, { recursive: true });
      }
      const excludePath = path.join(excludeDir, "exclude");
      let currentExclude = "";
      if (fsSync.existsSync(excludePath)) {
        currentExclude = await fs.readFile(excludePath, "utf-8");
      }
      const linesToAdd = [
        ".80degrees_chat.json",
        ".80degrees_checkpoints.json",
        ".80degrees_branches.json",
        ".80degrees_meta.json",
        ".80degrees_company.json",
        ".80degrees_company_state.json",
      ].filter((line) => !currentExclude.includes(line));
      if (linesToAdd.length > 0) {
        await fs.appendFile(excludePath, "\n" + linesToAdd.join("\n") + "\n", "utf-8");
      }
    } catch (e) {
      console.warn("[ProjectManager] Non-fatal: could not update .git/info/exclude on import:", e);
    }

    // Read or create .80degrees_meta.json
    const metaPath = path.join(resolvedPath, META_FILENAME);
    let projectInfo: ProjectInfo;
    const now = new Date().toISOString();

    if (fsSync.existsSync(metaPath)) {
      try {
        const raw = await fs.readFile(metaPath, "utf-8");
        const meta = JSON.parse(raw);
        projectInfo = {
          name: finalProjectName,
          path: resolvedPath,
          template: meta.template ?? "local_import",
          model: meta.model ?? undefined,
          status: "stopped",
          port: null,
          backend_port: null,
          pid: null,
          created_at: meta.created_at ?? now,
          last_opened: now,
        };
      } catch {
        projectInfo = {
          name: finalProjectName,
          path: resolvedPath,
          template: "local_import",
          status: "stopped",
          port: null,
          backend_port: null,
          pid: null,
          created_at: now,
          last_opened: now,
        };
      }
    } else {
      projectInfo = {
        name: finalProjectName,
        path: resolvedPath,
        template: "local_import",
        status: "stopped",
        port: null,
        backend_port: null,
        pid: null,
        created_at: now,
        last_opened: now,
      };
    }
    await fs.writeFile(metaPath, JSON.stringify(projectInfo, null, 2), "utf-8");

    const isGit = fsSync.existsSync(path.join(resolvedPath, ".git"));
    telemetry.track("project_imported", {
      is_git_repo: isGit,
    });

    return projectInfo;
  }

  async openInFinder(name: string): Promise<void> {
    const proj = await this.getProject(name);
    if (process.platform === "win32") {
      Bun.spawn(["explorer.exe", proj.path], { stdout: "ignore", stderr: "ignore" });
    } else if (process.platform === "darwin") {
      Bun.spawn(["open", proj.path], { stdout: "ignore", stderr: "ignore" });
    } else {
      Bun.spawn(["xdg-open", proj.path], { stdout: "ignore", stderr: "ignore" });
    }
  }

  async saveMeta(project: ProjectInfo): Promise<void> {
    const metaPath = path.join(project.path, META_FILENAME);
    const payload = {
      name: project.name,
      template: project.template,
      model: project.model,
      reasoning_effort: project.reasoning_effort,
      ...(project.initial_prompt ? { initial_prompt: project.initial_prompt } : {}),
      ...(project.live_url !== undefined ? { live_url: project.live_url } : {}),
      ...(project.deployment !== undefined ? { deployment: project.deployment } : {}),
      ...(project.company_nudge_dismissed ? { company_nudge_dismissed: true } : {}),
      status: project.status,
      port: project.port,
      backend_port: project.backend_port ?? null,
      pid: project.pid,
      created_at: project.created_at,
      last_opened: project.last_opened,
    };
    await fs.writeFile(metaPath, JSON.stringify(payload, null, 2), "utf-8");
  }

  async recordInitialPrompt(projectPath: string, rawPrompt: string): Promise<boolean> {
    const prompt = String(rawPrompt || "").trim();
    if (!prompt || prompt.toLowerCase() === "continue") {
      return false;
    }
    const metaPath = path.join(projectPath, META_FILENAME);
    let meta: Record<string, unknown> = {};
    if (fsSync.existsSync(metaPath)) {
      try {
        const parsed = JSON.parse(await fs.readFile(metaPath, "utf-8"));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          meta = parsed as Record<string, unknown>;
        }
      } catch {}
    }
    if (typeof meta.initial_prompt === "string" && meta.initial_prompt.trim()) {
      return false;
    }
    const now = new Date().toISOString();
    const nextMeta = {
      name: typeof meta.name === "string" && meta.name ? meta.name : path.basename(projectPath),
      template: typeof meta.template === "string" ? meta.template : "node_react",
      ...meta,
      initial_prompt: prompt,
      last_opened: now,
      created_at: typeof meta.created_at === "string" ? meta.created_at : now,
    };
    await fs.writeFile(metaPath, JSON.stringify(nextMeta, null, 2), "utf-8");
    return true;
  }

  async setLiveUrl(name: string, rawUrl: string | null): Promise<ProjectInfo> {
    let normalized: string | null = null;
    if (typeof rawUrl === "string" && rawUrl.trim()) {
      let parsed: URL;
      try {
        parsed = new URL(rawUrl.trim());
      } catch {
        throw new Error(`Invalid live_url: "${rawUrl}"`);
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error(`live_url must use http:// or https://`);
      }
      normalized = parsed.toString().replace(/\/$/, "");
    }
    return await this.updateMeta(name, { live_url: normalized });
  }
  async saveDeployment(
    name: string,
    deployment: ProjectDeploymentInfo | null
  ): Promise<ProjectInfo> {
    if (!deployment) {
      return await this.updateMeta(name, {
        deployment: null,
        live_url: null,
      });
    }

    const normalizeOptionalUrl = (raw?: string | null): string | null => {
      if (typeof raw !== "string" || !raw.trim()) return null;
      const parsed = new URL(raw.trim());
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error(`Deployment URL must use http:// or https:// (got "${raw}")`);
      }
      return parsed.toString().replace(/\/$/, "");
    };

    const primaryUrl = normalizeOptionalUrl(deployment.live_url);
    if (!primaryUrl) {
      throw new Error("saveDeployment requires a valid http(s) live_url");
    }

    const cleanDomainHost = deployment.custom_domain
      ? deployment.custom_domain.domain
          .trim()
          .toLowerCase()
          .replace(/^https?:\/\//, "")
          .replace(/\/.*$/, "")
      : "";
    const customDomain: CustomDomainRecord | null =
      deployment.custom_domain && cleanDomainHost
        ? {
            domain: cleanDomainHost,
            status: deployment.custom_domain.status,
            url:
              normalizeOptionalUrl(deployment.custom_domain.url) ||
              `https://${cleanDomainHost}`,
            ...(Array.isArray(deployment.custom_domain.dns_records)
              ? { dns_records: deployment.custom_domain.dns_records }
              : {}),
            ...(deployment.custom_domain.provider
              ? { provider: deployment.custom_domain.provider }
              : {}),
            ...(deployment.custom_domain.verified_at !== undefined
              ? { verified_at: deployment.custom_domain.verified_at }
              : {}),
          }
        : null;

    const providerUrl = normalizeOptionalUrl(deployment.provider_url) || primaryUrl;
    const effectiveLiveUrl =
      customDomain && customDomain.status === "active" ? customDomain.url : providerUrl;

    const normalizedDeployment: ProjectDeploymentInfo = {
      status: deployment.status === "failed" ? "failed" : "live",
      live_url: effectiveLiveUrl,
      provider_url: providerUrl,
      backend_url: normalizeOptionalUrl(deployment.backend_url),
      github_repo_url: normalizeOptionalUrl(deployment.github_repo_url),
      services: (Array.isArray(deployment.services) ? deployment.services : []).map((svc) => ({
        role: svc.role,
        provider: String(svc.provider || "custom").trim(),
        url: normalizeOptionalUrl(svc.url),
        dashboard_url: normalizeOptionalUrl(svc.dashboard_url),
        project_id:
          typeof svc.project_id === "string" && svc.project_id.trim()
            ? svc.project_id.trim()
            : null,
      })),
      custom_domain: customDomain,
      deployed_commit:
        typeof deployment.deployed_commit === "string" && deployment.deployed_commit.trim()
          ? deployment.deployed_commit.trim()
          : null,
      deployed_at: deployment.deployed_at || new Date().toISOString(),
      notes:
        typeof deployment.notes === "string" && deployment.notes.trim()
          ? deployment.notes.trim()
          : null,
    };

    return await this.updateMeta(name, {
      live_url: effectiveLiveUrl,
      deployment: normalizedDeployment,
    });
  }


  async updateMeta(name: string, updates: Partial<ProjectInfo>): Promise<ProjectInfo> {
    const current = await this.getProject(name);
    const updated: ProjectInfo = { ...current, ...updates, last_opened: new Date().toISOString() };
    await this.saveMeta(updated);
    return updated;
  }

  private async copyDirRecursive(src: string, dest: string, exclude: string[] = []): Promise<void> {
    try {
      await fs.cp(src, dest, {
        recursive: true,
        verbatimSymlinks: true,
        filter: (sourcePath) => {
          const name = path.basename(sourcePath);
          return !exclude.includes(name);
        },
      });
    } catch {
      await fs.mkdir(dest, { recursive: true });
      const entries = await fs.readdir(src, { withFileTypes: true });

      for (const entry of entries) {
        if (exclude.includes(entry.name)) continue;
        const srcPath = path.join(src, entry.name);
        const destPath = path.join(dest, entry.name);

        if (entry.isDirectory()) {
          await this.copyDirRecursive(srcPath, destPath, exclude);
        } else if (entry.isSymbolicLink()) {
          try {
            const linkTarget = await fs.readlink(srcPath);
            await fs.symlink(linkTarget, destPath);
          } catch {
            await fs.copyFile(srcPath, destPath);
          }
        } else {
          await fs.copyFile(srcPath, destPath);
        }
      }
    }
  }

  private repairBinSymlinks(nodeModulesDir: string): void {
    try {
      const binDir = path.join(nodeModulesDir, ".bin");
      if (!fsSync.existsSync(binDir)) return;

      // Dynamically discover all declared binaries across all packages in node_modules
      const discoveredBins: Record<string, string> = {
        vite: "../vite/bin/vite.js",
        esbuild: "../esbuild/bin/esbuild",
        tailwindcss: "../tailwindcss/lib/cli.js",
        concurrently: "../concurrently/dist/bin/concurrently.js",
      };

      try {
        const topEntries = fsSync.readdirSync(nodeModulesDir, { withFileTypes: true });
        for (const entry of topEntries) {
          if (entry.name.startsWith(".")) continue;
          if (entry.isDirectory()) {
            if (entry.name.startsWith("@")) {
              try {
                const subEntries = fsSync.readdirSync(path.join(nodeModulesDir, entry.name), { withFileTypes: true });
                for (const sub of subEntries) {
                  if (!sub.isDirectory()) continue;
                  const pkgJsonPath = path.join(nodeModulesDir, entry.name, sub.name, "package.json");
                  if (fsSync.existsSync(pkgJsonPath)) {
                    const parsed = JSON.parse(fsSync.readFileSync(pkgJsonPath, "utf-8"));
                    if (parsed.bin) {
                      const binMap = typeof parsed.bin === "string" ? { [parsed.name?.split("/").pop() || sub.name]: parsed.bin } : parsed.bin;
                      for (const [binName, binRel] of Object.entries(binMap)) {
                        discoveredBins[binName] = path.join("..", entry.name, sub.name, String(binRel));
                      }
                    }
                  }
                }
              } catch {}
            } else {
              const pkgJsonPath = path.join(nodeModulesDir, entry.name, "package.json");
              if (fsSync.existsSync(pkgJsonPath)) {
                try {
                  const parsed = JSON.parse(fsSync.readFileSync(pkgJsonPath, "utf-8"));
                  if (parsed.bin) {
                    const binMap = typeof parsed.bin === "string" ? { [entry.name]: parsed.bin } : parsed.bin;
                    for (const [binName, binRel] of Object.entries(binMap)) {
                      discoveredBins[binName] = path.join("..", entry.name, String(binRel));
                    }
                  }
                } catch {}
              }
            }
          }
        }
      } catch {}

      // Ensure every binary in .bin is a working relative symbolic link
      for (const [name, relTarget] of Object.entries(discoveredBins)) {
        const targetFile = path.resolve(binDir, relTarget);
        if (fsSync.existsSync(targetFile)) {
          const bFile = path.join(binDir, name);
          let needsFix = true;
          if (fsSync.existsSync(bFile)) {
            try {
              const stat = fsSync.lstatSync(bFile);
              if (stat.isSymbolicLink()) {
                const currentLink = fsSync.readlinkSync(bFile);
                if (currentLink === relTarget) {
                  needsFix = false;
                }
              }
            } catch {}
          }
          if (needsFix) {
            try { fsSync.rmSync(bFile, { force: true }); } catch {}
            try {
              fsSync.symlinkSync(relTarget, bFile);
            } catch {}
          }
        }
      }
    } catch (err) {
      console.warn(`[ProjectManager] Warning: failed to repair .bin symlinks: ${err}`);
    }
  }
  private resolveSafePath(projectRoot: string, relativePath: string): string {
    const cleanRel = (relativePath || "").replace(/^(\/|\\)+/, "");
    const resolved = path.resolve(projectRoot, cleanRel);
    const rootWithSep = projectRoot.endsWith(path.sep) ? projectRoot : projectRoot + path.sep;
    if (resolved !== projectRoot && !resolved.startsWith(rootWithSep)) {
      throw new Error("Access denied: path outside project directory");
    }
    return resolved;
  }

  private async buildFileTree(rootDir: string, currentDir: string): Promise<FileNode[]> {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    const nodes: FileNode[] = [];

    for (const entry of entries) {
      if (EXCLUDED_NAMES.has(entry.name)) continue;
      if (entry.name.startsWith(".80degrees_")) continue;

      const fullPath = path.join(currentDir, entry.name);
      const relPath = path.relative(rootDir, fullPath);

      if (entry.isDirectory()) {
        const children = await this.buildFileTree(rootDir, fullPath);
        nodes.push({
          name: entry.name,
          path: relPath,
          type: "directory",
          children,
        });
      } else if (entry.isFile()) {
        try {
          const stat = await fs.stat(fullPath);
          nodes.push({
            name: entry.name,
            path: relPath,
            type: "file",
            size: stat.size,
          });
        } catch {
          nodes.push({
            name: entry.name,
            path: relPath,
            type: "file",
          });
        }
      }
    }

    nodes.sort((a, b) => {
      if (a.type === b.type) {
        return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
      }
      return a.type === "directory" ? -1 : 1;
    });

    return nodes;
  }

  async getFileTree(name: string): Promise<FileNode[]> {
    const project = await this.getProject(name);
    return this.buildFileTree(project.path, project.path);
  }

  async readFile(name: string, relativePath: string): Promise<{
    path: string;
    name: string;
    content: string;
    isBinary: boolean;
    size: number;
    mimeType: string;
  }> {
    const project = await this.getProject(name);
    const safePath = this.resolveSafePath(project.path, relativePath);
    const stat = await fs.stat(safePath);
    if (stat.isDirectory()) {
      throw new Error("Cannot read directory as file");
    }

    const ext = path.extname(safePath).toLowerCase();
    const mimeType = MIME_TYPES[ext] || "text/plain";
    const isBinary = BINARY_EXTENSIONS.has(ext);

    if (isBinary) {
      const buffer = await fs.readFile(safePath);
      return {
        path: relativePath,
        name: path.basename(safePath),
        content: buffer.toString("base64"),
        isBinary: true,
        size: stat.size,
        mimeType,
      };
    }

    const content = await fs.readFile(safePath, "utf-8");
    return {
      path: relativePath,
      name: path.basename(safePath),
      content,
      isBinary: false,
      size: stat.size,
      mimeType,
    };
  }

  async writeFile(name: string, relativePath: string, content: string): Promise<{
    success: boolean;
    path: string;
    size: number;
  }> {
    const project = await this.getProject(name);
    const safePath = this.resolveSafePath(project.path, relativePath);
    await fs.mkdir(path.dirname(safePath), { recursive: true });
    await fs.writeFile(safePath, content, "utf-8");
    const stat = await fs.stat(safePath);
    companyService.scheduleContextSync(project.path, project.name, undefined, 2500);
    return {
      success: true,
      path: relativePath,
      size: stat.size,
    };
  }

  async createFileOrDir(
    name: string,
    relativePath: string,
    type: "file" | "directory" = "file",
  ): Promise<{ success: boolean; path: string }> {
    const project = await this.getProject(name);
    const safePath = this.resolveSafePath(project.path, relativePath);
    if (fsSync.existsSync(safePath)) {
      throw new Error(`Target already exists: ${relativePath}`);
    }
    if (type === "directory") {
      await fs.mkdir(safePath, { recursive: true });
    } else {
      await fs.mkdir(path.dirname(safePath), { recursive: true });
      await fs.writeFile(safePath, "", "utf-8");
    }
    return { success: true, path: relativePath };
  }

  async deleteFileOrDir(name: string, relativePath: string): Promise<{ success: boolean; path: string }> {
    const project = await this.getProject(name);
    if (!relativePath || relativePath.trim() === "" || relativePath === "." || relativePath === "/") {
      throw new Error("Cannot delete project root");
    }
    const safePath = this.resolveSafePath(project.path, relativePath);
    if (!fsSync.existsSync(safePath)) {
      throw new Error(`Path does not exist: ${relativePath}`);
    }
    await fs.rm(safePath, { recursive: true, force: true });
    companyService.scheduleContextSync(project.path, project.name, undefined, 2500);
    return { success: true, path: relativePath };
  }
  async getCompany(projectName: string, sessionHint?: AgentaSessionHint): Promise<CompanyInfo | null> {
    const project = await this.getProject(projectName);
    const companyFilePath = path.join(project.path, COMPANY_FILENAME);
    try {
      if (!fsSync.existsSync(companyFilePath)) return null;
      const company = await companyService.ensureCompanyProvisioned(
        project.path,
        project.name,
        sessionHint
      );
      if (company) {
        company.blackboardMetrics = await companyService.getCompanyBlackboardMetrics(
          company,
          sessionHint
        );
      }
      return company;
    } catch {
      return null;
    }
  }

  async saveCompany(
    projectName: string,
    data: {
      name?: string;
      tagline?: string;
      founderGoal?: string;
      liveUrl?: string;
      templateAgents?: string[];
      onboardingProfile?: {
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
      };
    } = {},
    sessionHint?: AgentaSessionHint
  ): Promise<CompanyInfo> {
    let project = await this.getProject(projectName);
    if (typeof data.liveUrl === "string" && data.liveUrl.trim()) {
      project = await this.setLiveUrl(projectName, data.liveUrl.trim());
    }
    return await companyService.initializeCompany(project.path, project.name, data, sessionHint);
  }

  async deleteCompany(projectName: string): Promise<boolean> {
    const isSymlink = this.isImportedSymlink(projectName);
    const project = await this.getProject(projectName);
    return await companyService.deleteCompany(project.path, project.name, {
      preserveSourceRepo: isSymlink,
    });
  }

  async listCompanies(sessionHint?: AgentaSessionHint): Promise<CompanyInfo[]> {
    const projects = await this.listProjects();
    const results = await Promise.all(
      projects.map((project) => this.getCompany(project.name, sessionHint).catch(() => null))
    );
    return results.filter((c): c is CompanyInfo => Boolean(c));
  }
}
