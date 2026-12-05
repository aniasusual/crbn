const cfg = JSON.parse(process.env.CRBN_CLI_CONFIG_JSON || "{}");
const rawArgv = process.argv.slice(2);
const argv = rawArgv[0] === "--" ? rawArgv.slice(1) : rawArgv;

const port = String(process.env.CRBN_BACKEND_PORT || cfg.port || "8000");
const proj = String(cfg.projectEncoded || "");

const action = (argv[0] || "list").toLowerCase();
if (
  action === "--help" ||
  action === "-h" ||
  action === "help" ||
  argv[1] === "--help" ||
  argv[1] === "-h"
) {
  console.log(
    'Usage:\n  crbn-leads list [stage]\n  crbn-leads discover "<icp query>"\n  crbn-leads enrich <domain>\n  crbn-leads upsert <json>\n  crbn-leads sync-crm'
  );
  process.exit(0);
}

const rtRole = (process.env.CRBN_AGENT_ROLE || "").trim().toLowerCase();
const allowedRoles = { growth: 1, sales: 1, founder: 1, human: 1, admin: 1, engineering: 1 };
if (rtRole && !allowedRoles[rtRole]) {
  process.stderr.write(`Error: role ${rtRole} is not permitted to invoke crbn-leads.\n`);
  process.exit(1);
}

const arg1 = argv[1] || "";
const payload = { action };
if (action === "discover") {
  payload.query = argv.slice(1).join(" ");
} else if (action === "enrich") {
  payload.target = arg1;
} else if (action === "upsert") {
  try {
    const parsed = JSON.parse(arg1 || "{}");
    if (Array.isArray(parsed)) payload.leads = parsed;
    else payload.lead = parsed;
  } catch {
    payload.lead = { company: arg1 };
  }
} else if (action === "list" && arg1) {
  payload.stage = arg1;
}

const hosts = [`http://127.0.0.1:${port}`, `http://host.docker.internal:${port}`];
const proxyToken = process.env.CRBN_LOCAL_PROXY_TOKEN || cfg.embeddedToken || "";
let lastErr = "CRBN leads service unreachable";
for (const base of hosts) {
  try {
    const res = await fetch(`${base}/api/projects/${proj}/company/leads`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${proxyToken}`,
        ...(rtRole ? { "x-crbn-agent-role": rtRole } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(25000),
    });
    const text = await res.text();
    if (res.ok) {
      process.stdout.write(`${text}\n`);
      process.exit(0);
    }
    if (res.status >= 400 && res.status !== 404) {
      process.stderr.write(`crbn-leads (${action}) HTTP ${res.status}: ${text}\n`);
      process.exit(1);
    }
    lastErr = `HTTP ${res.status}: ${text}`;
  } catch (err) {
    lastErr = err instanceof Error ? err.message : String(err);
  }
}

process.stderr.write(`crbn-leads (${action}) failed: ${lastErr}\n`);
process.exit(1);
