import * as fs from "node:fs";

const cfg = JSON.parse(process.env.CRBN_CLI_CONFIG_JSON || "{}");
const rawArgv = process.argv.slice(2);
const argv = rawArgv[0] === "--" ? rawArgv.slice(1) : rawArgv;
const [cmd = "briefing", ...args] = argv;

if (
  cmd === "--help" ||
  cmd === "-h" ||
  cmd === "help" ||
  args[0] === "--help" ||
  args[0] === "-h"
) {
  console.log(
    [
      "Usage: blackboard <command> [args...]",
      "  blackboard briefing",
      "  blackboard agents",
      "  blackboard tasks [backlog|in_progress|review|done|blocked]",
      '  blackboard task-create "<title>" "<description>" [low|medium|high|urgent] [dep_uuid_csv] [assignee_role_or_uuid]',
      "  blackboard task-update <task_id> <backlog|in_progress|review|done|blocked> [commit_hash] [assignee]",
      "  blackboard artifacts [type]",
      '  blackboard artifact-create <bug_reproduction|live_url|launch_kit|research|git_milestone|generic> "<title>" <json_data> [task_id]',
      "  blackboard approvals [pending|approved|rejected]",
      "  blackboard approval-request <publish_post|launch_ad_campaign|send_campaign|send_proposal|publish_release> <json_payload> [task_id]",
      "  blackboard event-emit <topic> <json_payload>",
    ].join("\n")
  );
  process.exit(0);
}

const projId = String(cfg.projId || "");
const authHeader = process.env.CRBN_AGENTA_AUTH_HEADER || cfg.embeddedAuthHeader || "";
const crbnProxyToken = process.env.CRBN_LOCAL_PROXY_TOKEN || cfg.embeddedProxyToken || "";
const projectName = String(cfg.projectName || "");
const hostPort = String(process.env.CRBN_BACKEND_PORT || cfg.port || "8000");

let selfRole = (process.env.CRBN_AGENT_ROLE || "").trim();
let selfAgentId = (process.env.CRBN_AGENT_WORKFLOW_ID || "").trim();
let selfAgentName = (process.env.CRBN_AGENT_NAME || "").trim();
if (!selfRole || !selfAgentId || !selfAgentName) {
  for (const candidate of ["AGENTS.md", "CLAUDE.md"]) {
    try {
      if (fs.existsSync(candidate)) {
        const raw = fs.readFileSync(candidate, "utf8");
        const m = raw.match(/<!--\s*CRBN_AGENT_IDENTITY:\s*(\{[^\n]*?\})\s*-->/);
        if (m && m[1]) {
          const parsed = JSON.parse(m[1]);
          if (parsed && typeof parsed === "object") {
            if (!selfRole && typeof parsed.role === "string" && parsed.role.trim()) {
              selfRole = parsed.role.trim();
            }
            if (
              !selfAgentId &&
              typeof parsed.workflowId === "string" &&
              parsed.workflowId.trim()
            ) {
              selfAgentId = parsed.workflowId.trim();
            }
            if (!selfAgentName && typeof parsed.name === "string" && parsed.name.trim()) {
              selfAgentName = parsed.name.trim();
            }
            break;
          }
        }
      }
    } catch {}
  }
}
if (!selfRole) selfRole = String(cfg.selfRole || "");
if (!selfAgentId) selfAgentId = String(cfg.selfAgentId || "");
if (!selfAgentName) selfAgentName = String(cfg.selfAgentName || "");

const fallbackRoleMap = cfg.roleUuidMap || {};
const roleAliases = cfg.roleAliases || {};
const localEngUuid = String(cfg.localEngUuid || "00000000-0000-4000-8000-000000000e01");
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const candidates = [
  `http://127.0.0.1:${hostPort}/api/projects/${encodeURIComponent(projectName)}/company/blackboard`,
  `http://host.docker.internal:${hostPort}/api/projects/${encodeURIComponent(projectName)}/company/blackboard`,
  "http://api:8000/api/blackboard",
  "http://localhost/api/blackboard",
];

const apiBases = ["http://api:8000/api", "http://localhost/api"];

