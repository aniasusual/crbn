import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

const cfg = JSON.parse(process.env.CRBN_CLI_CONFIG_JSON || "{}");
const rawArgv = process.argv.slice(2);
const argv = rawArgv[0] === "--" ? rawArgv.slice(1) : rawArgv;

const port = String(process.env.CRBN_BACKEND_PORT || cfg.port || "8000");
const proj = String(cfg.projectEncoded || "");

let rtRole = (process.env.CRBN_AGENT_ROLE || "").trim().toLowerCase();
if (!rtRole) {
  for (const candidate of ["AGENTS.md", "CLAUDE.md"]) {
    try {
      if (fs.existsSync(candidate)) {
        const raw = fs.readFileSync(candidate, "utf8");
        const m = raw.match(/<!--\s*CRBN_AGENT_IDENTITY:\s*(\{[^\n]*?\})\s*-->/);
        if (m && m[1]) {
          const parsed = JSON.parse(m[1]);
          if (parsed && typeof parsed.role === "string") rtRole = parsed.role.trim().toLowerCase();
          break;
        }
      }
    } catch {}
  }
}

const rawOp = (argv[0] || "").trim();
const op = (rawOp && !rawOp.startsWith("-") ? rawOp : "screenshot").toLowerCase();
const usageLines = [
  "Usage: .tools/bin/crbn-demo <inspect|screenshot|record|check-preview> --route <path> [--aspect 16:9|9:16] [--hook <text>] [--cta <text>] [--steps <json>] [--captions <json>] [--voiceover <mp3>] [--out <company/artifacts/growth/...>]",
  "  .tools/bin/crbn-demo inspect --route /",
  "  .tools/bin/crbn-demo screenshot --route / [--aspect 16:9|9:16] --out company/artifacts/growth/shot.png",
  '  .tools/bin/crbn-demo record --route / --aspect 16:9 [--hook "..."] [--cta "..."] [--steps \'[{"action":"click|fill|scroll|wait|navigate","selector":"...","text":"...","value":"...","ms":1500,"y":400}]\'] [--captions \'[{"startSec":0,"endSec":3,"text":"..."}]\'] [--voiceover company/artifacts/growth/vo.mp3] --out company/artifacts/growth/demo-16x9.mp4',
  "  .tools/bin/crbn-demo check-preview",
].join("\n");

if (op === "help" || argv.some((a) => a === "--help" || a === "-h")) {
  console.log(usageLines);
  process.exit(0);
}

const allowedRoles = {
  growth: 1,
  qa: 1,
  creative: 1,
  founder: 1,
  human: 1,
  admin: 1,
  engineering: 1,
};
if (rtRole && !allowedRoles[rtRole]) {
  process.stderr.write(`Error: role ${rtRole} is not permitted to invoke crbn-demo.\n`);
  process.exit(1);
}

const validOps = { inspect: 1, screenshot: 1, record: 1, "check-preview": 1 };
if (!validOps[op]) {
  process.stderr.write(`Unknown crbn-demo subcommand: ${rawOp}\n${usageLines}\n`);
  process.exit(1);
}

const getFlag = (name, def = "") => {
  const idx = argv.indexOf(`--${name}`);
  return idx >= 0 && argv[idx + 1] ? argv[idx + 1] : def;
};

const route = getFlag("route", "/");
const aspect = getFlag("aspect", "16:9");
const hookText = getFlag("hook", "");
const ctaText = getFlag("cta", "");
const voiceoverRelPath = getFlag("voiceover", "");
const rawSteps = getFlag("steps", "[]");
const rawCaptions = getFlag("captions", "[]");
let steps = [];
let captions = [];
try {
  steps = JSON.parse(rawSteps);
} catch {}
try {
  captions = JSON.parse(rawCaptions);
} catch {}

const defaultExt = op === "screenshot" ? ".png" : ".mp4";
const defaultPrefix = op === "screenshot" ? "screenshot-" : "demo-";
const outPath = getFlag(
  "out",
  `company/artifacts/growth/${defaultPrefix}${aspect.replace(":", "x")}${defaultExt}`
);
const truthPath = fs.existsSync("company/PRODUCT_TRUTH.json")
  ? "company/PRODUCT_TRUTH.json"
  : "PRODUCT_TRUTH.json";
const truth = fs.existsSync(truthPath) ? JSON.parse(fs.readFileSync(truthPath, "utf8")) : null;
const liveUrl =
  truth && truth.deployment && truth.deployment.status === "live" ? truth.deployment.url : null;

if (op === "check-preview") {
  console.log(
    JSON.stringify(
      {
        live_url: liveUrl,
        stage: truth?.stage || "unknown",
        screenshots: truth?.screenshots || [],
      },
      null,
      2
    )
  );
  process.exit(0);
}

const hosts = [`http://127.0.0.1:${port}`, `http://host.docker.internal:${port}`];
const proxyToken = process.env.CRBN_LOCAL_PROXY_TOKEN || cfg.embeddedToken || "";

