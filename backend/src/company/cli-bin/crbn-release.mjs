import * as fs from "node:fs";
import { spawnSync } from "node:child_process";

const cfg = JSON.parse(process.env.CRBN_CLI_CONFIG_JSON || "{}");
const rawArgv = process.argv.slice(2);
const argv = rawArgv[0] === "--" ? rawArgv.slice(1) : rawArgv;

const port = String(process.env.CRBN_BACKEND_PORT || cfg.port || "8000");
const proj = String(cfg.projectEncoded || "");
const subcmd = argv[0] || "context";

if (
  subcmd === "--help" ||
  subcmd === "-h" ||
  subcmd === "help" ||
  argv.some((a) => a === "--help" || a === "-h")
) {
  console.log(
    "Usage: crbn-release [context]\nReturns release_state watermark, local git tags, unreleased git log, and GitHub release metadata as JSON."
  );
  process.exit(0);
}

const rtRole = (process.env.CRBN_AGENT_ROLE || "").trim().toLowerCase();
const allowedRoles = {
  ops: 1,
  changelog: 1,
  growth: 1,
  founder: 1,
  human: 1,
  admin: 1,
  engineering: 1,
};
if (rtRole && !allowedRoles[rtRole]) {
  process.stderr.write(`Error: role ${rtRole} is not permitted to invoke crbn-release.\n`);
  process.exit(1);
}

let releaseState = null;
const truthPath = fs.existsSync("company/PRODUCT_TRUTH.json")
  ? "company/PRODUCT_TRUTH.json"
  : fs.existsSync("PRODUCT_TRUTH.json")
  ? "PRODUCT_TRUTH.json"
  : null;
if (truthPath) {
  try {
    const truth = JSON.parse(fs.readFileSync(truthPath, "utf8"));
    releaseState = truth.release_state || null;
  } catch {}
}

let localTags = [];
let unreleasedLog = "";
if (fs.existsSync(".git")) {
  const tagRes = spawnSync("git", ["tag", "-l", "--sort=-creatordate"], { encoding: "utf8" });
  if (tagRes.status === 0 && tagRes.stdout) {
    localTags = tagRes.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 15);
  }
  const range =
    releaseState && releaseState.suggested_git_range ? releaseState.suggested_git_range : null;
  const logArgs =
    range && range !== "HEAD"
      ? ["log", "--stat", "--date=short", "--pretty=format:%h | %ad | %s%n%b", range]
      : ["log", "-n", "20", "--stat", "--date=short", "--pretty=format:%h | %ad | %s%n%b"];
  const logRes = spawnSync("git", logArgs, { encoding: "utf8", maxBuffer: 2 * 1024 * 1024 });
  if (logRes.status === 0 && logRes.stdout) {
    unreleasedLog = logRes.stdout.trim().slice(0, 30000);
  }
}

let github = {
  connected: false,
  github_repo: null,
  github_url: null,
  latest_releases: [],
  recent_merged_prs: [],
};
const proxyToken = process.env.CRBN_LOCAL_PROXY_TOKEN || cfg.embeddedToken || "";
for (const base of [`http://127.0.0.1:${port}`, `http://host.docker.internal:${port}`]) {
  try {
    const res = await fetch(`${base}/api/projects/${proj}/company/releases`, {
      headers: {
        Authorization: `Bearer ${proxyToken}`,
        ...(rtRole ? { "x-crbn-agent-role": rtRole } : {}),
      },
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const data = await res.json();
      if (data && data.github) github = data.github;
      if (!releaseState && data && data.release_state) releaseState = data.release_state;
      break;
    }
  } catch {}
}

process.stdout.write(
  `${JSON.stringify(
    {
      command: subcmd,
      release_state: releaseState,
      local_tags: localTags,
      unreleased_git_log: unreleasedLog,
      github,
    },
    null,
    2
  )}\n`
);
