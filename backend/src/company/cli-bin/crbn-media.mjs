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

const rawMode = (argv[0] || "").trim();
const mode = (rawMode && !rawMode.startsWith("-") ? rawMode : "card").toLowerCase();
const usageLines = [
  "Usage: .tools/bin/crbn-media <models|ai-clip|compose|card|carousel|tts|music|bg-image> [flags]",
  "  .tools/bin/crbn-media models",
  '  .tools/bin/crbn-media ai-clip --prompt "<scene>" [--progression "<beat 2 shift>"] [--image <ref.png>] [--aspect 16:9|9:16] [--duration 5] [--model auto|veo|gemini-3-pro-image|gemini-3.1-flash-image] --out company/artifacts/growth/clips/<name>.mp4',
  '  .tools/bin/crbn-media compose --spec \'{"aspect":"16:9|9:16","transition":"cut|fade","voiceoverRelPath":"company/artifacts/growth/vo.mp3","musicRelPath":"company/artifacts/growth/music.mp3","musicVolume":0.18,"captions":[{"startSec":0,"endSec":3,"text":"..."}],"scenes":[{"kind":"live_walkthrough","clipRelPath":"company/artifacts/growth/clips/scene1.mp4","route":"/","steps":[],"durationSec":5},{"kind":"ai_clip","clipRelPath":"...","trimStartSec":0,"durationSec":4,"overlayHeadline":"..."},{"kind":"still_motion","imageRelPath":"...","durationSec":4,"overlayHeadline":"..."},{"kind":"branded_card","variant":"hook|cta","eyebrow":"...","headline":"...","subheadline":"...","ctaText":"...","durationSec":3}]}\' --out company/artifacts/growth/<name>.mp4',
  '  .tools/bin/crbn-media tts --spec \'{"text":"...","voice":"Kore|Puck|Charon|Fenrir|Aoede"}\' --out company/artifacts/growth/vo.mp3',
  '  .tools/bin/crbn-media music --prompt "<genre, mood, tempo>" --out company/artifacts/growth/music.mp3',
  '  .tools/bin/crbn-media bg-image --spec \'{"prompt":"...","aspect":"16:9|9:16|4:5|1:1"}\' --out company/artifacts/growth/scene.png',
  '  .tools/bin/crbn-media carousel --spec \'{"title":"...","includePdf":true,"slides":[{"eyebrow":"...","headline":"...","body":"...","bullets":[],"screenshotRelPath":"...","ctaText":"..."}]}\' --out company/artifacts/growth/<dir>',
  '  .tools/bin/crbn-media card --spec \'{"template":"ui_callout|before_after|og_card|thumbnail","aspect":"16:9","eyebrow":"...","headline":"...","subheadline":"...","beforePoints":[],"ctaText":"...","screenshotRelPath":"..."}\' --out company/artifacts/growth/<card.png>',
].join("\n");

if (mode === "help" || argv.some((a) => a === "--help" || a === "-h")) {
  console.log(usageLines);
  process.exit(0);
}

const allowedRoles = { growth: 1, creative: 1, founder: 1, human: 1, admin: 1, engineering: 1 };
if (rtRole && !allowedRoles[rtRole]) {
  process.stderr.write(`Error: role ${rtRole} is not permitted to invoke crbn-media.\n`);
  process.exit(1);
}

const validModes = {
  models: 1,
  "ai-clip": 1,
  compose: 1,
  card: 1,
  carousel: 1,
  tts: 1,
  music: 1,
  "bg-image": 1,
};
if (!validModes[mode]) {
  process.stderr.write(`Unknown crbn-media mode: ${rawMode}\n${usageLines}\n`);
  process.exit(1);
}

const getFlag = (name, def = "") => {
  const idx = argv.indexOf(`--${name}`);
  return idx >= 0 && argv[idx + 1] ? argv[idx + 1] : def;
};