async function request(reqPath, method = "GET", body = undefined) {
  const sep = reqPath.includes("?") ? "&" : "?";
  const fullPath = `${reqPath}${sep}project_id=${encodeURIComponent(projId)}`;
  let lastErr;
  for (const base of candidates) {
    try {
      const isCrbnProxy = base.includes("/company/blackboard");
      const res = await fetch(base + fullPath, {
        method,
        headers: {
          Authorization: isCrbnProxy ? `Bearer ${crbnProxyToken}` : authHeader,
          "Content-Type": "application/json",
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        return await res.json();
      }
      lastErr = new Error(`HTTP ${res.status}: ${await res.text()}`);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("Blackboard unreachable");
}

function initialsOf(name) {
  const words = String(name || "")
    .replace(/[^a-zA-Z0-9\s_-]/g, " ")
    .split(/[\s_-]+/)
    .filter((w) => w && !["and", "of", "the", "for", "to"].includes(w.toLowerCase()));
  if (words.length >= 2) {
    return words
      .slice(0, 3)
      .map((w) => w[0].toUpperCase())
      .join("");
  }
  return String(name || "")
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 3)
    .toUpperCase() || "AG";
}

async function fetchLiveWorkflows() {
  for (const base of apiBases) {
    try {
      const res = await fetch(`${base}/workflows/query?project_id=${encodeURIComponent(projId)}`, {
        method: "POST",
        headers: {
          Authorization: authHeader,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          workflow: { flags: { is_application: true, is_evaluator: false, is_snippet: false } },
          flags: { is_application: true, is_evaluator: false },
        }),
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.workflows)) {
          return data.workflows.filter((w) => {
            if (!w || !w.id) return false;
            if (w.flags && (w.flags.is_evaluator === true || w.flags.is_snippet === true)) {
              return false;
            }
            const n = String(w.name || "").toLowerCase().trim();
            return n !== "exact match" && n !== "contains json" && n !== "quality rating";
          });
        }
      }
    } catch {}
  }
  return null;
}

async function fetchLatestSessionId() {
  const envSess = process.env.AGENTA_SESSION_ID || process.env.SESSION_ID;
  if (envSess && typeof envSess === "string" && envSess.trim()) {
    return envSess.trim();
  }
  if (!selfAgentId || !uuidRe.test(selfAgentId)) return undefined;
  for (const base of apiBases) {
    try {
      const res = await fetch(`${base}/sessions/query?project_id=${encodeURIComponent(projId)}`, {
        method: "POST",
        headers: {
          Authorization: authHeader,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          turn_references: [{ key: "workflow", id: selfAgentId }],
          include_ended: true,
          windowing: { limit: 1, order: "descending" },
        }),
        signal: AbortSignal.timeout(2500),
      });
      if (res.ok) {
        const data = await res.json();
        const first = Array.isArray(data.sessions) ? data.sessions[0] : undefined;
        if (first && first.session_id) return String(first.session_id);
      }
    } catch {}
  }
  return undefined;
}

async function resolveAssignee(raw) {
  if (!raw || typeof raw !== "string") return undefined;
  const clean = raw.trim();
  if (!clean) return undefined;
  const lower = clean.toLowerCase();
  if (roleAliases[lower] === "engineering" || lower === localEngUuid) {
    return localEngUuid;
  }
  const liveWfs = await fetchLiveWorkflows();
  if (Array.isArray(liveWfs) && liveWfs.length > 0) {
    if (uuidRe.test(lower)) {
      const exactWf = liveWfs.find((w) => String(w.id || "").toLowerCase() === lower);
      if (exactWf) return exactWf.id;
    }
    const aliasTarget = roleAliases[lower] || lower;
    for (const wf of liveWfs) {
      const wfId = String(wf.id || "");
      const wfName = String(wf.name || "").toLowerCase().trim();
      const wfSlug = String(wf.slug || "").toLowerCase().trim();
      const originKey = String(
        (wf.meta && wf.meta._ag && wf.meta._ag.template_origin && wf.meta._ag.template_origin.key) ||
          ""
      )
        .toLowerCase()
        .trim();
      const init = initialsOf(wf.name || wf.slug).toLowerCase();
      const targetTpl = roleAliases[aliasTarget] ? aliasTarget : lower;
      if (
        wfName === lower ||
        wfSlug === lower ||
        wfSlug.startsWith(`${lower}-`) ||
        wfSlug.startsWith(`${targetTpl}-`) ||
        originKey === lower ||
        originKey ===
          (targetTpl === "ops"
            ? "weekly-report"
            : targetTpl === "changelog"
            ? "changelog-writer"
            : targetTpl === "qa"
            ? "pr-reviewer"
            : targetTpl === "growth"
            ? "seo-content-agent"
            : targetTpl === "copywriter"
            ? "content-repurposer"
            : targetTpl === "sales"
            ? "outbound-prospecting"
            : targetTpl === "support"
            ? "support-reply-drafter"
            : "") ||
        init === lower ||
        wfName.includes(lower)
      ) {
        return wfId;
      }
    }
    return undefined;
  }
  if (fallbackRoleMap[lower]) return fallbackRoleMap[lower];
  const alias = roleAliases[lower];
  if (alias && fallbackRoleMap[alias]) return fallbackRoleMap[alias];
  if (uuidRe.test(lower)) return lower;
  return undefined;
}

