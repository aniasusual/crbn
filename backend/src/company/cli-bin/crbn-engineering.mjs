import * as fs from "node:fs";
import { spawnSync } from "node:child_process";

const cfg = JSON.parse(process.env.CRBN_CLI_CONFIG_JSON || "{}");
const rawArgv = process.argv.slice(2);
const argv = rawArgv[0] === "--" ? rawArgv.slice(1) : rawArgv;

const prompt = argv[0] || "";
const taskId = argv[1] || "";

if (prompt === "--help" || prompt === "-h" || prompt === "help") {
  console.log('Usage: crbn-engineering "<coding task prompt>" [optional_blackboard_task_uuid]');
  process.exit(0);
}
if (!prompt) {
  process.stderr.write(
    'Usage: crbn-engineering "<coding task prompt>" [optional_blackboard_task_uuid]\n'
  );
  process.exit(1);
}

const port = String(process.env.CRBN_BACKEND_PORT || cfg.port || "8000");
const proj = String(cfg.projectEncoded || "");

let runtimeRole = (process.env.CRBN_AGENT_ROLE || "").trim().toLowerCase();
if (!runtimeRole) {
  for (const candidate of ["AGENTS.md", "CLAUDE.md"]) {
    try {
      if (fs.existsSync(candidate)) {
        const raw = fs.readFileSync(candidate, "utf8");
        const m = raw.match(/<!--\s*CRBN_AGENT_IDENTITY:\s*(\{[^\n]*?\})\s*-->/);
        if (m && m[1]) {
          const parsed = JSON.parse(m[1]);
          if (parsed && typeof parsed.role === "string") {
            runtimeRole = parsed.role.trim().toLowerCase();
          }
          break;
        }
      }
    } catch {}
  }
}

const allowedEngRoles = { ops: true, product: true, growth: true, support: true, qa: true };
if (runtimeRole && !allowedEngRoles[runtimeRole]) {
  process.stderr.write(
    `Error: role ${runtimeRole} is not authorized to dispatch live Engineering tasks directly; create or update a Blackboard task instead.\n`
  );
  process.exit(1);
}

const urls = [
  `http://127.0.0.1:${port}/api/projects/${proj}/company/dispatch-engineering`,
  `http://host.docker.internal:${port}/api/projects/${proj}/company/dispatch-engineering`,
];

const proxyToken = process.env.CRBN_LOCAL_PROXY_TOKEN || cfg.embeddedToken || "";
let lastErr = "unreachable";
for (const url of urls) {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${proxyToken}`,
        ...(runtimeRole ? { "x-crbn-agent-role": runtimeRole } : {}),
      },
      body: JSON.stringify({ prompt, ...(taskId ? { taskId } : {}) }),
      signal: AbortSignal.timeout(2500),
    });
    const text = await res.text();
    if (res.ok) {
      process.stdout.write(`${text}\n`);
      process.exit(0);
    }
    lastErr = `HTTP ${res.status}: ${text}`;
  } catch (e) {
    lastErr = e && e.message ? e.message : String(e);
  }
}

// Cloud NAT-safe fallback: create or assign a Blackboard task for local Engineering SSE pickup
const bbCandidates = [".80degrees/tools/bin/blackboard", ".tools/bin/blackboard"];
const bbPath = bbCandidates.find((p) => fs.existsSync(p)) || "blackboard";
const title = prompt.slice(0, 90).replace(/\s+/g, " ").trim();
const args = taskId
  ? ["task-update", taskId, "in_progress", "", "engineering"]
  : ["task-create", title || "Engineering Task", prompt, "high", "", "engineering"];
const bbRes = spawnSync(bbPath, args, { encoding: "utf8", timeout: 8000 });
if (bbRes.status === 0) {
  process.stdout.write(
    `${JSON.stringify({
      dispatched: true,
      queued: true,
      transport: "blackboard_sse",
      output: (bbRes.stdout || "").trim(),
    })}\n`
  );
  process.exit(0);
}

process.stderr.write(`Failed to dispatch to Engineering runtime: ${lastErr}\n`);
process.exit(1);