const rawSpec = getFlag("spec", "{}");
const defaultOut =
  mode === "tts"
    ? "company/artifacts/growth/voiceover.mp3"
    : mode === "music"
    ? "company/artifacts/growth/music.mp3"
    : mode === "bg-image"
    ? "company/artifacts/growth/bg-scene.png"
    : mode === "ai-clip"
    ? "company/artifacts/growth/clips/broll-clip.mp4"
    : mode === "compose"
    ? "company/artifacts/growth/story-video.mp4"
    : mode === "carousel"
    ? "company/artifacts/growth/carousel"
    : "company/artifacts/growth/card.png";
const outPath = getFlag("out", defaultOut);
let spec = {};
try {
  spec = JSON.parse(rawSpec);
} catch {}
if (getFlag("prompt")) spec.prompt = getFlag("prompt");
if (getFlag("progression")) spec.progression = getFlag("progression");
if (getFlag("text")) spec.text = getFlag("text");
if (getFlag("voice")) spec.voice = getFlag("voice");
if (getFlag("aspect")) spec.aspect = getFlag("aspect");
if (getFlag("model")) spec.model = getFlag("model");
if (getFlag("duration")) spec.durationSec = Number(getFlag("duration")) || 5;
if (getFlag("image")) spec.referenceImageRelPath = getFlag("image");

const decodedProject = decodeURIComponent(proj);
const cleanRelOut = outPath.replace(/^agent-files\/+/, "").replace(/^\/+/, "");
const canonicalOut = cleanRelOut.startsWith("company/") ? cleanRelOut : `company/${cleanRelOut}`;
const hosts = [`http://127.0.0.1:${port}`, `http://host.docker.internal:${port}`];
const isMediaProxy =
  mode === "tts" ||
  mode === "music" ||
  mode === "bg-image" ||
  mode === "ai-clip" ||
  mode === "models";
const endpoint = isMediaProxy ? "/api/media-proxy" : `/api/projects/${proj}/company/media/render`;
const payload = isMediaProxy
  ? {
      action: mode,
      projectName: decodedProject,
      agentId: rtRole || "creative",
      outRelPath: canonicalOut,
      ...spec,
    }
  : mode === "compose"
  ? { mode: "compose", storySpec: spec, outRelPath: canonicalOut }
  : mode === "carousel"
  ? { mode: "carousel", carouselSpec: spec, outRelPath: canonicalOut }
  : { mode: "card", cardSpec: spec, outRelPath: canonicalOut };

const proxyToken = process.env.CRBN_LOCAL_PROXY_TOKEN || cfg.embeddedToken || "";
for (const base of hosts) {
  try {
    const res = await fetch(base + endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-crbn-project": decodedProject,
        Authorization: `Bearer ${proxyToken}`,
        ...(rtRole ? { "x-crbn-agent-role": rtRole } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(600000),
    });
    if (mode === "models") {
      const txt = await res.text();
      if (res.ok) {
        process.stdout.write(`${txt}\n`);
        process.exit(0);
      }
      process.stderr.write(`crbn-media (models) HTTP ${res.status}: ${txt}\n`);
      process.exit(1);
    }
    if (isMediaProxy) {
      if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer());
        fs.mkdirSync(path.dirname(canonicalOut), { recursive: true });
        fs.writeFileSync(canonicalOut, buf);
        const ct = res.headers.get("content-type") || "application/octet-stream";
        const kfHeader = res.headers.get("x-crbn-keyframe-path") || null;
        const modelHeader = res.headers.get("x-crbn-media-model") || null;
        const modeHeader = res.headers.get("x-crbn-media-mode") || null;
        process.stdout.write(
          `${JSON.stringify({
            success: true,
            mode,
            path: canonicalOut,
            ...(kfHeader ? { keyframePath: kfHeader } : {}),
            ...(modelHeader ? { modelUsed: modelHeader } : {}),
            ...(modeHeader ? { videoMode: modeHeader } : {}),
            mimeType: ct,
            size: buf.length,
          })}\n`
        );
        process.exit(0);
      }
      const errBody = await res.text();
      process.stderr.write(`crbn-media (${mode}) HTTP ${res.status}: ${errBody}\n`);
      process.exit(1);
    }
    const text = await res.text();
    if (res.ok) {
      process.stdout.write(`${text}\n`);
      process.exit(0);
    }
    process.stderr.write(`crbn-media (${mode}) HTTP ${res.status}: ${text}\n`);
    process.exit(1);
  } catch {}
}