function looksLikeDepsCsv(val) {
  if (!val || typeof val !== "string") return false;
  const parts = val
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 && parts.every((p) => uuidRe.test(p));
}

try {
  let out;
  if (!selfAgentId && selfRole) {
    const resolvedSelf = await resolveAssignee(selfRole);
    if (resolvedSelf && resolvedSelf !== localEngUuid) {
      selfAgentId = resolvedSelf;
    }
  }
  if (!selfAgentName && selfAgentId && uuidRe.test(selfAgentId)) {
    const liveWfsForSelf = await fetchLiveWorkflows();
    const matchedSelf = Array.isArray(liveWfsForSelf)
      ? liveWfsForSelf.find((w) => String(w.id || "").toLowerCase() === selfAgentId.toLowerCase())
      : null;
    if (matchedSelf && matchedSelf.name) {
      selfAgentName = String(matchedSelf.name);
    }
  }

  if (cmd === "briefing") {
    out = await request("/briefing");
  } else if (cmd === "agents" || cmd === "roster") {
    const liveWfs = await fetchLiveWorkflows();
    const list = Array.isArray(liveWfs)
      ? liveWfs.map((w) => ({
          id: w.id,
          name: w.name || w.slug,
          slug: w.slug,
          initials: initialsOf(w.name || w.slug),
          description: w.description || "",
        }))
      : [];
    list.push({
      id: localEngUuid,
      name: "Engineering Agent",
      slug: "engineering",
      initials: "ENG",
      description: "80degrees Coding Agent",
    });
    out = { count: list.length, agents: list };
  } else if (cmd === "tasks" || cmd === "task-list") {
    const status = args[0] ? `?status=${encodeURIComponent(args[0])}` : "";
    out = await request(`/tasks${status}`);
  } else if (cmd === "task-create") {
    const [title, description = "", priority = "medium", arg4 = "", arg5 = ""] = args;
    if (!title) {
      throw new Error(
        "Usage: blackboard task-create <title> [description] [priority] [deps_csv] [assignee]"
      );
    }
    let depsCsv = "";
    let assigneeRaw = "";
    if (arg5) {
      depsCsv = arg4;
      assigneeRaw = arg5;
    } else if (arg4) {
      if (looksLikeDepsCsv(arg4)) {
        depsCsv = arg4;
      } else {
        assigneeRaw = arg4;
      }
    }
    const dependencies = depsCsv
      ? depsCsv
          .split(",")
          .map((s) => s.trim())
          .filter((p) => uuidRe.test(p))
      : [];
    const assigneeUuid = assigneeRaw
      ? await resolveAssignee(assigneeRaw)
      : selfAgentId && uuidRe.test(selfAgentId)
      ? selfAgentId
      : undefined;
    const autoInProgress =
      dependencies.length === 0 && Boolean(assigneeUuid && assigneeUuid !== localEngUuid);
    out = await request("/tasks", "POST", {
      title,
      description,
      priority,
      dependencies,
      ...(autoInProgress ? { status: "in_progress" } : {}),
      ...(assigneeUuid ? { assignee_agent_id: assigneeUuid } : {}),
      ...(assigneeRaw
        ? { assignee_role: assigneeRaw }
        : selfRole
        ? { assignee_role: selfRole }
        : {}),
    });
  } else if (cmd === "task-update") {
    const [taskId, rawStatus, commitHash, assigneeArg] = args;
    if (!taskId || !rawStatus) {
      throw new Error(
        "Usage: blackboard task-update <task_id> <backlog|in_progress|review|done|blocked> [commit_hash] [assignee]"
      );
    }
    const statusNorm =
      { todo: "backlog", open: "backlog", pending: "backlog", completed: "done", complete: "done" }[
        String(rawStatus).toLowerCase()
      ] || String(rawStatus).toLowerCase();
    const assigneeUuid = assigneeArg ? await resolveAssignee(assigneeArg) : undefined;
    out = await request(`/tasks/${encodeURIComponent(taskId)}`, "PATCH", {
      status: statusNorm,
      ...(commitHash ? { commit_hash: commitHash } : {}),
      ...(assigneeUuid ? { assignee_agent_id: assigneeUuid } : {}),
    });
  } else if (cmd === "artifacts" || cmd === "artifact-list") {
    const type = args[0] ? `?type=${encodeURIComponent(args[0])}` : "";
    out = await request(`/artifacts${type}`);
  } else if (cmd === "artifact-create") {
    const [rawType = "generic", title = "Artifact", rawJson = "{}", taskId] = args;
    const cleanType = String(rawType || "generic").trim().toLowerCase() || "generic";
    const isCanonical = Boolean(
      {
        bug_reproduction: 1,
        live_url: 1,
        launch_kit: 1,
        research: 1,
        git_milestone: 1,
        generic: 1,
      }[cleanType]
    );
    const wireType = isCanonical ? cleanType : "generic";
    let data = {};
    try {
      data = JSON.parse(rawJson);
    } catch {
      data = { content: rawJson };
    }
    if (data && typeof data === "object" && !Array.isArray(data)) {
      if (!isCanonical && !data.artifact_kind) data.artifact_kind = cleanType;
      if (selfRole && !data.agent_role) data.agent_role = selfRole;
      if (selfAgentName && !data.agent_name) data.agent_name = selfAgentName;
      if (!data.session_id) {
        const sid = await fetchLatestSessionId();
        if (sid) data.session_id = sid;
      }
    }
    out = await request("/artifacts", "POST", {
      type: wireType,
      title,
      data,
      ...(selfAgentId && uuidRe.test(selfAgentId) ? { agent_id: selfAgentId } : {}),
      ...(taskId && uuidRe.test(taskId) ? { task_id: taskId } : {}),
    });
  } else if (cmd === "approvals" || cmd === "approval-list") {
    const status = args[0] ? `?status=${encodeURIComponent(args[0])}` : "";
    out = await request(`/approvals${status}`);
  } else if (cmd === "approval-request") {
    const [actionType, rawPayload = "{}", taskId] = args;
    if (!actionType) {
      throw new Error("Usage: blackboard approval-request <action_type> <json_payload> [task_id]");
    }
    let payload = {};
    try {
      payload = JSON.parse(rawPayload);
    } catch {
      payload = { summary: rawPayload };
    }
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      if (selfRole && !payload.agent_role) payload.agent_role = selfRole;
      if (selfAgentName && !payload.agent_name) payload.agent_name = selfAgentName;
      if (!payload.session_id) {
        const sid = await fetchLatestSessionId();
        if (sid) payload.session_id = sid;
      }
    }
    out = await request("/approvals", "POST", {
      action_type: actionType,
      payload,
      ...(selfAgentId && uuidRe.test(selfAgentId) ? { agent_id: selfAgentId } : {}),
      ...(taskId && uuidRe.test(taskId) ? { task_id: taskId } : {}),
    });
  } else if (cmd === "event-emit") {
    const [topic, rawPayload = "{}", rawHop = "0", correlationId = ""] = args;
    if (!topic) {
      throw new Error("Usage: blackboard event-emit <topic> <json> [hop_count] [correlation_id]");
    }
    let payload = {};
    try {
      payload = JSON.parse(rawPayload);
    } catch {
      payload = { message: rawPayload };
    }
    const hosts = [`http://127.0.0.1:${hostPort}`, `http://host.docker.internal:${hostPort}`];
    let emitted = null;
    for (const base of hosts) {
      try {
        const r = await fetch(
          `${base}/api/projects/${encodeURIComponent(projectName)}/company/events`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${crbnProxyToken}`,
            },
            body: JSON.stringify({
              topic,
              producer: selfRole || "agent",
              payload,
              hop_count: Number(rawHop) || 0,
              ...(correlationId ? { correlation_id: correlationId } : {}),
            }),
            signal: AbortSignal.timeout(5000),
          }
        );
        if (r.ok) {
          emitted = await r.json();
          break;
        }
      } catch {}
    }
    out = emitted || { queued: false, error: "Could not reach company event router" };
  } else {
    throw new Error(
      `Unknown command: ${cmd}. Valid commands: briefing, agents, tasks, task-create, task-update, artifacts, artifact-create, approvals, approval-request, event-emit`
    );
  }
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
} catch (err) {
  process.stderr.write(`[blackboard] ${err && err.message ? err.message : String(err)}\n`);
  process.exit(1);
}
