import {
  CHANNELS,
  isObjectRecord,
  type Channel,
  type ChannelScore,
  type ChannelStatus,
  type Evidence,
  type EvidenceBundle,
  type EvidenceStore,
} from "./types";

function evData(e: Evidence | undefined): Record<string, unknown> {
  return e && isObjectRecord(e.data) ? e.data : {};
}

export function computeScorecard(store: EvidenceStore): ChannelScore[] {
  const tracking =
    store.find("tracking", "Ad/attribution pixels") ??
    store.find("tracking", "No ad pixels");
  const stack = store.find("tracking", "Marketing stack");
  const rawPixels = evData(tracking).pixels;
  const pixels = Array.isArray(rawPixels) ? rawPixels.filter(isObjectRecord) : [];
  const rawTags = evData(stack).tags;
  const tags = Array.isArray(rawTags) ? rawTags.filter(isObjectRecord) : [];

  const hasTag = (id: string) =>
    pixels.some((p) => p.id === id) || tags.some((t) => t.id === id);
  const unknownFor = (c: Channel) => store.unknowns.find((u) => u.channel === c);

  const out = new Map<Channel, ChannelScore>();
  const setScore = (
    channel: Channel,
    status: ChannelStatus,
    strength: number,
    signal: string,
    evRefs: Array<Evidence | undefined>
  ) => {
    const clamped = Math.max(0, Math.min(3, Math.round(strength))) as 0 | 1 | 2 | 3;
    out.set(channel, {
      channel,
      status,
      strength: clamped,
      signal,
      evidence: evRefs.filter((x): x is Evidence => Boolean(x)).map((x) => x.id),
    });
  };

  const pixelOnly = (channel: Channel, pixelId: string, label: string, ev?: Evidence) => {
    if (hasTag(pixelId)) {
      setScore(channel, "likely", 1, `${label} (no ad-library confirmation)`, [tracking, ev]);
    } else if (ev) {
      setScore(channel, "none", 0, "No ads found and no pixel", [ev, tracking]);
    } else {
      setScore(channel, "unknown", 0, unknownFor(channel)?.reason ?? "Not checked", [tracking]);
    }
  };

  // 1. Paid channels
  const meta = store.bySource("meta_ads")[0];
  if (meta) {
    const m = evData(meta);
    const active = Number(m.activeNow ?? m.activeInSample ?? 0);
    const total = Number(m.totalInLibrary ?? 0);
    const longestArr = Array.isArray(m.longestRunning) ? m.longestRunning.filter(isObjectRecord) : [];
    const longest = Number(longestArr[0]?.runningDays ?? 0);
    if (active > 0) {
      setScore(
        "paid_meta",
        "active",
        active >= 30 ? 3 : active >= 8 ? 2 : 1,
        `${active} active now, ${total} in library, ${Number(m.launchedLast30d ?? 0)} new in 30d; longest ran ${longest}d`,
        [meta]
      );
    } else if (total > 0) {
      setScore(
        "paid_meta",
        "dormant",
        total >= 30 ? 2 : 1,
        `${total} ads in library, all paused (last ran ${String(m.lastRan ?? "?")}); longest ran ${longest}d`,
        [meta]
      );
    } else {
      setScore("paid_meta", "none", 0, "Meta page found, no ads in library", [meta]);
    }
  } else {
    pixelOnly("paid_meta", "meta_pixel", "Meta Pixel installed");
  }

  const google = store.bySource("google_ads")[0];
  if (google) {
    const g = evData(google);
    const est = Number(g.estimate ?? 0);
    const recent = Number(g.shownLast30d ?? 0);
    setScore(
      "paid_google",
      recent > 0 ? "active" : est > 0 ? "dormant" : "none",
      est >= 50 ? 3 : est >= 10 ? 2 : est > 0 ? 1 : 0,
      `~${est} ads, ${recent} shown in last 30d`,
      [google]
    );
  } else {
    pixelOnly("paid_google", "google_ads", "Google Ads conversion tag installed");
  }

  const li = store.bySource("linkedin_ads")[0];
  const liSample = Array.isArray(evData(li).sample) ? (evData(li).sample as unknown[]).length : 0;
  if (li && liSample > 0) {
    setScore(
      "paid_linkedin",
      "active",
      liSample >= 10 ? 2 : 1,
      `${liSample} ads by company in library sample`,
      [li]
    );
  } else {
    pixelOnly("paid_linkedin", "linkedin_insight", "LinkedIn Insight Tag installed", li);
  }

  const apple = store
    .bySource("apple_ads")
    .filter((e) => e.title.includes("App Store ads for") || e.title.includes("no ads for app"));
  if (apple.length > 0) {
    const total = apple.reduce((n, e) => n + Number(evData(e).totalAdsLastYear ?? 0), 0);
    const live = apple.reduce((n, e) => n + Number(evData(e).liveInSample ?? 0), 0);
    if (total > 0) {
      setScore(
        "paid_apple",
        live > 0 ? "active" : "dormant",
        total >= 200 ? 3 : total >= 30 ? 2 : 1,
        `${total.toLocaleString("en-US")} App Store ads in EU last year, ${live} live in sample`,
        apple
      );
    } else {
      setScore(
        "paid_apple",
        "none",
        0,
        "No App Store ads in Apple's EU Ad Repository (other regions unknown)",
        apple
      );
    }
  } else {
    pixelOnly("paid_apple", "apple_search_ads", "Apple Search Ads attribution on site");
  }

  pixelOnly("paid_tiktok", "tiktok_pixel", "TikTok Pixel installed");
  pixelOnly("paid_reddit", "reddit_pixel", "Reddit Pixel installed");

  // 2. Organic social
  const scoreShortSocial = (
    channel: Channel,
    source: "tiktok" | "instagram" | "x",
    reachKey: string
  ) => {
    const e = store.bySource(source)[0];
    if (!e) {
      setScore(channel, "unknown", 0, unknownFor(channel)?.reason ?? "No account found", []);
      return;
    }
    const x = evData(e);
    const followers = Number(x.followers ?? 0);
    const reach = Number(x[reachKey] ?? 0);
    const cadence = Number(x.postsPerWeek ?? 0);
    const dormant = typeof x.lastPostDaysAgo === "number" && x.lastPostDaysAgo > 45;
    const strength = dormant
      ? 0
      : followers >= 100_000 || reach >= 50_000
      ? 3
      : followers >= 10_000 || reach >= 5_000
      ? 2
      : cadence >= 1
      ? 1
      : 0;
    setScore(
      channel,
      dormant ? "dormant" : cadence > 0 || followers > 0 ? "active" : "none",
      strength,
      e.title.replace(/^[^:]+:\s*/, ""),
      [e]
    );
  };
  scoreShortSocial("organic_tiktok", "tiktok", "medianViewsRecent");
  scoreShortSocial("organic_instagram", "instagram", "medianLikes");
  scoreShortSocial("organic_x", "x", "medianViews");

  const yt = store.bySource("youtube")[0];
  if (yt) {
    const subs = Number(evData(yt).subscribers ?? 0);
    setScore(
      "organic_youtube",
      subs > 0 ? "active" : "none",
      subs >= 100_000 ? 3 : subs >= 10_000 ? 2 : subs > 500 ? 1 : 0,
      yt.title.replace(/^[^:]+:\s*/, ""),
      [yt]
    );
  } else {
    setScore("organic_youtube", "unknown", 0, unknownFor("organic_youtube")?.reason ?? "No channel found", []);
  }

  const lic = store.bySource("linkedin")[0];
  if (lic) {
    const x = evData(lic);
    const posts = Array.isArray(x.recentPosts) ? x.recentPosts.filter(isObjectRecord) : [];
    const recent = posts.filter(
      (p) => typeof p.date === "string" && Date.now() - Date.parse(p.date) < 30 * 86_400_000
    ).length;
    const followers = Number(x.followers ?? 0);
    setScore(
      "organic_linkedin",
      recent > 0 ? "active" : "dormant",
      followers >= 100_000 ? 3 : followers >= 10_000 ? 2 : recent > 0 ? 1 : 0,
      `${Number.isFinite(followers) && followers > 0 ? followers.toLocaleString("en-US") : "?"} followers, ${recent} posts in last 30d`,
      [lic]
    );
  } else {
    setScore("organic_linkedin", "unknown", 0, unknownFor("organic_linkedin")?.reason ?? "No company page found", []);
  }

  // 3. SEO & GEO
  const sm = store.find("seo", "Sitemap") ?? store.find("seo", "No readable sitemap");
  const topGoogle = store.find("seo", "Top Google results");
  if (sm) {
    const s = evData(sm);
    const secs = Array.isArray(s.sections) ? s.sections.filter(isObjectRecord) : [];
    const fams = secs.filter((sec) => Boolean(sec.programmatic)).length;
    const total = Number(s.totalUrls ?? 0);
    const blog90 = Number(s.blogPostsLast90d ?? 0);
    const strength =
      fams > 0 && total >= 1000 ? 3 : blog90 >= 6 || total >= 300 || fams > 0 ? 2 : total >= 30 ? 1 : 0;
    setScore(
      "seo",
      strength > 0 ? "active" : "none",
      strength,
      `${total} indexed URLs, ${fams} programmatic families, ${blog90} content updates/90d`,
      [sm, topGoogle]
    );
  } else {
    setScore("seo", "unknown", 0, "SEO source failed", []);
  }

  const geo = store.find("seo", "AI-search stance");
  if (geo) {
    const g = evData(geo);
    const robots = isObjectRecord(g.robots) ? g.robots : null;
    const aiBots = robots && isObjectRecord(robots.aiBots) ? robots.aiBots : {};
    const blocked = Object.entries(aiBots)
      .filter(([, v]) => v === "blocked")
      .map(([k]) => k);
    const hasLlms = Boolean(g.llmsTxt);
    setScore(
      "geo",
      hasLlms ? "active" : "none",
      hasLlms ? 1 : 0,
      `${hasLlms ? "llms.txt published" : "no llms.txt"}${
        blocked.length > 0 ? `; blocks ${blocked.join(", ")}` : ""
      }`,
      [geo]
    );
  }

  // 4. Founders, Reddit, Community, Launches, App Store
  const fo = store.bySource("founders")[0];
  if (fo) {
    const list = Array.isArray(fo.data) ? fo.data.filter(isObjectRecord) : [];
    const checked = list.some((f) => {
      const xObj = isObjectRecord(f.x) ? f.x : null;
      return typeof f.linkedinFollowers === "number" || typeof xObj?.followers === "number";
    });
    const bestAudience = Math.max(
      0,
      ...list.map((f) => {
        const xObj = isObjectRecord(f.x) ? f.x : null;
        return Math.max(Number(f.linkedinFollowers ?? 0), Number(xObj?.followers ?? 0));
      })
    );
    const hasRecentPosts = list.some(
      (f) => Array.isArray(f.recentPosts) && f.recentPosts.length > 0
    );
    const names = list
      .slice(0, 3)
      .map((f) => String(f.name ?? ""))
      .filter(Boolean)
      .join(", ");

    if (list.length === 0) {
      setScore("founder_led", "unknown", 0, "No founder names found", [fo]);
    } else if (!checked) {
      setScore("founder_led", "unknown", 0, `Founders: ${names} (audience not checked)`, [fo]);
    } else {
      const active = hasRecentPosts || bestAudience >= 5_000;
      setScore(
        "founder_led",
        active ? "active" : bestAudience > 0 ? "dormant" : "none",
        bestAudience >= 25_000 ? 3 : bestAudience >= 5_000 ? 2 : active ? 1 : 0,
        fo.title.replace(/^[^:]+:\s*/, ""),
        [fo]
      );
    }
  } else {
    setScore("founder_led", "unknown", 0, unknownFor("founder_led")?.reason ?? "Not checked", []);
  }

  const rm = store.find("reddit", "Reddit marketing");
  const rmen = store.find("reddit", "Reddit mentions");
  const rseo = store.find("reddit", "Reddit threads ranking");
  if (rm) {
    const x = evData(rm);
    const affPosts = Array.isArray(x.affiliatedPosts) ? x.affiliatedPosts.length : 0;
    const affComments = Array.isArray(x.affiliatedComments) ? x.affiliatedComments.length : 0;
    const affiliated = affPosts + affComments;
    const ownSub = isObjectRecord(x.ownSubreddit) ? x.ownSubreddit : null;
    const wau = Number(ownSub?.weeklyActive ?? 0);
    const owned = Boolean(ownSub?.linkedFromSite);
    const strength =
      affiliated >= 5 || (owned && wau >= 5_000)
        ? 3
        : affiliated >= 2 || (owned && wau >= 500)
        ? 2
        : affiliated > 0 || owned
        ? 1
        : 0;
    setScore(
      "reddit_marketing",
      strength > 0 ? "active" : hasTag("reddit_pixel") ? "likely" : "none",
      strength || (hasTag("reddit_pixel") ? 1 : 0),
      `${affiliated} brand/founder posts+replies${hasTag("reddit_pixel") ? ", Reddit pixel" : ""}`,
      [rm, rseo, tracking]
    );
  } else {
    setScore(
      "reddit_marketing",
      hasTag("reddit_pixel") ? "likely" : "unknown",
      hasTag("reddit_pixel") ? 1 : 0,
      hasTag("reddit_pixel")
        ? "Reddit Pixel installed (no Reddit search confirmation)"
        : unknownFor("reddit_marketing")?.reason ?? "Not checked",
      [tracking]
    );
  }

  if (rmen) {
    const x = evData(rmen);
    const threads = Array.isArray(x.topThreads) ? x.topThreads.filter(isObjectRecord) : [];
    const hot = threads.filter((t) => Number(t.score ?? 0) >= 50).length;
    const ranking = rseo && Array.isArray(rseo.data) ? rseo.data.length : 0;
    setScore(
      "community",
      threads.length > 0 ? "active" : "none",
      hot >= 3 || ranking >= 5 ? 2 : threads.length >= 1 ? 1 : 0,
      `${rmen.title.replace(/^Reddit mentions:\s*/, "")}${
        ranking > 0 ? `; ${ranking} Reddit threads rank on Google` : ""
      }`,
      [rmen, rseo]
    );
  } else {
    setScore("community", "unknown", 0, unknownFor("community")?.reason ?? "Not checked", []);
  }

  const hn = store.bySource("hackernews")[0];
  const ph = store.bySource("producthunt")[0];
  const hnHits = hn && Array.isArray(hn.data) ? hn.data.filter(isObjectRecord) : [];
  const bestHn = Math.max(0, ...hnHits.map((h) => Number(h.points ?? 0)));
  const launched = bestHn > 0 || Boolean(ph) || hasTag("producthunt_badge");
  setScore(
    "launches",
    launched ? "active" : "none",
    bestHn >= 300 ? 3 : bestHn >= 100 || Boolean(ph) ? 2 : launched ? 1 : 0,
    [hn?.title, ph?.title].filter(Boolean).join("; ") || "No HN/PH footprint",
    [hn, ph]
  );

  const appEvs = store.bySource("appstore");
  if (appEvs.length > 0) {
    const ratings = Math.max(0, ...appEvs.map((a) => Number(evData(a).ratingCount ?? 0)));
    setScore(
      "app_store",
      "active",
      ratings >= 10_000 ? 3 : ratings >= 1_000 ? 2 : 1,
      appEvs.map((a) => a.title).join("; "),
      appEvs
    );
  } else {
    setScore("app_store", "none", 0, "No App Store / Play app found", []);
  }

  // 5. Funnel motion
  const emailTags = tags.filter((t) => t.category === "email");
  setScore(
    "lifecycle",
    emailTags.length > 0 ? "active" : "unknown",
    emailTags.length > 0 ? 1 : 0,
    emailTags.length > 0
      ? `Email/lifecycle tools: ${emailTags.map((t) => String(t.name)).join(", ")}`
      : "No email tool visible client-side (most run server-side)",
    [stack]
  );

  const affPage = store.find("website", "Affiliate / partner program");
  const affTags = tags.filter((t) => t.category === "affiliate");
  setScore(
    "affiliate",
    affPage || affTags.length > 0 ? "active" : "none",
    affPage && affTags.length > 0 ? 2 : affPage || affTags.length > 0 ? 1 : 0,
    [
      affPage
        ? `program page${
            typeof evData(affPage).commission === "string"
              ? ` (${String(evData(affPage).commission)})`
              : ""
          }`
        : "",
      affTags.length > 0
        ? `tracked via ${affTags.map((t) => String(t.name)).join(", ")}`
        : "",
    ]
      .filter(Boolean)
      .join("; ") || "No affiliate program found",
    [affPage, stack]
  );

  const demo = store.find("website", "Demo / contact-sales");
  const money = store.find("website", "Monetization");
  const salesTags = tags.filter((t) => t.implies === "sales_led");
  const hasContactSales = Boolean(evData(money).contactSales);
  const salesScore = (demo ? 1 : 0) + (salesTags.length > 0 ? 1 : 0) + (hasContactSales ? 1 : 0);
  setScore(
    "sales_led",
    salesScore > 0 ? "active" : "none",
    salesScore,
    [
      demo ? "demo page" : "",
      hasContactSales ? "contact-sales tier" : "",
      salesTags.length > 0 ? salesTags.map((t) => String(t.name)).join(", ") : "",
    ]
      .filter(Boolean)
      .join("; ") || "Self-serve only",
    [demo, money, stack]
  );

  return CHANNELS.map(
    (c) =>
      out.get(c) ?? {
        channel: c,
        status: "unknown",
        strength: 0,
        signal: "Not checked",
        evidence: [],
      }
  );
}