if ((mode === "card" || mode === "carousel") && fs.existsSync("/usr/local/bin/chromium")) {
  const truthFile = fs.existsSync("company/PRODUCT_TRUTH.json")
    ? "company/PRODUCT_TRUTH.json"
    : "PRODUCT_TRUTH.json";
  const truth = fs.existsSync(truthFile) ? JSON.parse(fs.readFileSync(truthFile, "utf8")) : {};
  const bt = truth.brand_tokens || {};
  const bg = bt.background_color || "#0B1120";
  const primary = bt.primary_color || "#0F766E";
  if (mode === "carousel") {
    const slideSpecs =
      Array.isArray(spec.slides) && spec.slides.length > 0
        ? spec.slides
        : [{ headline: truth.product_name || "Product" }];
    fs.mkdirSync(canonicalOut, { recursive: true });
    const written = [];
    for (let i = 0; i < slideSpecs.length; i++) {
      const sl = slideSpecs[i] || {};
      const slideOut = `${canonicalOut.replace(/\/+$/, "")}/slide-${String(i + 1).padStart(
        2,
        "0"
      )}.png`;
      const htmlPath = `${slideOut}.tmp.html`;
      fs.writeFileSync(
        htmlPath,
        `<!doctype html><html><body style="margin:0;width:1080px;height:1350px;background:${bg};color:#fff;font-family:sans-serif;padding:72px;box-sizing:border-box;display:flex;flex-direction:column;justify-content:center;"><div style="color:${primary};font-weight:700;font-size:24px;margin-bottom:16px">${
          sl.eyebrow || truth.product_name || ""
        }</div><h1 style="font-size:64px;line-height:1.1;margin:0">${
          sl.headline || `Slide ${i + 1}`
        }</h1></body></html>`
      );
      const snap = spawnSync(
        "/usr/local/bin/chromium",
        [
          "--headless=new",
          "--disable-gpu",
          "--no-sandbox",
          "--window-size=1080,1350",
          `--screenshot=${slideOut}`,
          `file://${path.resolve(htmlPath)}`,
        ],
        { timeout: 20000 }
      );
      try {
        fs.unlinkSync(htmlPath);
      } catch {}
      if (snap.status === 0 && fs.existsSync(slideOut)) written.push(slideOut);
    }
    if (written.length > 0) {
      console.log(
        JSON.stringify({ success: true, mode: "cloud_container_chromium", uploadedPaths: written })
      );
      process.exit(0);
    }
  } else {
    const headline = spec.headline || truth.product_name || "Product";
    fs.mkdirSync(path.dirname(canonicalOut), { recursive: true });
    const htmlPath = `${canonicalOut}.tmp.html`;
    fs.writeFileSync(
      htmlPath,
      `<!doctype html><html><body style="margin:0;width:1080px;height:1350px;background:${bg};color:#fff;font-family:sans-serif;padding:72px;box-sizing:border-box;display:flex;flex-direction:column;justify-content:center;"><div style="color:${primary};font-weight:700;font-size:24px;margin-bottom:16px">${
        truth.product_name || ""
      }</div><h1 style="font-size:64px;line-height:1.1;margin:0">${headline}</h1></body></html>`
    );
    const snap = spawnSync(
      "/usr/local/bin/chromium",
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--window-size=1080,1350",
        `--screenshot=${canonicalOut}`,
        `file://${path.resolve(htmlPath)}`,
      ],
      { timeout: 20000 }
    );
    try {
      fs.unlinkSync(htmlPath);
    } catch {}
    if (snap.status === 0 && fs.existsSync(canonicalOut)) {
      console.log(
        JSON.stringify({ success: true, mode: "cloud_container_chromium", path: canonicalOut })
      );
      process.exit(0);
    }
  }
}

process.stderr.write("crbn-media: host media renderer unreachable\n");
process.exit(1);
