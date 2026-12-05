import * as fs from "node:fs";

const cfg = JSON.parse(process.env.CRBN_CLI_CONFIG_JSON || "{}");
const rawArgv = process.argv.slice(2);
const argv = rawArgv[0] === "--" ? rawArgv.slice(1) : rawArgv;

const port = String(process.env.CRBN_BACKEND_PORT || cfg.port || "8000");
const proj = String(cfg.projectEncoded || "");

const rawFirst = (argv[0] || "").toLowerCase();
if (
  !rawFirst ||
  rawFirst === "--help" ||
  rawFirst === "-h" ||
  rawFirst === "help" ||
  (argv.length <= 2 && (argv[1] === "--help" || argv[1] === "-h"))
) {
  console.log(
    'Usage: crbn-research <teardown|diff|evidence|content|reddit|hn|youtube|producthunt|ad-library|serp|seo-audit> "<url_or_query>" [--ids E1,E4] [--platform meta_ads] [--sort longest_running|top|newest] [--max-credits 50] [--limit N] [--min-days 30]'
  );
  process.exit(0);
}

const rtRole = (process.env.CRBN_AGENT_ROLE || "").trim().toLowerCase();
const allowedRoles = {
  ops: 1,
  product: 1,
  growth: 1,
  sales: 1,
  founder: 1,
  human: 1,
  admin: 1,
  engineering: 1,
};
if (rtRole && !allowedRoles[rtRole]) {
  process.stderr.write(`Error: role ${rtRole} is not permitted to invoke crbn-research.\n`);
  process.exit(1);
}

const source = rawFirst.replace(/_/g, "-");
const queryParts = [];
let limit = 10;
let minDaysActive = 30;
let maxCredits;
let ids;
let platform;
let sort;
for (let i = 1; i < argv.length; i++) {
  if (argv[i] === "--limit" && argv[i + 1]) {
    limit = Number(argv[++i]) || 10;
    continue;
  }
  if (argv[i] === "--min-days" && argv[i + 1]) {
    minDaysActive = Number(argv[++i]) || 30;
    continue;
  }
  if (argv[i] === "--max-credits" && argv[i + 1]) {
    maxCredits = Number(argv[++i]);
    continue;
  }
  if (argv[i] === "--ids" && argv[i + 1]) {
    ids = String(argv[++i])
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    continue;
  }
  if (argv[i] === "--platform" && argv[i + 1]) {
    platform = String(argv[++i]).trim();
    continue;
  }
  if (argv[i] === "--sort" && argv[i + 1]) {
    sort = String(argv[++i]).trim();
    continue;
  }
  queryParts.push(argv[i]);
}
const query = queryParts.join(" ").trim();

// 1. Local seo-audit directly from company/PRODUCT_TRUTH.json when available
const truthCandidate = fs.existsSync("company/PRODUCT_TRUTH.json")
  ? "company/PRODUCT_TRUTH.json"
  : fs.existsSync("PRODUCT_TRUTH.json")
  ? "PRODUCT_TRUTH.json"
  : null;
if (source === "seo-audit" && truthCandidate) {
  const truth = JSON.parse(fs.readFileSync(truthCandidate, "utf8"));
  const sdks = truth.installed_sdks || {};
  const checks = [
    { id: "og_tags", label: "Open Graph tags", passed: Boolean(sdks.has_og_tags) },
    { id: "llms_txt", label: "public/llms.txt", passed: Boolean(sdks.has_llms_txt) },
    { id: "sitemap_xml", label: "public/sitemap.xml", passed: Boolean(sdks.has_sitemap) },
    { id: "analytics", label: "Analytics SDK", passed: Boolean(sdks.analytics) },
    {
      id: "ad_pixels",
      label: "Conversion Ad Pixels",
      passed: Array.isArray(sdks.ad_pixels) && sdks.ad_pixels.length > 0,
    },
  ];
  const passed = checks.filter((c) => c.passed).length;
  console.log(
    JSON.stringify(
      {
        source: "seo-audit",
        stage: truth.stage,
        live_url: truth.live_url,
        score: Math.round((passed / checks.length) * 100),
        checks,
      },
      null,
      2
    )
  );
  process.exit(0);
}

// 2. Host crbn backend research proxy
const hosts = [`http://127.0.0.1:${port}`, `http://host.docker.internal:${port}`];
const proxyToken = process.env.CRBN_LOCAL_PROXY_TOKEN || cfg.embeddedToken || "";
for (const base of hosts) {
  try {
    const res = await fetch(`${base}/api/projects/${proj}/company/research`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${proxyToken}`,
        ...(rtRole ? { "x-crbn-agent-role": rtRole } : {}),
      },
      body: JSON.stringify({
        source,
        query,
        url: source === "teardown" || source === "diff" ? query : undefined,
        runId: source === "evidence" || source === "content" ? query : undefined,
        ids,
        platform,
        sort,
        maxCredits,
        limit,
        minDaysActive,
        includeComments: true,
      }),
      signal: AbortSignal.timeout(source === "teardown" ? 180000 : 30000),
    });
    if (res.ok) {
      process.stdout.write(`${await res.text()}\n`);
      process.exit(0);
    }
  } catch {}
}

// 3. Direct zero-key cloud fallback for HN / Reddit
try {
  if (source === "hn") {
    const r = await fetch(
      `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&hitsPerPage=${limit}`
    );
    if (r.ok) {
      const j = await r.json();
      const items = (j.hits || []).map((h) => ({
        source: "hn",
        title: h.title,
        url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
        score: h.points,
        comment_count: h.num_comments,
      }));
      console.log(JSON.stringify({ source: "hn", query, count: items.length, items }, null, 2));
      process.exit(0);
    }
  }
  if (source === "reddit") {
    const r = await fetch(
      `https://www.reddit.com/search.json?q=${encodeURIComponent(query)}&sort=relevance&limit=${limit}`,
      { headers: { "User-Agent": "80degrees-ResearchBot/1.0" } }
    );
    if (r.ok) {
      const j = await r.json();
      const items = ((j.data && j.data.children) || []).map((c) => ({
        source: "reddit",
        title: c.data.title,
        url: `https://www.reddit.com${c.data.permalink}`,
        subreddit: `r/${c.data.subreddit}`,
        score: c.data.score,
        snippet: (c.data.selftext || "").slice(0, 280),
      }));
      console.log(JSON.stringify({ source: "reddit", query, count: items.length, items }, null, 2));
      process.exit(0);
    }
  }
} catch {}

process.stderr.write(`crbn-research: research request failed for source=${source}\n`);
process.exit(1);
