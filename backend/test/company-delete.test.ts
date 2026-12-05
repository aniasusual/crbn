import { describe, test, expect, beforeEach, afterEach, vi } from "bun:test";
import type { Server } from "bun";
import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { ProjectManager } from "../src/project-manager";
import { companyService } from "../src/company/company-service";
import {
  agentaProvisioner,
  DEFAULT_AGENTA_AUTH_KEY,
} from "../src/company/agenta-provisioner";

describe("Company & App Deletion Teardown (Zero-Agenta-Change Flow)", () => {
  let tempRoot: string;
  let projectsRoot: string;
  let pendingDeletesPath: string;
  let projectManager: ProjectManager;
  let mockAgentaServer: Server | null = null;

  let savedAgentaApiUrl: string | undefined;
  let savedAgentaAuthKey: string | undefined;
  let savedPostgresCore: string | undefined;
  let savedPostgresTracing: string | undefined;
  let savedPendingDeletesPath: string | undefined;

  const PROJ_ID = "22222222-3333-4444-8555-666666666666";
  const MOUNT_OPS = "mmmmmmmm-0000-4000-8000-000000000001";
  const TRACE_1 = "tttttttt-0000-4000-8000-000000000001";
  const TRACE_2 = "tttttttt-0000-4000-8000-000000000002";

  // Simulated Agenta backend stores
  const liveProjects = new Set<string>();
  const liveSessions = new Set<string>();
  const liveMounts = new Set<string>();
  const s3MountObjects = new Map<string, Set<string>>();
  const liveTraces = new Set<string>();
  const operationLog: string[] = [];
  let rejectUserProjectDeleteWith403 = false;
  let simulateServerUnavailable = false;
  let capturedAdminAuthHeader: string | null = null;

  function seedMockAgentaState(projectId = PROJ_ID) {
    liveProjects.add(projectId);
    liveSessions.add("sess_alpha");
    liveSessions.add("sess_beta");
    liveMounts.add(MOUNT_OPS);
    s3MountObjects.set(
      MOUNT_OPS,
      new Set([
        "COMPANY.md",
        "dashboards/hq.json",
        "dashboards/growth.json",
        ".tools/bin/blackboard",
      ])
    );
    liveTraces.add(TRACE_1);
    liveTraces.add(TRACE_2);
  }

  beforeEach(async () => {
    savedAgentaApiUrl = process.env.AGENTA_API_URL;
    savedAgentaAuthKey = process.env.AGENTA_AUTH_KEY;
    savedPostgresCore = process.env.POSTGRES_URI_CORE;
    savedPostgresTracing = process.env.POSTGRES_URI_TRACING;
    savedPendingDeletesPath = process.env.CRBN_PENDING_DELETES_PATH;

    liveProjects.clear();
    liveSessions.clear();
    liveMounts.clear();
    s3MountObjects.clear();
    liveTraces.clear();
    operationLog.length = 0;
    rejectUserProjectDeleteWith403 = false;
    simulateServerUnavailable = false;
    capturedAdminAuthHeader = null;

    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-del-test-"));
    projectsRoot = path.join(tempRoot, "projects");
    pendingDeletesPath = path.join(tempRoot, "pending_company_deletes.json");
    await fs.mkdir(projectsRoot, { recursive: true });

    process.env.POSTGRES_URI_CORE = "disabled";
    process.env.POSTGRES_URI_TRACING = "disabled";
    process.env.CRBN_PENDING_DELETES_PATH = pendingDeletesPath;
    delete process.env.AGENTA_AUTH_KEY;

    projectManager = new ProjectManager({ root: projectsRoot });

    mockAgentaServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        if (simulateServerUnavailable) {
          return new Response("Service Unavailable", { status: 503 });
        }
        const url = new URL(req.url);
        const pathname = url.pathname;

        if (pathname === "/api/health" && req.method === "GET") {
          return Response.json({ status: "ok" });
        }

        // 1. Sessions query & delete
        if (pathname === "/api/sessions/query" && req.method === "POST") {
          const body = (await req.json().catch(() => ({}))) as {
            windowing?: { limit?: number };
          };
          const limit = body?.windowing?.limit || 100;
          operationLog.push("sessions:query");
          const page = Array.from(liveSessions)
            .slice(0, limit)
            .map((sid) => ({ session_id: sid }));
          return Response.json({ sessions: page });
        }

        if (pathname === "/api/admin/simple/accounts/api-keys/" && req.method === "POST") {
          if (req.headers.get("authorization") !== `Access ${DEFAULT_AGENTA_AUTH_KEY}`) {
            return Response.json({ detail: "Unauthorized" }, { status: 401 });
          }
          operationLog.push("admin:mint-api-key");
          return Response.json({
            accounts: {
              default: {
                api_keys: {
                  key: "agk_minted_for_teardown",
                },
              },
            },
          });
        }

        if (pathname === "/api/sessions/" && req.method === "DELETE") {
          const sid = url.searchParams.get("session_id") || "";
          operationLog.push(`sessions:delete:${sid}`);
          liveSessions.delete(sid);
          return Response.json({ deleted: true });
        }

        // 2. Mounts query, list files, delete path
        if (pathname === "/api/mounts/query" && req.method === "POST") {
          operationLog.push("mounts:query");
          return Response.json({
            count: liveMounts.size,
            mounts: Array.from(liveMounts).map((id) => ({ id })),
          });
        }

        const mountFilesMatch = pathname.match(/^\/api\/mounts\/([^/]+)\/files$/);
        if (mountFilesMatch && req.method === "GET") {
          const mountId = decodeURIComponent(mountFilesMatch[1]);
          if (!liveMounts.has(mountId)) {
            return Response.json({ detail: "Mount not found" }, { status: 404 });
          }
          const files = Array.from(s3MountObjects.get(mountId) || []).map((p) => ({
            path: p,
            size: 128,
          }));
          return Response.json({ count: files.length, total: files.length, files });
        }

        if (mountFilesMatch && req.method === "DELETE") {
          const mountId = decodeURIComponent(mountFilesMatch[1]);
          const targetPath = (url.searchParams.get("path") || "").replace(/^\/+/, "");
          if (!liveMounts.has(mountId)) {
            return Response.json({ detail: "Mount not found" }, { status: 404 });
          }
          operationLog.push(`mounts:delete:${mountId}:${targetPath}`);
          const bucketSet = s3MountObjects.get(mountId);
          if (bucketSet) {
            for (const key of Array.from(bucketSet)) {
              if (key === targetPath || key.startsWith(`${targetPath}/`)) {
                bucketSet.delete(key);
              }
            }
          }
          return Response.json({ deleted: targetPath, count: 1 });
        }

        // 3. Tracing spans query & trace delete
        if (pathname === "/api/tracing/spans/query" && req.method === "POST") {
          operationLog.push("traces:query");
          return Response.json({
            count: liveTraces.size,
            spans: Array.from(liveTraces).map((tid) => ({ trace_id: tid })),
          });
        }

        const traceDelMatch = pathname.match(/^\/api\/traces\/([^/]+)$/);
        if (traceDelMatch && req.method === "DELETE") {
          const tid = decodeURIComponent(traceDelMatch[1]);
          operationLog.push(`traces:delete:${tid}`);
          liveTraces.delete(tid);
          return Response.json({ trace_id: tid }, { status: 202 });
        }

        // 4. Project delete (standard + admin fallback)
        // Simulates real Agenta Postgres ON DELETE CASCADE: drops `liveMounts` metadata
        // WITHOUT deleting `s3MountObjects`, proving child S3 cleanup had to happen first!
        const projDelMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
        if (projDelMatch && req.method === "DELETE") {
          const pid = decodeURIComponent(projDelMatch[1]);
          if (rejectUserProjectDeleteWith403) {
            operationLog.push(`project:user-delete-403:${pid}`);
            return Response.json({ detail: "Forbidden" }, { status: 403 });
          }
          operationLog.push(`project:delete:${pid}`);
          liveProjects.delete(pid);
          liveMounts.clear();
          return Response.json({ deleted: true });
        }

        const adminDelMatch = pathname.match(
          /^\/api\/admin\/simple\/accounts\/projects\/([^/]+)$/
        );
        if (adminDelMatch && req.method === "DELETE") {
          const pid = decodeURIComponent(adminDelMatch[1]);
          capturedAdminAuthHeader = req.headers.get("authorization");
          if (capturedAdminAuthHeader !== `Access ${DEFAULT_AGENTA_AUTH_KEY}`) {
            return Response.json({ detail: "Invalid admin auth key" }, { status: 401 });
          }
          operationLog.push(`project:admin-delete:${pid}`);
          liveProjects.delete(pid);
          liveMounts.clear();
          return Response.json({ deleted: { projects: [{ id: pid }] } });
        }

        return new Response("Not Found", { status: 404 });
      },
    });

    process.env.AGENTA_API_URL = `http://127.0.0.1:${mockAgentaServer.port}/api`;
  });

  afterEach(async () => {
    mockAgentaServer?.stop(true);
    mockAgentaServer = null;

    if (savedAgentaApiUrl === undefined) delete process.env.AGENTA_API_URL;
    else process.env.AGENTA_API_URL = savedAgentaApiUrl;

    if (savedAgentaAuthKey === undefined) delete process.env.AGENTA_AUTH_KEY;
    else process.env.AGENTA_AUTH_KEY = savedAgentaAuthKey;

    if (savedPostgresCore === undefined) delete process.env.POSTGRES_URI_CORE;
    else process.env.POSTGRES_URI_CORE = savedPostgresCore;

    if (savedPostgresTracing === undefined) delete process.env.POSTGRES_URI_TRACING;
    else process.env.POSTGRES_URI_TRACING = savedPostgresTracing;

    if (savedPendingDeletesPath === undefined) {
      delete process.env.CRBN_PENDING_DELETES_PATH;
    } else {
      process.env.CRBN_PENDING_DELETES_PATH = savedPendingDeletesPath;
    }

    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  });

  async function scaffoldProjectWithCompany(
    dirPath: string,
    projectName: string,
    agentaProjectId = PROJ_ID
  ) {
    await fs.mkdir(path.join(dirPath, "src"), { recursive: true });
    await fs.writeFile(path.join(dirPath, "src", "App.tsx"), "export default function App() {}\n");
    await fs.writeFile(
      path.join(dirPath, ".80degrees_meta.json"),
      JSON.stringify({ name: projectName, template: "node_react" }, null, 2)
    );
    await fs.mkdir(path.join(dirPath, "company", "agents", "ops"), { recursive: true });
    await fs.writeFile(path.join(dirPath, "company", "COMPANY.md"), "# Orbit CRM\n");
    await fs.writeFile(
      path.join(dirPath, ".80degrees_company.json"),
      JSON.stringify(
        {
          id: `comp_${projectName}`,
          name: "Orbit CRM",
          projectName,
          projectPath: dirPath,
          agentaProjectId,
          agentaApiKey: "agk_live_test_key",
          agentaUserId: "user_1",
          status: "active",
          seeded: true,
          agents: [],
        },
        null,
        2
      )
    );
  }

  test("deletes sessions, S3 mount files, traces, and Agenta project in child-first order when deleting an app", async () => {
    seedMockAgentaState(PROJ_ID);
    const appDir = path.join(projectsRoot, "orbit-crm");
    await scaffoldProjectWithCompany(appDir, "orbit-crm", PROJ_ID);

    await projectManager.deleteProject("orbit-crm");

    // Local app directory and company files are completely removed
    expect(fsSync.existsSync(appDir)).toBe(false);

    // Every Agenta store (including S3 mount objects) is completely empty
    expect(liveSessions.size).toBe(0);
    expect(s3MountObjects.get(MOUNT_OPS)?.size).toBe(0);
    expect(liveTraces.size).toBe(0);
    expect(liveProjects.has(PROJ_ID)).toBe(false);

    // Child deletions strictly preceded `project:delete`
    const projDelIdx = operationLog.indexOf(`project:delete:${PROJ_ID}`);
    expect(projDelIdx).toBeGreaterThan(0);
    expect(operationLog.indexOf("sessions:delete:sess_alpha")).toBeLessThan(projDelIdx);
    expect(operationLog.indexOf(`mounts:delete:${MOUNT_OPS}:dashboards`)).toBeLessThan(
      projDelIdx
    );
    expect(operationLog.indexOf(`traces:delete:${TRACE_1}`)).toBeLessThan(projDelIdx);
  });

  test("falls back to Admin API using DEFAULT_AGENTA_AUTH_KEY when AGENTA_AUTH_KEY env var is unset", async () => {
    seedMockAgentaState(PROJ_ID);
    rejectUserProjectDeleteWith403 = true;

    const appDir = path.join(projectsRoot, "admin-fallback-app");
    await scaffoldProjectWithCompany(appDir, "admin-fallback-app", PROJ_ID);

    await projectManager.deleteProject("admin-fallback-app");

    expect(liveProjects.has(PROJ_ID)).toBe(false);
    expect(capturedAdminAuthHeader).toBe(`Access ${DEFAULT_AGENTA_AUTH_KEY}`);
    expect(operationLog).toContain(`project:admin-delete:${PROJ_ID}`);
  });

  test("preserves user source code and git-tracked company files when deleting an imported symlink project", async () => {
    seedMockAgentaState(PROJ_ID);
    const externalRepo = path.join(tempRoot, "user-external-repo");
    await scaffoldProjectWithCompany(externalRepo, "user-external-repo", PROJ_ID);

    // Initialize Git and track a user-owned file inside `company/`
    await fs.writeFile(
      path.join(externalRepo, "company", "team-handbook.md"),
      "# Team Handbook\nKeep this file!\n"
    );
    Bun.spawnSync(["git", "init"], { cwd: externalRepo });
    Bun.spawnSync(["git", "add", "src/App.tsx", "company/team-handbook.md"], {
      cwd: externalRepo,
    });

    const imported = await projectManager.importLocalProject(externalRepo, "imported-crm");
    expect(projectManager.isImportedSymlink(imported.name)).toBe(true);

    await projectManager.deleteProject(imported.name);

    // Symlink is removed from 80degrees projects root, and Agenta project is deleted
    expect(projectManager.pathEntryExists(path.join(projectsRoot, imported.name))).toBe(false);
    expect(liveProjects.has(PROJ_ID)).toBe(false);

    // .80degrees_company.json is removed, while user's repo & git-tracked company file remain intact
    expect(fsSync.existsSync(path.join(externalRepo, ".80degrees_company.json"))).toBe(false);
    expect(fsSync.existsSync(path.join(externalRepo, "src", "App.tsx"))).toBe(true);
    expect(fsSync.existsSync(path.join(externalRepo, "company", "team-handbook.md"))).toBe(
      true
    );
  });

  test("queues offline Agenta deletion without blocking local app removal and flushes when Agenta returns", async () => {
    seedMockAgentaState(PROJ_ID);
    simulateServerUnavailable = true;

    const appDir = path.join(projectsRoot, "offline-app");
    await scaffoldProjectWithCompany(appDir, "offline-app", PROJ_ID);

    await projectManager.deleteProject("offline-app");

    // Local app was deleted immediately despite Agenta returning 503
    expect(fsSync.existsSync(appDir)).toBe(false);

    // Agenta still holds the project + S3 objects until it comes back online, and retry file exists
    expect(liveProjects.has(PROJ_ID)).toBe(true);
    expect(s3MountObjects.get(MOUNT_OPS)?.size).toBe(4);
    expect(fsSync.existsSync(pendingDeletesPath)).toBe(true);

    const queued = JSON.parse(await fs.readFile(pendingDeletesPath, "utf-8"));
    expect(queued.length).toBe(1);
    expect(queued[0].agentaProjectId).toBe(PROJ_ID);

    // Bring Agenta back online; checking availability triggers background flush
    simulateServerUnavailable = false;
    const online = await agentaProvisioner.isAgentaAvailable();
    expect(online).toBe(true);

    await companyService.flushPendingCompanyDeletes();

    // All S3 mount files, sessions, traces, and project are now purged, and retry queue file is removed
    expect(liveSessions.size).toBe(0);
    expect(s3MountObjects.get(MOUNT_OPS)?.size).toBe(0);
    expect(liveTraces.size).toBe(0);
    expect(liveProjects.has(PROJ_ID)).toBe(false);
    expect(fsSync.existsSync(pendingDeletesPath)).toBe(false);
  });

  test("cancels pending scheduleContextSync timers and prevents re-initialization during deletion", async () => {
    seedMockAgentaState(PROJ_ID);
    const appDir = path.join(projectsRoot, "race-guard-app");
    await scaffoldProjectWithCompany(appDir, "race-guard-app", PROJ_ID);

    vi.useFakeTimers();
    try {
      // Schedule a context sync right before preparing the project for deletion
      companyService.scheduleContextSync(appDir, "race-guard-app", undefined, 40);

      await companyService.prepareProjectForDeletion(appDir, "race-guard-app");
      try {
        expect(companyService.isProjectDeleting(appDir)).toBe(true);
        await expect(
          companyService.initializeCompany(appDir, "race-guard-app")
        ).rejects.toThrow(/currently being deleted/);
      } finally {
        companyService.finishProjectDeletion(appDir);
      }

      vi.advanceTimersByTime(100);
    } finally {
      vi.useRealTimers();
    }

    await projectManager.deleteProject("race-guard-app");
    expect(fsSync.existsSync(appDir)).toBe(false);
    expect(liveProjects.has(PROJ_ID)).toBe(false);
  });

  test("paginates across >100 sessions and deletes every session before deleting the project", async () => {
    seedMockAgentaState(PROJ_ID);
    liveSessions.clear();
    for (let i = 0; i < 135; i++) {
      liveSessions.add(`sess_page_${i}`);
    }

    const appDir = path.join(projectsRoot, "high-volume-app");
    await scaffoldProjectWithCompany(appDir, "high-volume-app", PROJ_ID);

    await projectManager.deleteProject("high-volume-app");

    expect(liveSessions.size).toBe(0);
    expect(liveProjects.has(PROJ_ID)).toBe(false);
    expect(operationLog.filter((op) => op === "sessions:query").length).toBeGreaterThanOrEqual(2);
  });

  test("mints a project API key via Admin dictionary response when agentaApiKey is absent on disk", async () => {
    seedMockAgentaState(PROJ_ID);
    const appDir = path.join(projectsRoot, "keyless-company-app");
    await scaffoldProjectWithCompany(appDir, "keyless-company-app", PROJ_ID);

    // Rewrite .80degrees_company.json without `agentaApiKey` (simulating partial provision or cookie-only state)
    const raw = JSON.parse(
      await fs.readFile(path.join(appDir, ".80degrees_company.json"), "utf-8")
    );
    delete raw.agentaApiKey;
    await fs.writeFile(
      path.join(appDir, ".80degrees_company.json"),
      JSON.stringify(raw, null, 2)
    );

    await projectManager.deleteProject("keyless-company-app");

    expect(operationLog).toContain("admin:mint-api-key");
    expect(liveSessions.size).toBe(0);
    expect(s3MountObjects.get(MOUNT_OPS)?.size).toBe(0);
    expect(liveTraces.size).toBe(0);
    expect(liveProjects.has(PROJ_ID)).toBe(false);
  });

  test("removes untracked generated company/ scaffolding on imported symlink while keeping user source code", async () => {
    seedMockAgentaState(PROJ_ID);
    const externalRepo = path.join(tempRoot, "untracked-company-repo");
    await scaffoldProjectWithCompany(externalRepo, "untracked-company-repo", PROJ_ID);

    await fs.mkdir(path.join(externalRepo, ".80degrees", "vault", "00-charter"), {
      recursive: true,
    });
    await fs.mkdir(path.join(externalRepo, ".80degrees", "tools", "bin"), { recursive: true });
    await fs.mkdir(path.join(externalRepo, "company", "dashboards"), { recursive: true });
    await fs.writeFile(
      path.join(externalRepo, ".80degrees", "vault", "00-charter", "POLICIES.md"),
      "# Policies",
      "utf-8"
    );
    await fs.writeFile(
      path.join(externalRepo, ".80degrees", "tools", "bin", "blackboard"),
      "#!/bin/sh",
      "utf-8"
    );
    await fs.writeFile(
      path.join(externalRepo, ".80degrees_company_state.json"),
      JSON.stringify({ leads: [] }),
      "utf-8"
    );
    await fs.writeFile(
      path.join(externalRepo, "company", "dashboards", "growth.json"),
      "{}",
      "utf-8"
    );
    // Track ONLY `src/App.tsx` in Git (`company/` is purely generated 80degrees scaffolding)
    Bun.spawnSync(["git", "init"], { cwd: externalRepo });
    Bun.spawnSync(["git", "add", "src/App.tsx"], { cwd: externalRepo });

    const imported = await projectManager.importLocalProject(externalRepo, "clean-import");
    await projectManager.deleteProject(imported.name);

    expect(fsSync.existsSync(path.join(externalRepo, "src", "App.tsx"))).toBe(true);
    expect(fsSync.existsSync(path.join(externalRepo, ".80degrees_company.json"))).toBe(false);
    expect(fsSync.existsSync(path.join(externalRepo, "company"))).toBe(false);
    expect(fsSync.existsSync(path.join(externalRepo, ".80degrees_company_state.json"))).toBe(
      false
    );
    expect(fsSync.existsSync(path.join(externalRepo, ".80degrees"))).toBe(false);
    expect(liveProjects.has(PROJ_ID)).toBe(false);
  });

  test("allows immediate company re-initialization after standalone deleteCompany", async () => {
    seedMockAgentaState(PROJ_ID);
    const appDir = path.join(projectsRoot, "reinit-app");
    await scaffoldProjectWithCompany(appDir, "reinit-app", PROJ_ID);

    await projectManager.deleteCompany("reinit-app");
    expect(companyService.isProjectDeleting(appDir)).toBe(false);
    expect(fsSync.existsSync(path.join(appDir, ".80degrees_company.json"))).toBe(false);

    const recreated = await companyService.initializeCompany(appDir, "reinit-app", {
      name: "Reinitialized CRM",
    });
    expect(recreated.name).toBe("Reinitialized CRM");
    expect(recreated.agents.length).toBe(10);
    expect(fsSync.existsSync(path.join(appDir, ".80degrees_company.json"))).toBe(true);
  });
});
