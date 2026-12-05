import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import type { Dirent, Stats } from "node:fs";
import * as path from "node:path";
import { checkVaultWritePermission } from "./company-vault";
import {
  assertNoSymlinkChain,
  checkWorkspaceWriteScope,
  isProtectedWorkspaceRelPath,
  normalizeWorkspaceRelPath,
  SymlinkEscapeError,
} from "./local-workspace-executor";

export interface MountsProxyResponse {
  status: number;
  data?: unknown;
  rawBody?: Uint8Array | string;
  headers?: Record<string, string>;
}

interface MountRecord {
  id: string;
  name: string;
  slug: string;
  artifact_id?: string | null;
  session_id?: string | null;
  origin: "agent" | "session";
  rootDir: string;
}

interface MountFileEntry {
  path: string;
  name: string;
  is_folder: boolean;
  size: number;
  mtime: number;
  item_count?: number;
  origin: "agent" | "session";
}

const IGNORED_NAMES: Record<string, true> = {
  node_modules: true,
  ".git": true,
  dist: true,
  build: true,
  ".vite": true,
  ".next": true,
  ".DS_Store": true,
  ".omp": true,
  ".crbn": true,
};

const GITIGNORED_NAMES: Record<string, true> = {
  node_modules: true,
  dist: true,
  build: true,
  coverage: true,
  "bun.lock": true,
  "package-lock.json": true,
};

const BINARY_EXTS: Record<string, true> = {
  ".png": true,
  ".jpg": true,
  ".jpeg": true,
  ".gif": true,
  ".webp": true,
  ".ico": true,
  ".pdf": true,
  ".mp3": true,
  ".wav": true,
  ".mp4": true,
  ".webm": true,
  ".zip": true,
  ".woff": true,
  ".woff2": true,
};