export function selectTopEngines(card: ChannelScore[]): ChannelScore[] {
  return card
    .filter((c) => c.strength >= 2 && (c.status === "active" || c.status === "likely"))
    .sort((a, b) => b.strength - a.strength)
    .slice(0, 4);
}

export function formatScorecardMarkdown(bundle: EvidenceBundle): string {
  const rows = bundle.scorecard.map(
    (c) =>
      `| ${c.channel} | ${c.status} | ${c.strength}/3 | ${c.signal} | ${
        c.evidence.map((id) => `[${id}]`).join(", ") || "—"
      } |`
  );
  return [
    `# ${bundle.brand} — Market Intelligence Bundle (runId: ${bundle.runId})`,
    `Key mode: ${bundle.credits.keySource} · ScrapeCreators credits: ${
      bundle.credits.scrapecreators ?? 0
    } · Evidence items: ${bundle.evidence.length} · Content items: ${bundle.content.length}`,
    "",
    "## Channel Scorecard (Deterministic)",
    "| Channel | Status | Strength | Observed Signal | Evidence |",
    "|---|---|---|---|---|",
    ...rows,
    "",
    "## Evidence Index",
    ...bundle.evidence.map(
      (e) => `- [${e.id}] (${e.source}) ${e.title}${e.url ? ` — ${e.url}` : ""}`
    ),
    "",
    "## Unknowns",
    ...(bundle.unknowns.length > 0
      ? bundle.unknowns.map(
          (u) => `- ${u.channel}: ${u.reason}${u.manualCheck ? ` -> ${u.manualCheck}` : ""}`
        )
      : ["- none"]),
  ].join("\n");
}
