import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  readMCPConfigFile,
  removeMCPServer,
  setServerDisabled,
  updateMCPServer,
  validateServerName,
} from "../../../pi-harness/packages/coding-agent/src/mcp/config-writer";
import type { MCPServerConfig } from "../../../pi-harness/packages/coding-agent/src/mcp/types";
import { ChatHistoryManager } from "../chat-history";
import { CheckpointManager } from "../checkpoint-manager";
import { companyService } from "../company/company-service";
import {
  autocompleteEngineeringAtToken,
  listEngineeringSlashCommands,
} from "../engineering-commands";
import type { PluginScope, PluginSourceType } from "../plugins-types";
import type { BackendRouteContext } from "./types";

export async function handleGithubAndProjectsRoutes(params: {
  req: Request;
  url: URL;
  ctx: BackendRouteContext;
}): Promise<Response | null> {
  const { req, url, ctx } = params;
  const {
    corsHeaders: CORS_HEADERS,
    devServerManager,
    projectManager,
    githubService,
    pluginsService,
    activeSockets,
    activeBridges,
    projectCleanupTimers,
  } = ctx;

  if (url.pathname === "/api/github/status" && req.method === "GET") {
    try {
      const status = await githubService.getAuthStatus();
      return Response.json(status, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/github/connect" && req.method === "POST") {
    try {
      const body = (await req.json()) as { mode?: "cli" | "token"; token?: string };
      let user;
      if (body.mode === "cli") {
        user = await githubService.connectWithCli();
      } else if (body.token) {
        user = await githubService.connectWithToken(body.token);
      } else {
        return Response.json(
          { detail: "Either token or mode: 'cli' is required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      return Response.json({ status: "ok", user }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (
    (url.pathname === "/api/github/disconnect" && req.method === "POST") ||
    (url.pathname === "/api/github/connect" && req.method === "DELETE")
  ) {
    try {
      await githubService.disconnect();
      return Response.json({ status: "disconnected" }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/github/repos" && req.method === "GET") {
    try {
      const search = url.searchParams.get("search") || undefined;
      const page = parseInt(url.searchParams.get("page") || "1", 10);
      const perPage = parseInt(url.searchParams.get("per_page") || "100", 10);
      const sort = url.searchParams.get("sort") || "updated";
      const result = await githubService.listUserRepos({ search, page, perPage, sort });
      return Response.json(result, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/github/clone" && req.method === "POST") {
    try {
      const body = (await req.json()) as {
        full_name?: string;
        project_name?: string;
        branch?: string;
        model?: string;
        fork?: boolean;
      };
      if (!body.full_name) {
        return Response.json(
          { detail: "full_name (e.g. owner/repo) is required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const project = await githubService.cloneOrOpenRepo({
        full_name: body.full_name,
        project_name: body.project_name,
        branch: body.branch,
        model: body.model,
        fork: body.fork,
      });
      return Response.json(project, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/github/repo-branches" && req.method === "GET") {
    const repo = url.searchParams.get("repo");
    if (!repo) {
      return Response.json(
        { detail: "repo query parameter is required" },
        { status: 400, headers: CORS_HEADERS }
      );
    }
    try {
      const branches = await githubService.listRepoBranches(repo);
      return Response.json({ branches }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/github/repo-info" && req.method === "GET") {
    const repo = url.searchParams.get("repo");
    if (!repo) {
      return Response.json(
        { detail: "repo query parameter is required" },
        { status: 400, headers: CORS_HEADERS }
      );
    }
    try {
      const info = await githubService.getRepoDetails(repo);
      return Response.json(info, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/github/fork" && req.method === "POST") {
    try {
      const body = (await req.json()) as { full_name?: string };
      if (!body.full_name) {
        return Response.json(
          { detail: "full_name is required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const forked = await githubService.forkRepo(body.full_name);
      return Response.json(forked, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/github/create-repo" && req.method === "POST") {
    try {
      const body = (await req.json()) as {
        name?: string;
        description?: string;
        is_private?: boolean;
      };
      if (!body.name) {
        return Response.json(
          { detail: "name is required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const repo = await githubService.createGitHubRepo({
        name: body.name,
        description: body.description,
        is_private: body.is_private,
      });
      return Response.json(repo, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/projects" && req.method === "GET") {
    const projects = await projectManager.listProjects();
    return Response.json(projects, { headers: CORS_HEADERS });
  }

  if (url.pathname === "/api/projects/suggest-name" && req.method === "GET") {
    const base = url.searchParams.get("base") || "app";
    return Response.json(
      { suggested_name: projectManager.suggestName(base) },
      { headers: CORS_HEADERS }
    );
  }

  if (url.pathname === "/api/projects/check-name" && req.method === "GET") {
    const rawName = url.searchParams.get("name") || "";
    try {
      const sanitized = projectManager.validateName(rawName);
      const exists = projectManager.projectExists(sanitized);
      return Response.json({ exists, name: rawName, sanitized }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        {
          exists: false,
          name: rawName,
          sanitized: "",
          error: err instanceof Error ? err.message : String(err),
        },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/dev-server/status" && req.method === "GET") {
    const projectName = url.searchParams.get("project") || url.searchParams.get("name");
    if (!projectName) {
      return Response.json(
        { error: "project parameter is required" },
        { status: 400, headers: CORS_HEADERS }
      );
    }
    try {
      const project = await projectManager.getProject(projectName);
      const status = await devServerManager.getServerStatus(project.path);
      return Response.json(
        status || {
          frontend: { running: false, port: 0, url: "" },
          backend: { running: false, port: null, url: null },
        },
        { headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 404, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/templates" && req.method === "GET") {
    try {
      const templates = await projectManager.templateService.listTemplates();
      return Response.json({ templates }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/projects" && req.method === "POST") {
    const isStream = url.searchParams.get("stream") === "true";
    try {
      const body = (await req.json()) as {
        name?: string;
        template?: string;
        model?: string;
        initial_prompt?: string;
      };
      if (!body.name || !body.name.trim()) {
        return Response.json(
          { detail: "Project name is required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      let validatedName: string;
      try {
        validatedName = projectManager.validateName(body.name);
      } catch (e) {
        return Response.json(
          { detail: e instanceof Error ? e.message : "Invalid project name" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      if (projectManager.projectExists(validatedName)) {
        return Response.json(
          {
            detail: `A project named "${validatedName}" already exists. Duplicate project names are not allowed.`,
          },
          { status: 409, headers: CORS_HEADERS }
        );
      }

      if (!isStream) {
        const project = await projectManager.createProject(
          validatedName,
          body.template || "node_react",
          body.model,
          undefined,
          body.initial_prompt
        );
        return Response.json(project, { headers: CORS_HEADERS });
      }

      const stream = new ReadableStream({
        async start(controller) {
          const encoder = new TextEncoder();
          const emit = (data: Record<string, unknown>) => {
            try {
              controller.enqueue(encoder.encode(`${JSON.stringify(data)}\n`));
            } catch {}
          };

          const pingTimer = setInterval(() => {
            emit({ type: "ping" });
          }, 3000);

          try {
            const project = await projectManager.createProject(
              body.name!,
              body.template || "node_react",
              body.model,
              (progress) => {
                emit({ type: "progress", ...progress });
              },
              body.initial_prompt
            );
            emit({ type: "complete", project });
          } catch (err) {
            emit({ type: "error", detail: err instanceof Error ? err.message : String(err) });
          } finally {
            clearInterval(pingTimer);
            controller.close();
          }
        },
      });

      return new Response(stream, {
        headers: {
          ...CORS_HEADERS,
          "Content-Type": "application/x-ndjson",
          "Cache-Control": "no-cache",
        },
      });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/projects/import-local" && req.method === "POST") {
    try {
      const body = (await req.json()) as { path?: string; name?: string };
      if (!body.path) {
        return Response.json(
          { detail: "Directory path is required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const project = await projectManager.importLocalProject(body.path, body.name);
      return Response.json(project, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+$/) && req.method === "DELETE") {
    const projectName = decodeURIComponent(url.pathname.split("/")[3]);
    try {
      const pendingCleanup = projectCleanupTimers.get(projectName);
      if (pendingCleanup) {
        clearTimeout(pendingCleanup);
        projectCleanupTimers.delete(projectName);
      }
      const project = await projectManager.getProject(projectName).catch(() => null);
      if (project) {
        await companyService.prepareProjectForDeletion(project.path, project.name);
      }
      try {
        if (project) {
          await devServerManager.stopDevServer(project.path);
        }
        const existingBridge = activeBridges.get(projectName);
        if (existingBridge) {
          activeBridges.delete(projectName);
          existingBridge.dispose().catch(() => {});
        }
        await projectManager.deleteProject(projectName);
      } finally {
        if (project) {
          companyService.finishProjectDeletion(project.path);
        }
      }
      return Response.json({ status: "deleted" }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 404, headers: CORS_HEADERS }
      );
    }
  }

  if (
    (url.pathname.match(/^\/api\/projects\/[^/]+\/attachments\/upload$/) ||
      url.pathname === "/api/attachments/upload") &&
    req.method === "POST"
  ) {
    try {
      const formData = await req.formData();
      const file = formData.get("file");
      if (!file || !(file instanceof Blob)) {
        return Response.json(
          { detail: "File is required in form-data ('file')" },
          { status: 400, headers: CORS_HEADERS }
        );
      }

      const fileName = (file as File).name || `upload_${Date.now()}`;
      const cleanName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
      const safeName = `${Date.now()}_${cleanName}`;

      let targetDir: string;
      let projectPath: string | null = null;
      let isRelative = false;

      const urlParts = url.pathname.split("/");
      const routeProjectName = url.pathname.startsWith("/api/projects/")
        ? decodeURIComponent(urlParts[3])
        : null;
      const targetProjectName =
        routeProjectName ||
        url.searchParams.get("project") ||
        (formData.get("project") as string) ||
        null;

      if (targetProjectName) {
        const project = await projectManager.getProject(targetProjectName).catch(() => null);
        if (project) {
          projectPath = project.path;
          targetDir = path.join(project.path, ".crbn", "attachments");
          isRelative = true;
        } else {
          targetDir = path.join(os.tmpdir(), "crbn-attachments");
        }
      } else {
        targetDir = path.join(os.tmpdir(), "crbn-attachments");
      }

      fs.mkdirSync(targetDir, { recursive: true });
      const destPath = path.join(targetDir, safeName);
      await Bun.write(destPath, file);

      const relPath =
        isRelative && projectPath ? path.relative(projectPath, destPath) : destPath;
      return Response.json(
        {
          success: true,
          name: fileName,
          path: relPath,
          absolutePath: destPath,
          size: file.size,
          mimeType: file.type || "application/octet-stream",
        },
        { headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/open-in-finder$/) && req.method === "POST") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      await projectManager.openInFinder(projectName);
      return Response.json({ status: "opened" }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 404, headers: CORS_HEADERS }
      );
    }
  }
  if (url.pathname.match(/^\/api\/projects\/[^/]+\/deployment$/) && req.method === "GET") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      return Response.json(
        {
          project: project.name,
          live_url: project.live_url ?? null,
          deployment: project.deployment ?? null,
        },
        { headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 404, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/deployment$/) && req.method === "DELETE") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const updated = await projectManager.saveDeployment(projectName, null);
      const payload = {
        type: "deployment_updated",
        project: updated.name,
        deployment: null,
        live_url: null,
        timestamp: new Date().toISOString(),
      };
      for (const send of activeSockets) {
        send(payload);
      }
      return Response.json({ status: "cleared", deployment: null }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 404, headers: CORS_HEADERS }
      );
    }
  }


  if (url.pathname.match(/^\/api\/projects\/[^/]+\/chat$/) && req.method === "GET") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const history = await ChatHistoryManager.loadHistory(project.path);
      return Response.json({ history, ui_events: history.ui_events }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 404, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/engineering-commands$/) &&
    req.method === "GET"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const bridge = activeBridges.get(projectName);
      const commands = await listEngineeringSlashCommands({
        session: bridge?.getAgentSession() ?? null,
        projectPath: project.path,
      });
      return Response.json({ commands }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err), commands: [] },
        { status: 404, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/engineering-autocomplete$/) &&
    req.method === "GET"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    const query = url.searchParams.get("q") || "";
    const limit = Math.min(80, Math.max(5, Number(url.searchParams.get("limit") || 40)));
    try {
      const project = await projectManager.getProject(projectName);
      const bridge = activeBridges.get(projectName);
      const items = await autocompleteEngineeringAtToken({
        projectPath: project.path,
        query,
        session: bridge?.getAgentSession() ?? null,
        limit,
      });
      return Response.json({ items }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err), items: [] },
        { status: 404, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/checkpoints$/) && req.method === "GET") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const steps = await CheckpointManager.getCheckpoints(project.path);
      return Response.json({ steps }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 404, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/mcp$/) && req.method === "GET") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const isGlobal = !projectName || projectName === "_global" || projectName === "global";
      const mcpConfigPath = isGlobal
        ? path.join(os.homedir(), ".omp", "agent", "mcp.json")
        : path.join((await projectManager.getProject(projectName)).path, ".omp", "mcp.json");

      const config = await readMCPConfigFile(mcpConfigPath);
      const activeBridge = isGlobal ? undefined : activeBridges.get(projectName);
      const runtimeStatus = activeBridge ? activeBridge.getMcpStatus() : { servers: [] };

      const configuredServers = config.mcpServers || {};
      const disabledSet = new Set(config.disabledServers || []);
      const runtimeMap = new Map(runtimeStatus.servers.map((s) => [s.name, s]));

      const servers = Object.entries(configuredServers).map(([name, srvConfig]) => {
        const rt = runtimeMap.get(name);
        const isDisabled =
          disabledSet.has(name) || (srvConfig as MCPServerConfig).enabled === false;
        return {
          name,
          config: srvConfig,
          disabled: isDisabled,
          status: isDisabled
            ? "disabled"
            : rt?.status || (isGlobal ? "configured" : "disconnected"),
          tools: rt?.tools || [],
          source: isGlobal ? "global" : "project",
        };
      });

      if (!isGlobal) {
        for (const rt of runtimeStatus.servers) {
          if (!configuredServers[rt.name]) {
            servers.push({
              name: rt.name,
              config: (rt.config as MCPServerConfig) || undefined,
              disabled: false,
              status: rt.status,
              tools: rt.tools,
              source: "global",
            });
          }
        }
      }

      return Response.json(
        {
          project: projectName,
          config,
          servers,
          runtime_active: Boolean(activeBridge),
        },
        { headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 404, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/mcp\/servers$/) && req.method === "POST") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const body = (await req.json()) as { name?: string; config?: MCPServerConfig };
      if (!body.name || !body.config) {
        return Response.json(
          { detail: "Server 'name' and 'config' are required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const nameErr = validateServerName(body.name);
      if (nameErr) {
        return Response.json({ detail: nameErr }, { status: 400, headers: CORS_HEADERS });
      }
      const isGlobal = !projectName || projectName === "_global" || projectName === "global";
      const mcpConfigPath = isGlobal
        ? path.join(os.homedir(), ".omp", "agent", "mcp.json")
        : path.join((await projectManager.getProject(projectName)).path, ".omp", "mcp.json");
      await updateMCPServer(mcpConfigPath, body.name, body.config);

      const activeBridge = activeBridges.get(projectName);
      if (activeBridge) {
        await activeBridge.reloadMcp().catch(() => {});
      }

      return Response.json({ success: true, name: body.name }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/mcp\/servers\/[^/]+$/) &&
    req.method === "DELETE"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    const serverName = decodeURIComponent(parts[5]);
    try {
      const isGlobal = !projectName || projectName === "_global" || projectName === "global";
      const mcpConfigPath = isGlobal
        ? path.join(os.homedir(), ".omp", "agent", "mcp.json")
        : path.join((await projectManager.getProject(projectName)).path, ".omp", "mcp.json");
      await removeMCPServer(mcpConfigPath, serverName);

      const activeBridge = activeBridges.get(projectName);
      if (activeBridge) {
        await activeBridge.reloadMcp().catch(() => {});
      }

      return Response.json({ success: true, removed: serverName }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/mcp\/servers\/[^/]+\/toggle$/) &&
    req.method === "POST"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    const serverName = decodeURIComponent(parts[5]);
    try {
      const body = (await req.json()) as { disabled?: boolean };
      const isGlobal = !projectName || projectName === "_global" || projectName === "global";
      const mcpConfigPath = isGlobal
        ? path.join(os.homedir(), ".omp", "agent", "mcp.json")
        : path.join((await projectManager.getProject(projectName)).path, ".omp", "mcp.json");
      if (isGlobal) {
        await setServerDisabled(mcpConfigPath, serverName, Boolean(body.disabled));
      } else {
        const config = await readMCPConfigFile(mcpConfigPath);
        const srv = config.mcpServers?.[serverName];
        if (srv) {
          await updateMCPServer(mcpConfigPath, serverName, {
            ...srv,
            enabled: !body.disabled,
          });
        }
        await setServerDisabled(mcpConfigPath, serverName, Boolean(body.disabled));
      }

      const activeBridge = activeBridges.get(projectName);
      if (activeBridge) {
        await activeBridge.reloadMcp().catch(() => {});
      }

      return Response.json(
        { success: true, name: serverName, disabled: Boolean(body.disabled) },
        { headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/mcp\/reload$/) && req.method === "POST") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const activeBridge = activeBridges.get(projectName);
      if (activeBridge) {
        const status = await activeBridge.reloadMcp();
        return Response.json({ success: true, ...status }, { headers: CORS_HEADERS });
      }
      return Response.json(
        { success: true, message: "No active session to reload" },
        { headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/plugins$/) && req.method === "GET") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const isGlobal = !projectName || projectName === "_global" || projectName === "global";
      const projectPath = isGlobal
        ? undefined
        : (await projectManager.getProject(projectName)).path;
      const plugins = await pluginsService.listInstalledPlugins(projectPath);
      return Response.json({ project: projectName, plugins }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/plugins\/install$/) &&
    req.method === "POST"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const body = (await req.json()) as {
        spec?: string;
        type?: PluginSourceType;
        scope?: PluginScope;
      };
      if (!body.spec) {
        return Response.json(
          { detail: "Plugin 'spec' is required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const isGlobal = !projectName || projectName === "_global" || projectName === "global";
      const projectPath = isGlobal
        ? undefined
        : (await projectManager.getProject(projectName)).path;
      const result = await pluginsService.installPlugin({
        spec: body.spec,
        type: body.type,
        scope: isGlobal ? "user" : body.scope || "project",
        projectPath,
      });

      const activeBridge = isGlobal ? undefined : activeBridges.get(projectName);
      if (activeBridge) {
        await activeBridge.reloadPlugins().catch(() => {});
      }

      return Response.json({ ...result, success: result.success ?? true }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/plugins\/[^/]+\/toggle$/) &&
    req.method === "POST"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    const pluginId = decodeURIComponent(parts[5]);
    try {
      const body = (await req.json()) as { enabled?: boolean; scope?: PluginScope };
      const isGlobal = !projectName || projectName === "_global" || projectName === "global";
      const projectPath = isGlobal
        ? undefined
        : (await projectManager.getProject(projectName)).path;
      const result = await pluginsService.togglePlugin({
        id: pluginId,
        enabled: Boolean(body.enabled),
        scope: isGlobal ? "user" : body.scope,
        projectPath,
      });

      const activeBridge = isGlobal ? undefined : activeBridges.get(projectName);
      if (activeBridge) {
        await activeBridge.reloadPlugins().catch(() => {});
      }

      return Response.json({ ...result, success: result.success ?? true }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/plugins\/[^/]+\/upgrade$/) &&
    req.method === "POST"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    const pluginId = decodeURIComponent(parts[5]);
    try {
      const body = (await req.json().catch(() => ({}))) as { scope?: PluginScope };
      const isGlobal = !projectName || projectName === "_global" || projectName === "global";
      const projectPath = isGlobal
        ? undefined
        : (await projectManager.getProject(projectName)).path;
      const result = await pluginsService.upgradePlugin({
        id: pluginId,
        scope: isGlobal ? "user" : body.scope,
        projectPath,
      });

      const activeBridge = isGlobal ? undefined : activeBridges.get(projectName);
      if (activeBridge) {
        await activeBridge.reloadPlugins().catch(() => {});
      }

      return Response.json({ ...result, success: result.success ?? true }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/plugins\/[^/]+$/) &&
    req.method === "DELETE"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    const pluginId = decodeURIComponent(parts[5]);
    try {
      const scope = (url.searchParams.get("scope") as PluginScope) || undefined;
      const isGlobal = !projectName || projectName === "_global" || projectName === "global";
      const projectPath = isGlobal
        ? undefined
        : (await projectManager.getProject(projectName)).path;
      const result = await pluginsService.uninstallPlugin({
        id: pluginId,
        scope: isGlobal ? "user" : scope,
        projectPath,
      });

      const activeBridge = isGlobal ? undefined : activeBridges.get(projectName);
      if (activeBridge) {
        await activeBridge.reloadPlugins().catch(() => {});
      }

      return Response.json({ ...result, success: result.success ?? true }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/plugins\/reload$/) && req.method === "POST") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const activeBridge = activeBridges.get(projectName);
      if (activeBridge) {
        const status = await activeBridge.reloadPlugins();
        return Response.json({ success: true, ...status }, { headers: CORS_HEADERS });
      }
      return Response.json(
        { success: true, message: "No active session to reload" },
        { headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/marketplaces" && req.method === "GET") {
    try {
      const marketplaces = await pluginsService.listMarketplaces();
      return Response.json({ marketplaces }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/marketplaces" && req.method === "POST") {
    try {
      const body = (await req.json()) as { source?: string };
      if (!body.source) {
        return Response.json(
          { detail: "Marketplace 'source' is required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const result = await pluginsService.addMarketplace(body.source);
      return Response.json({ ...result, success: result.success ?? true }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/marketplaces\/[^/]+$/) && req.method === "DELETE") {
    const name = decodeURIComponent(url.pathname.split("/")[3]);
    try {
      const result = await pluginsService.removeMarketplace(name);
      return Response.json({ ...result, success: result.success ?? true }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/marketplaces/update" && req.method === "POST") {
    try {
      const name = url.searchParams.get("name") || undefined;
      const result = await pluginsService.updateMarketplaces(name);
      return Response.json({ ...result, success: result.success ?? true }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname === "/api/marketplaces/discover" && req.method === "GET") {
    try {
      const marketplace = url.searchParams.get("marketplace") || undefined;
      const query = url.searchParams.get("q") || undefined;
      const projectName = url.searchParams.get("project") || undefined;
      let projectPath: string | undefined;
      if (projectName && projectName !== "_global") {
        const proj = await projectManager.getProject(projectName).catch(() => null);
        if (proj) projectPath = proj.path;
      }
      const plugins = await pluginsService.discoverMarketplacePlugins({
        marketplace,
        query,
        projectPath,
      });
      return Response.json({ plugins }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/branches$/) && req.method === "GET") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const branchState = await CheckpointManager.getBranches(project.path);
      return Response.json(branchState, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/branch-tree$/) && req.method === "GET") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const tree = await CheckpointManager.getBranchTree(project.path);
      return Response.json(tree, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/branches$/) && req.method === "POST") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const body = (await req.json()) as {
        branch_name?: string;
        from_step_id?: string;
        from_branch?: string;
      };
      if (!body.branch_name || !body.from_step_id) {
        return Response.json(
          { detail: "branch_name and from_step_id are required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const branch = await CheckpointManager.createBranch(
        project.path,
        body.branch_name,
        body.from_step_id,
        null,
        body.from_branch
      );
      return Response.json(branch, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/branches\/switch$/) &&
    req.method === "POST"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const body = (await req.json()) as { branch_name?: string };
      if (!body.branch_name) {
        return Response.json(
          { detail: "branch_name is required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const branch = await CheckpointManager.switchBranch(project.path, body.branch_name);
      return Response.json(branch, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/branches\/[^/]+$/) &&
    req.method === "DELETE"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    const branchName = decodeURIComponent(parts[5]);
    try {
      const project = await projectManager.getProject(projectName);
      await CheckpointManager.deleteBranch(project.path, branchName);
      return Response.json({ status: "deleted", branch: branchName }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/rewind$/) && req.method === "POST") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const body = (await req.json()) as {
        step_id?: string;
        mode?: "code_and_messages" | "messages_only";
      };
      if (!body.step_id) {
        return Response.json(
          { detail: "step_id is required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const rollbackCode = body.mode !== "messages_only";
      const result = await CheckpointManager.rewindToStep(project.path, body.step_id, {
        rollbackCode,
      });
      const prunedEvents = await ChatHistoryManager.pruneHistoryAfter(
        project.path,
        body.step_id,
        result.targetStep.timestamp
      );
      return Response.json(
        { status: "ok", result, remainingMessages: prunedEvents.length },
        { headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/git-status$/) && req.method === "GET") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const status = await githubService.getProjectGitStatus(projectName);
      return Response.json(status, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/git-push$/) && req.method === "POST") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const body = (await req.json().catch(() => ({}))) as {
        create_repo?: boolean;
        repo_name?: string;
        target_repo?: string;
        is_private?: boolean;
        description?: string;
        commit_message?: string;
        branch?: string;
        push_all?: boolean;
        force?: boolean;
      };
      const result = await githubService.pushProject(projectName, body);
      return Response.json(result, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/fork-and-push$/) && req.method === "POST") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const body = (await req.json().catch(() => ({}))) as {
        branch?: string;
        commit_message?: string;
      };
      const result = await githubService.forkAndRetargetProject(projectName, body);
      return Response.json(result, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/git-pull$/) && req.method === "POST") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const body = (await req.json().catch(() => ({}))) as { branch?: string };
      const result = await githubService.pullProject(projectName, body.branch);
      const pulledProj = await projectManager.getProject(projectName).catch(() => null);
      if (pulledProj) {
        companyService.notifyLocalCheckpointCommitted(pulledProj.path, pulledProj.name);
      }
      return Response.json(result, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/tree$/) && req.method === "GET") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const tree = await projectManager.getFileTree(projectName);
      return Response.json({ tree }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/file$/) && req.method === "GET") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    const filePath = url.searchParams.get("path");
    if (!filePath) {
      return Response.json(
        { detail: "Query parameter 'path' is required" },
        { status: 400, headers: CORS_HEADERS }
      );
    }
    try {
      const file = await projectManager.readFile(projectName, filePath);
      return Response.json(file, { headers: CORS_HEADERS });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      const msg = err instanceof Error ? err.message : String(err);
      const isNotFound =
        code === "ENOENT" ||
        /\bENOENT\b|no such file|not found/i.test(msg);
      return Response.json(
        { detail: msg },
        { status: isNotFound ? 404 : 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/file$/) && req.method === "PUT") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const body = (await req.json()) as { path?: string; content?: string };
      if (!body.path || typeof body.content !== "string") {
        return Response.json(
          { detail: "Both 'path' and 'content' are required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const result = await projectManager.writeFile(projectName, body.path, body.content);
      const now = Date.now();
      for (const send of activeSockets) {
        send({ type: "file_changed", project: projectName, file: body.path, timestamp: now });
      }
      return Response.json(result, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/file$/) && req.method === "POST") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const body = (await req.json()) as { path?: string; type?: "file" | "directory" };
      if (!body.path) {
        return Response.json(
          { detail: "'path' is required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const result = await projectManager.createFileOrDir(
        projectName,
        body.path,
        body.type || "file"
      );
      const now = Date.now();
      for (const send of activeSockets) {
        send({ type: "file_changed", project: projectName, file: body.path, timestamp: now });
      }
      return Response.json(result, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/file$/) && req.method === "DELETE") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      let filePath = url.searchParams.get("path");
      if (!filePath) {
        const body = (await req.json().catch(() => ({}))) as { path?: string };
        filePath = body.path || null;
      }
      if (!filePath) {
        return Response.json(
          { detail: "'path' is required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const result = await projectManager.deleteFileOrDir(projectName, filePath);
      const now = Date.now();
      for (const send of activeSockets) {
        send({ type: "file_changed", project: projectName, file: filePath, timestamp: now });
      }
      return Response.json(result, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  return null;
}
