import { isObjectRecord, type EvidenceBundle } from "./types";

type NullableNum = number | null;

function extractBundleMetric(
  bundle: EvidenceBundle,
  source: string,
  titlePrefix: string | null,
  key: string
): NullableNum {
  const ev = bundle.evidence.find(
    (x) => x.source === source && (!titlePrefix || x.title.startsWith(titlePrefix))
  );
  if (!ev || !isObjectRecord(ev.data)) return null;
  const raw = ev.data[key];
  const n =
    typeof raw === "string"
      ? Number(raw.replace(/,/g, ""))
      : typeof raw === "number"
      ? raw
      : NaN;
  return Number.isFinite(n) ? n : null;
}

const DIFF_METRICS: ReadonlyArray<[string, string, string | null, string]> = [
  ["Meta ads in library", "meta_ads", null, "totalInLibrary"],
  ["Meta ads live now", "meta_ads", null, "activeNow"],
  ["Meta ads launched in last 30d", "meta_ads", null, "launchedLast30d"],
  ["Google ads (estimate)", "google_ads", null, "estimate"],
  ["Apple Search Ads (EU, last year)", "apple_ads", "Apple Search Ads: ", "totalAdsLastYear"],
  ["TikTok followers", "tiktok", null, "followers"],
  ["TikTok posts / week", "tiktok", null, "postsPerWeek"],
  ["Instagram followers", "instagram", null, "followers"],
  ["X followers", "x", null, "followers"],
  ["YouTube subscribers", "youtube", null, "subscribers"],
  ["LinkedIn followers", "linkedin", null, "followers"],
  ["Indexed URLs (sitemap)", "seo", "Sitemap", "totalUrls"],
  ["Content updates (90d)", "seo", "Sitemap", "blogPostsLast90d"],
  ["App Store ratings", "appstore", "App Store", "ratingCount"],
];

export interface RunDiff {
  fromRunId: string;
  toRunId: string;
  fromGeneratedAt: string;
  toGeneratedAt: string;
  brand: string;
  metrics: Array<{
    name: string;
    before: NullableNum;
    after: NullableNum;
    delta: NullableNum;
  }>;
  channels: Array<{ channel: string; before: string; after: string }>;
  positioning: { before?: string; after?: string } | null;
  content: Array<{
    platform: string;
    added: Array<{ title?: string; text?: string; url: string; date?: string }>;
    removed: number;
  }>;
}

export function diffEvidenceBundles(a: EvidenceBundle, b: EvidenceBundle): RunDiff {
  const [older, newer] = a.generatedAt <= b.generatedAt ? [a, b] : [b, a];

  const metrics = DIFF_METRICS.map(([name, src, prefix, key]) => {
    const before = extractBundleMetric(older, src, prefix, key);
    const after = extractBundleMetric(newer, src, prefix, key);
    const delta =
      before !== null && after !== null ? Math.round((after - before) * 100) / 100 : null;
    return { name, before, after, delta };
  }).filter((m) => m.before !== null || m.after !== null);

  const cardMap = (x: EvidenceBundle) =>
    Object.fromEntries(x.scorecard.map((c) => [c.channel, `${c.status} ${c.strength}/3`]));
  const mapOld = cardMap(older);
  const mapNew = cardMap(newer);
  const channels = Object.keys({ ...mapOld, ...mapNew })
    .filter((k) => mapOld[k] !== mapNew[k])
    .map((k) => ({
      channel: k,
      before: mapOld[k] ?? "—",
      after: mapNew[k] ?? "—",
    }));

  const extractPitch = (x: EvidenceBundle): string | undefined => {
    const ev = x.evidence.find(
      (e) => e.source === "website" && e.title.startsWith("Homepage positioning")
    );
    if (!ev || !isObjectRecord(ev.data)) return undefined;
    const h1 = Array.isArray(ev.data.h1) ? ev.data.h1[0] : undefined;
    if (typeof h1 === "string" && h1) return h1;
    return typeof ev.data.title === "string" ? ev.data.title : undefined;
  };
  const pitchBefore = extractPitch(older);
  const pitchAfter = extractPitch(newer);

  const oldIds = new Set(older.content.map((c) => c.id));
  const newIds = new Set(newer.content.map((c) => c.id));
  const platforms = [
    ...new Set([...older.content, ...newer.content].map((c) => c.platform)),
  ];
  const content = platforms
    .map((p) => ({
      platform: p,
      added: newer.content
        .filter((c) => c.platform === p && !oldIds.has(c.id))
        .map((c) => ({
          ...(c.title ? { title: c.title } : {}),
          ...(c.text ? { text: c.text.slice(0, 160) } : {}),
          url: c.url,
          ...(c.date ? { date: c.date } : {}),
        })),
      removed: older.content.filter((c) => c.platform === p && !newIds.has(c.id)).length,
    }))
    .filter((x) => x.added.length > 0 || x.removed > 0);

  return {
    fromRunId: older.runId,
    toRunId: newer.runId,
    fromGeneratedAt: older.generatedAt,
    toGeneratedAt: newer.generatedAt,
    brand: newer.brand,
    metrics,
    channels,
    positioning:
      pitchBefore !== pitchAfter ? { before: pitchBefore, after: pitchAfter } : null,
    content,
  };
}

export function formatRunDiffMarkdown(diff: RunDiff): string {
  const fmtNum = (n: NullableNum) => (n === null ? "—" : n.toLocaleString("en-US"));
  const lines: string[] = [
    `# What Changed at ${diff.brand}`,
    `${diff.fromGeneratedAt.slice(0, 10)} (${diff.fromRunId}) -> ${diff.toGeneratedAt.slice(
      0,
      10
    )} (${diff.toRunId})`,
    "",
    "## Metrics",
    "| Metric | Before | After | Delta |",
    "|---|---|---|---|",
    ...diff.metrics.map(
      (m) =>
        `| ${m.name} | ${fmtNum(m.before)} | ${fmtNum(m.after)} | ${
          m.delta === null ? "—" : `${m.delta > 0 ? "+" : ""}${fmtNum(m.delta)}`
        } |`
    ),
  ];

  if (diff.channels.length > 0) {
    lines.push(
      "",
      "## Channel Scorecard Transitions",
      ...diff.channels.map((c) => `- **${c.channel}**: ${c.before} -> ${c.after}`)
    );
  }

  if (diff.positioning) {
    lines.push(
      "",
      "## Positioning Shift",
      `- Before: "${diff.positioning.before ?? "—"}"`,
      `- After: "${diff.positioning.after ?? "—"}"`
    );
  }

  if (diff.content.length > 0) {
    lines.push("", "## Sampled Content & Ad Deltas");
    for (const c of diff.content) {
      lines.push(`### ${c.platform}: ${c.added.length} new, ${c.removed} no longer seen`);
      for (const item of c.added.slice(0, 8)) {
        lines.push(
          `- ${item.date ?? ""} ${item.title ?? item.text ?? ""} (${item.url})`.trim()
        );
      }
    }
  }

  return lines.join("\n");
}