if (op === "inspect") {
  for (const base of hosts) {
    try {
      const res = await fetch(`${base}/api/projects/${proj}/company/media/inspect`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${proxyToken}`,
          ...(rtRole ? { "x-crbn-agent-role": rtRole } : {}),
        },
        body: JSON.stringify({ route }),
        signal: AbortSignal.timeout(25000),
      });
      if (res.ok) {
        process.stdout.write(`${await res.text()}\n`);
        process.exit(0);
      }
    } catch {}
  }
  if (liveUrl && fs.existsSync("/usr/local/bin/chromium")) {
    const targetUrl =
      route === "/" ? `${liveUrl}/` : `${liveUrl}${route.startsWith("/") ? route : `/${route}`}`;
    const dump = spawnSync(
      "/usr/local/bin/chromium",
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--virtual-time-budget=2500",
        "--dump-dom",
        targetUrl,
      ],
      { encoding: "utf8", timeout: 20000 }
    );
    const html = dump.stdout || "";
    const buttons = Array.from(html.matchAll(/<button[^>]*>([^<]{1,60})<\/button>/gi))
      .map((m) => m[1].trim())
      .filter(Boolean);
    console.log(
      JSON.stringify(
        { success: true, mode: "live_container", targetUrl, route, buttons: buttons.slice(0, 25) },
        null,
        2
      )
    );
    process.exit(0);
  }
}

for (const base of hosts) {
  try {
    const res = await fetch(`${base}/api/projects/${proj}/company/media/demo`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${proxyToken}`,
        ...(rtRole ? { "x-crbn-agent-role": rtRole } : {}),
      },
      body: JSON.stringify({
        op: op === "screenshot" ? "screenshot" : "record",
        route,
        aspect,
        hookText,
        ctaText,
        steps,
        captions,
        ...(voiceoverRelPath
          ? { voiceoverRelPath: voiceoverRelPath.replace(/^agent-files\/+/, "") }
          : {}),
        outRelPath: outPath.replace(/^agent-files\/+/, ""),
      }),
      signal: AbortSignal.timeout(600000),
    });
    const text = await res.text();
    if (res.ok) {
      process.stdout.write(`${text}\n`);
      process.exit(0);
    }
    if (res.status >= 400 && res.status !== 404) {
      process.stderr.write(`crbn-demo (${op}) HTTP ${res.status}: ${text}\n`);
      process.exit(1);
    }
  } catch {}
}

if (liveUrl && fs.existsSync("/usr/local/bin/chromium")) {
  const cleanOut = outPath.replace(/^agent-files\/+/, "").replace(/^\/+/, "");
  fs.mkdirSync(path.dirname(cleanOut), { recursive: true });
  const w = aspect === "9:16" ? 1080 : 1920;
  const h = aspect === "9:16" ? 1920 : 1080;
  const targetUrl =
    route === "/" ? `${liveUrl}/` : `${liveUrl}${route.startsWith("/") ? route : `/${route}`}`;
  const pngOut = op === "screenshot" ? cleanOut : `${cleanOut}.frame.png`;
  const snap = spawnSync(
    "/usr/local/bin/chromium",
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      `--window-size=${w},${h}`,
      "--force-device-scale-factor=2",
      `--screenshot=${pngOut}`,
      "--virtual-time-budget=2500",
      targetUrl,
    ],
    { timeout: 20000 }
  );
  if (snap.status === 0 && fs.existsSync(pngOut)) {
    if (op === "screenshot") {
      console.log(
        JSON.stringify({ success: true, mode: "live_container", path: cleanOut, targetUrl })
      );
      process.exit(0);
    }
    const ff = spawnSync(
      "ffmpeg",
      [
        "-y",
        "-i",
        pngOut,
        "-vf",
        `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=#0B1120,zoompan=z=min(zoom+0.0008\\,1.08):d=150:s=${w}x${h}:fps=30`,
        "-t",
        "5",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        cleanOut,
      ],
      { timeout: 45000 }
    );
    try {
      fs.unlinkSync(pngOut);
    } catch {}
    if (ff.status === 0 && fs.existsSync(cleanOut)) {
      console.log(
        JSON.stringify({ success: true, mode: "live_container", path: cleanOut, targetUrl })
      );
      process.exit(0);
    }
  }
}

const bbBin = fs.existsSync(".80degrees/tools/bin/blackboard")
  ? ".80degrees/tools/bin/blackboard"
  : fs.existsSync(".tools/bin/blackboard")
  ? ".tools/bin/blackboard"
  : null;
if (bbBin) {
  const tag = op === "screenshot" ? "[capture_preview]" : "[record_demo]";
  const bbRes = spawnSync(
    bbBin,
    [
      "task-create",
      `${tag} ${route} (${aspect})`,
      `${tag} --route ${route} --aspect ${aspect} --out ${outPath}`,
      "high",
      "",
      "engineering",
    ],
    { encoding: "utf8", timeout: 8000 }
  );
  if (bbRes.status === 0) {
    console.log(
      JSON.stringify({
        queued: true,
        transport: "blackboard_sse",
        output: (bbRes.stdout || "").trim(),
      })
    );
    process.exit(0);
  }
}

process.stderr.write("crbn-demo: no live deployment or reachable host preview available\n");
process.exit(1);