const MIME_BY_EXT: Record<string, string> = {
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".jsx": "text/javascript; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".tsx": "text/plain; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

function normalizeAgentKey(rawId: string): string {
  const cleaned = rawId
    .replace(/^mount-(?:agent|cwd)-/, "")
    .replace(/[^a-zA-Z0-9._-]/g, "-")
    .trim();
  return cleaned || "ops";
}

function resolveMountById(projectPath: string, mountIdOrAgentId: string): MountRecord {
  const isCwdMount = mountIdOrAgentId.startsWith("mount-cwd-");
  const isAgentMount = !isCwdMount;
  const agentKey = normalizeAgentKey(mountIdOrAgentId);
  return {
    id: isAgentMount ? "mount-agent-shared" : `mount-cwd-${agentKey}`,
    name: isAgentMount ? "workspace" : "cwd",
    slug: isAgentMount ? "workspace" : "cwd",
    artifact_id: isAgentMount ? null : agentKey,
    session_id: isAgentMount ? null : `sess-${agentKey}`,
    origin: isAgentMount ? "agent" : "session",
    rootDir: path.resolve(projectPath),
  };
}

async function scanVirtualTree(
  rootDir: string,
  opts: { includeHidden?: boolean; includeGitignored?: boolean }
): Promise<MountFileEntry[]> {
  const results: MountFileEntry[] = [];

  const walk = async (
    absDir: string,
    relPrefix: string,
    maxDepth: number,
    currentDepth: number
  ) => {
    if (currentDepth > maxDepth) return;
    let entries: Dirent[] = [];
    try {
      entries = await fs.readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const name = entry.name;
      const relPath = relPrefix ? `${relPrefix}/${name}` : name;

      if (name === ".git") continue;
      if (isProtectedWorkspaceRelPath(relPath)) continue;
      if (relPath === ".80degrees") {
        if (opts.includeHidden) {
          const vaultAbs = path.join(absDir, name, "vault");
          if (fsSync.existsSync(vaultAbs)) {
            await walk(vaultAbs, ".80degrees/vault", maxDepth, currentDepth + 1);
          }
        }
        continue;
      }
      if (!opts.includeGitignored && (IGNORED_NAMES[name] || GITIGNORED_NAMES[name])) {
        continue;
      }
      if (!opts.includeHidden && name.startsWith(".")) {
        continue;
      }

      const fullPath = path.join(absDir, name);
      const entryOrigin: "agent" | "session" =
        relPath === "company" || relPath.startsWith("company/") ? "agent" : "session";

      let stat: Stats | null = null;
      try {
        stat = await fs.stat(fullPath);
      } catch {
        continue;
      }

      if (entry.isDirectory()) {
        let childEntries: string[] = [];
        try {
          childEntries = (await fs.readdir(fullPath)).filter((c) => {
            const cRel = `${relPath}/${c}`;
            return (
              c !== ".git" &&
              c !== ".80degrees" &&
              !isProtectedWorkspaceRelPath(cRel) &&
              (opts.includeGitignored || (!IGNORED_NAMES[c] && !GITIGNORED_NAMES[c])) &&
              (opts.includeHidden || !c.startsWith("."))
            );
          });
        } catch {}

        results.push({
          path: relPath,
          name,
          is_folder: true,
          size: 0,
          mtime: Math.floor(stat.mtimeMs),
          item_count: childEntries.length,
          origin: entryOrigin,
        });
        await walk(fullPath, relPath, maxDepth, currentDepth + 1);
      } else if (entry.isFile()) {
        results.push({
          path: relPath,
          name,
          is_folder: false,
          size: stat.size,
          mtime: Math.floor(stat.mtimeMs),
          origin: entryOrigin,
        });
      }
    }
  };

  await walk(rootDir, "", 6, 0);
  return results;
}

export async function handleCompanyMountsProxyRequest(params: {
  projectPath: string;
  projectName: string;
  subPath: string;
  method: string;
  body?: unknown;
  actorAgentId?: string | null;
  ensureWorkspaceReady: (projectPath: string, projectName: string) => Promise<void>;
}): Promise<MountsProxyResponse> {
  const { projectPath, projectName, subPath, method, body, actorAgentId } = params;
  const [pathnameOnly, queryStr] = subPath.split("?");
  const cleanPath = `/${pathnameOnly.replace(/^\/+/, "")}`.replace(/\/+$/, "") || "/";
  const searchParams = new URLSearchParams(queryStr || "");
  const reqBody =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};

  const isMutatingMountOp =
    method === "PUT" || method === "POST" || method === "DELETE" || method === "PATCH";
  const effectiveActor =
    (typeof actorAgentId === "string" && actorAgentId.trim()) ||
    searchParams.get("actor_agent_id") ||
    (typeof reqBody.actor_agent_id === "string" ? reqBody.actor_agent_id : "");

  const enforceActorVaultAcl = (candidatePath: string): MountsProxyResponse | null => {
    if (!isMutatingMountOp || !candidatePath) return null;
    const trimmedCandidate = candidatePath.trim();
    if (method === "DELETE" && (!trimmedCandidate || trimmedCandidate === ".")) {
      return {
        status: 403,
        data: {
          error: "workspace_delete_forbidden",
          detail: "Deleting the workspace root is forbidden.",
        },
      };
    }
    if (!effectiveActor) return null;
    const acl = checkVaultWritePermission(candidatePath, effectiveActor);
    if (!acl.allowed) {
      return {
        status: 403,
        data: {
          error: "vault_write_forbidden",
          detail: acl.reason,
          path: acl.path,
          actor: acl.actor,
        },
      };
    }
    try {
      const { relPath } = normalizeWorkspaceRelPath(projectPath, candidatePath);
      const scope = checkWorkspaceWriteScope(relPath, effectiveActor);
      if (!scope.allowed) {
        return {
          status: 403,
          data: {
            error: "workspace_write_forbidden",
            detail: scope.reason || `Write denied on "${relPath}".`,
            path: relPath,
            actor: effectiveActor,
          },
        };
      }
    } catch (err) {
      return {
        status: 422,
        data: {
          detail: err instanceof Error ? err.message : String(err),
        },
      };
    }
    return null;
  };

  const topTargetFilePath =
    searchParams.get("path") || (typeof reqBody.path === "string" ? reqBody.path : "");
  const topAclDenied = enforceActorVaultAcl(topTargetFilePath);
  if (topAclDenied) return topAclDenied;

  await params.ensureWorkspaceReady(projectPath, projectName).catch(() => {});

  const resolvePhysicalPath = (virtualRelPath: string): string => {
    const rawTrimmed = String(virtualRelPath || "")
      .replace(/\\/g, "/")
      .replace(/^\/+|\/+$/g, "");
    if (!rawTrimmed) {
      throw new SymlinkEscapeError("Empty workspace file path");
    }
    for (const seg of rawTrimmed.split("/")) {
      if (!seg || seg === "." || seg === ".." || seg.toLowerCase() === ".git") {
        throw new SymlinkEscapeError(`Forbidden workspace path segment: ${seg || "(empty)"}`);
      }
    }
    const { relPath, absPath } = normalizeWorkspaceRelPath(projectPath, rawTrimmed);
    if (!relPath || isProtectedWorkspaceRelPath(relPath)) {
      throw new SymlinkEscapeError(`Forbidden protected workspace path: ${rawTrimmed}`);
    }
    return absPath;
  };

  if (
    (cleanPath === "/agents/query" || cleanPath === "/agents/sign") &&
    (method === "POST" || method === "GET")
  ) {
    const artifactId = String(reqBody.artifact_id || searchParams.get("artifact_id") || "ops");
    const agentKey = normalizeAgentKey(artifactId);
    const mount = resolveMountById(projectPath, `mount-agent-${agentKey}`);
    return {
      status: 200,
      data: {
        count: 1,
        mount,
        mounts: [mount],
      },
    };
  }

  if (cleanPath === "/sessions" || cleanPath === "/sessions/query" || cleanPath === "/query") {
    const sessionId = String(
      reqBody.session_id ||
        reqBody.artifact_id ||
        searchParams.get("session_id") ||
        searchParams.get("artifact_id") ||
        "ops"
    );
    const agentKey = normalizeAgentKey(sessionId);
    const cwdMount = resolveMountById(projectPath, `mount-cwd-${agentKey}`);
    const agentMount = resolveMountById(projectPath, `mount-agent-${agentKey}`);
    return {
      status: 200,
      data: {
        count: 2,
        mounts: [cwdMount, agentMount],
      },
    };
  }

  const filesMatch = cleanPath.match(/^\/([^/]+)\/files(?:\/([^/]+))?$/);
  if (filesMatch) {
    const mountId = decodeURIComponent(filesMatch[1]);
    const subAction = filesMatch[2] || "";
    const mount = resolveMountById(projectPath, mountId);

    if (!subAction && method === "GET") {
      const includeGitignored = searchParams.get("include_gitignored") === "true";
      const includeHidden = searchParams.get("show_hidden") === "true";
      const order = searchParams.get("order") || "";
      const limitParam = searchParams.get("limit");
      const depthParam = searchParams.get("depth");
      const targetDir = (searchParams.get("path") || "").replace(/^\/+|\/+$/g, "");
      const searchFilter = (searchParams.get("search") || "").trim().toLowerCase();

      const allEntries = await scanVirtualTree(mount.rootDir, {
        includeHidden: includeHidden || Boolean(searchFilter) || depthParam === "1",
        includeGitignored,
      });

      const allFilesOnly = allEntries.filter(
        (e) => !e.is_folder && (includeHidden || !e.path.split("/").some((s) => s.startsWith(".")))
      );
      const totalFilesCount = allFilesOnly.length;

      if (limitParam === "0") {
        return {
          status: 200,
          data: {
            files: [],
            total: totalFilesCount,
            total_capped: false,
          },
        };
      }

      if (order === "recent" && limitParam != null) {
        const limit = Math.max(1, Number(limitParam) || 8);
        const agentRole = normalizeAgentKey(mountId).toLowerCase();
        const videoOrPdfRe = /\.(mp4|webm|mov|pdf)$/i;
        const helperPngRe =
          /(?:^company\/screenshots\/|-keyframe-(?:start|mid|end)\.png$|\/inspect-[^/]+\.png$)/i;
        const mediaRe = /\.(mp4|webm|mov|pdf|png|jpg|jpeg|webp|gif|mp3|wav)$/i;
        const rankEntry = (entry: MountFileEntry): number => {
          if (!entry.path.startsWith("company/artifacts/")) {
            return entry.origin === "agent" && !helperPngRe.test(entry.path) ? 1 : 0;
          }
          if (helperPngRe.test(entry.path)) return 1;
          if (videoOrPdfRe.test(entry.path)) return 4;
          if (agentRole === "creative" && mediaRe.test(entry.path)) return 3;
          return 2;
        };
        const sortedRecents = [...allFilesOnly]
          .sort((a, b) => {
            const rDiff = rankEntry(b) - rankEntry(a);
            if (rDiff !== 0) return rDiff;
            return b.mtime !== a.mtime ? b.mtime - a.mtime : a.path.localeCompare(b.path);
          })
          .slice(0, limit);
        return {
          status: 200,
          data: {
            files: sortedRecents,
            total: totalFilesCount,
            total_capped: false,
          },
        };
      }

      if (depthParam === "1" && !searchFilter) {
        const immediateChildren = allEntries.filter((entry) => {
          const slashIdx = entry.path.lastIndexOf("/");
          const parent = slashIdx === -1 ? "" : entry.path.slice(0, slashIdx);
          return parent === targetDir;
        });
        return {
          status: 200,
          data: {
            files: immediateChildren,
            total: totalFilesCount,
            total_capped: false,
          },
        };
      }

      const filtered = searchFilter
        ? allEntries.filter((e) => e.path.toLowerCase().includes(searchFilter))
        : allEntries;
      return {
        status: 200,
        data: {
          files: filtered,
          total: totalFilesCount,
          total_capped: false,
        },
      };
    }

    if (subAction === "download" && method === "GET") {
      const reqPath = (searchParams.get("path") || "").replace(/^\/+/, "");
      const rawDownload = searchParams.get("raw") === "1";
      let absTarget: string;
      try {
        absTarget = resolvePhysicalPath(reqPath);
        await assertNoSymlinkChain(projectPath, absTarget);
      } catch (err) {
        if (err instanceof SymlinkEscapeError) {
          return { status: 422, data: { detail: err.message } };
        }
        throw err;
      }
      if (!fsSync.existsSync(absTarget)) {
        return { status: 404, data: { detail: `File not found: ${reqPath}` } };
      }
      const stat = await fs.lstat(absTarget);
      if (stat.isDirectory()) {
        const allUnder = (
          await scanVirtualTree(mount.rootDir, { includeHidden: true, includeGitignored: false })
        ).filter((e) => !e.is_folder && (e.path === reqPath || e.path.startsWith(`${reqPath}/`)));
        const bundleObj: Record<string, string> = {};
        for (const f of allUnder.slice(0, 100)) {
          try {
            const p = resolvePhysicalPath(f.path);
            bundleObj[f.path] = await fs.readFile(p, "utf-8");
          } catch {}
        }
        const payload = JSON.stringify(bundleObj, null, 2);
        if (rawDownload) {
          return {
            status: 200,
            rawBody: payload,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Content-Disposition": `attachment; filename="${
                path.basename(reqPath) || "drive"
              }-archive.json"`,
            },
          };
        }
        return {
          status: 200,
          data: { path: reqPath, is_folder: true, files: bundleObj },
        };
      }

      const ext = path.extname(absTarget).toLowerCase();
      const mimeType = MIME_BY_EXT[ext] || "application/octet-stream";
      const buf = await fs.readFile(absTarget);

      if (rawDownload) {
        return {
          status: 200,
          rawBody: new Uint8Array(buf),
          headers: {
            "Content-Type": mimeType,
            "Content-Disposition": `attachment; filename="${path.basename(absTarget)}"`,
          },
        };
      }

      const isBinary = Boolean(BINARY_EXTS[ext]);
      return {
        status: 200,
        data: {
          path: reqPath,
          name: path.basename(absTarget),
          size: stat.size,
          mtime: Math.floor(stat.mtimeMs),
          mimeType,
          isBinary,
          content: isBinary ? undefined : buf.toString("utf-8"),
          base64: isBinary ? buf.toString("base64") : undefined,
        },
      };
    }

    if (!subAction && method === "PUT") {
      const reqPath = String(searchParams.get("path") || reqBody.path || "").replace(/^\/+/, "");
      if (!reqPath) {
        return { status: 400, data: { detail: "Missing file path" } };
      }
      const putAclDenied = enforceActorVaultAcl(reqPath);
      if (putAclDenied) return putAclDenied;
      let absTarget: string;
      try {
        absTarget = resolvePhysicalPath(reqPath);
        await assertNoSymlinkChain(projectPath, absTarget);
        await fs.mkdir(path.dirname(absTarget), { recursive: true });
        await assertNoSymlinkChain(projectPath, absTarget);
      } catch (err) {
        if (err instanceof SymlinkEscapeError) {
          return { status: 422, data: { detail: err.message } };
        }
        throw err;
      }
      const content = typeof reqBody.content === "string" ? reqBody.content : "";
      const encoding = reqBody.encoding === "base64" ? "base64" : "utf-8";
      if (encoding === "base64") {
        await fs.writeFile(absTarget, Buffer.from(content, "base64"));
      } else {
        await fs.writeFile(absTarget, content, "utf-8");
      }
      const stat = await fs.stat(absTarget);
      return {
        status: 200,
        data: {
          file: {
            path: reqPath,
            name: path.basename(absTarget),
            is_folder: false,
            size: stat.size,
            mtime: Math.floor(stat.mtimeMs),
            origin: reqPath.startsWith("agent-files/") ? "agent" : "session",
          },
        },
      };
    }

    if (subAction === "folder" && method === "POST") {
      const reqPath = String(reqBody.path || searchParams.get("path") || "").replace(
        /^\/+|\/+$/g,
        ""
      );
      if (!reqPath) {
        return { status: 400, data: { detail: "Missing folder path" } };
      }
      const folderAclDenied = enforceActorVaultAcl(`${reqPath}/`);
      if (folderAclDenied) return folderAclDenied;
      let absTarget: string;
      try {
        absTarget = resolvePhysicalPath(reqPath);
        await assertNoSymlinkChain(projectPath, absTarget);
        await fs.mkdir(absTarget, { recursive: true });
      } catch (err) {
        if (err instanceof SymlinkEscapeError) {
          return { status: 422, data: { detail: err.message } };
        }
        throw err;
      }
      const stat = await fs.lstat(absTarget);
      return {
        status: 200,
        data: {
          folder: {
            path: reqPath,
            name: path.basename(absTarget),
            is_folder: true,
            size: 0,
            item_count: 0,
            mtime: Math.floor(stat.mtimeMs),
            origin: reqPath.startsWith("agent-files") ? "agent" : "session",
          },
        },
      };
    }

    if (subAction === "upload" && method === "POST") {
      const destFolder = String(
        reqBody.folder || searchParams.get("folder") || searchParams.get("path") || ""
      ).replace(/^\/+|\/+$/g, "");
      const items = Array.isArray(reqBody.files) ? reqBody.files : [];
      const uploaded: MountFileEntry[] = [];

      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const relName = String(rec.relativePath || rec.name || "").replace(/^\/+/, "");
        if (!relName) continue;
        const targetRel = destFolder ? `${destFolder}/${relName}` : relName;
        const uploadAclDenied = enforceActorVaultAcl(targetRel);
        if (uploadAclDenied) return uploadAclDenied;
        let absTarget: string;
        try {
          absTarget = resolvePhysicalPath(targetRel);
          await assertNoSymlinkChain(projectPath, absTarget);
          await fs.mkdir(path.dirname(absTarget), { recursive: true });
          await assertNoSymlinkChain(projectPath, absTarget);
        } catch (err) {
          if (err instanceof SymlinkEscapeError) {
            return { status: 422, data: { detail: err.message } };
          }
          throw err;
        }
        const rawContent = typeof rec.content === "string" ? rec.content : "";
        if (rec.encoding === "base64") {
          await fs.writeFile(absTarget, Buffer.from(rawContent, "base64"));
        } else {
          await fs.writeFile(absTarget, rawContent, "utf-8");
        }
        const stat = await fs.stat(absTarget);
        uploaded.push({
          path: targetRel,
          name: path.basename(absTarget),
          is_folder: false,
          size: stat.size,
          mtime: Math.floor(stat.mtimeMs),
          origin: targetRel.startsWith("agent-files/") ? "agent" : "session",
        });
      }
      return {
        status: 200,
        data: {
          uploaded,
          count: uploaded.length,
        },
      };
    }

    if (subAction === "rename" && method === "POST") {
      const fromPath = String(reqBody.fromPath || reqBody.path || "").replace(/^\/+|\/+$/g, "");
      const toPath = String(reqBody.toPath || "").replace(/^\/+|\/+$/g, "");
      if (!fromPath || !toPath) {
        return { status: 400, data: { detail: "Missing fromPath or toPath" } };
      }
      const renameFromDenied = enforceActorVaultAcl(fromPath);
      if (renameFromDenied) return renameFromDenied;
      const renameToDenied = enforceActorVaultAcl(toPath);
      if (renameToDenied) return renameToDenied;
      let absFrom: string;
      let absTo: string;
      try {
        absFrom = resolvePhysicalPath(fromPath);
        absTo = resolvePhysicalPath(toPath);
        await assertNoSymlinkChain(projectPath, absFrom);
        await assertNoSymlinkChain(projectPath, absTo);
      } catch (err) {
        if (err instanceof SymlinkEscapeError) {
          return { status: 422, data: { detail: err.message } };
        }
        throw err;
      }
      if (!fsSync.existsSync(absFrom)) {
        return { status: 404, data: { detail: `Source path not found: ${fromPath}` } };
      }
      await fs.mkdir(path.dirname(absTo), { recursive: true });
      await assertNoSymlinkChain(projectPath, absTo);
      await fs.rename(absFrom, absTo);
      return {
        status: 200,
        data: {
          fromPath,
          path: toPath,
          name: path.basename(absTo),
        },
      };
    }

    if (!subAction && method === "DELETE") {
      const reqPath = String(searchParams.get("path") || reqBody.path || "").replace(
        /^\/+|\/+$/g,
        ""
      );
      if (!reqPath) {
        return { status: 400, data: { detail: "Missing path to delete" } };
      }
      const delAclDenied = enforceActorVaultAcl(reqPath);
      if (delAclDenied) return delAclDenied;
      let absTarget: string;
      try {
        absTarget = resolvePhysicalPath(reqPath);
        await assertNoSymlinkChain(projectPath, absTarget);
      } catch (err) {
        if (err instanceof SymlinkEscapeError) {
          return { status: 422, data: { detail: err.message } };
        }
        throw err;
      }
      if (fsSync.existsSync(absTarget)) {
        await fs.rm(absTarget, { recursive: true, force: true });
      }
      return {
        status: 200,
        data: { deleted: true, path: reqPath },
      };
    }
  }

  return { status: 404, data: { detail: `Unhandled Mounts route: ${method} ${subPath}` } };
}
