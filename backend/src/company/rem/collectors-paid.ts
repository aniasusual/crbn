import {
  addContentItems,
  collectWikidata,
  mergeFounders,
  tallyStrings,
  type RemCollectorContext,
} from "./collectors-free";
import { extractFounderNames, extractSocials } from "./html";
import { fenceUntrustedEvidence, sanitizeUntrustedInline } from "./http";
import { isObjectRecord, type Founder } from "./types";

function parseNum(x: unknown): number {
  if (typeof x === "number") return x;
  if (typeof x === "string" && x.trim() !== "") return Number(x.replace(/,/g, ""));
  return NaN;
}

function fmtCompact(n: unknown): string {
  const v = parseNum(n);
  if (!Number.isFinite(v)) return "?";
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 10_000) return `${Math.round(v / 1_000)}K`;
  return v.toLocaleString("en-US");
}

function daysSinceEpochSec(epochSec: number): number {
  return Math.max(0, (Date.now() / 1000 - epochSec) / 86_400);
}

export function computeMedian(values: number[]): number | null {
  const valid = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 1
    ? valid[mid]!
    : Math.round((valid[mid - 1]! + valid[mid]!) / 2);
}

export function computePostsPerWeek(epochSeconds: number[]): number | null {
  const valid = epochSeconds.filter((t) => Number.isFinite(t) && t > 0).sort((a, b) => a - b);
  if (valid.length < 2) return null;
  const spanWeeks = Math.max(1 / 7, (valid[valid.length - 1]! - valid[0]!) / (7 * 86_400));
  return Math.round((valid.length / spanWeeks) * 10) / 10;
}

function normAlphaNum(s: unknown): string {
  return String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/* ============================================================================
   Paid Ad Libraries: Meta, Google & LinkedIn + App Store Link Forensics
   ============================================================================ */

export function adLibraryManualLinks(brand: string, domain?: string) {
  const q = encodeURIComponent(brand);
  return {
    meta: `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=ALL&q=${q}&search_type=keyword_unordered`,
    google: domain
      ? `https://adstransparency.google.com/?region=anywhere&domain=${encodeURIComponent(domain)}`
      : `https://adstransparency.google.com/?region=anywhere`,
    linkedin: `https://www.linkedin.com/ad-library/search?accountOwner=${q}`,
    tiktok: `https://library.tiktok.com/ads?region=all&adv_name=${q}`,
    reddit: `https://www.reddit.com/search/?q=${q}`,
  };
}

export function extractMetaAdMedia(snap: unknown): { thumb?: string; video?: string } {
  if (!isObjectRecord(snap)) return {};
  const rawCards = Array.isArray(snap.cards) ? snap.cards : [];
  const cards: Array<Record<string, unknown>> = [snap, ...rawCards.filter(isObjectRecord)];
  let thumb: string | undefined;
  let video: string | undefined;
  for (const c of cards) {
    const vids = Array.isArray(c.videos) ? c.videos.filter(isObjectRecord) : [];
    const v = vids[0] ?? c;
    if (!video) {
      const hd = typeof v.video_hd_url === "string" ? v.video_hd_url : undefined;
      const sd = typeof v.video_sd_url === "string" ? v.video_sd_url : undefined;
      video = hd || sd;
    }
    if (!thumb) {
      const imgs = Array.isArray(c.images) ? c.images.filter(isObjectRecord) : [];
      const candidates = [
        v.video_preview_image_url,
        imgs[0]?.resized_image_url,
        imgs[0]?.original_image_url,
        c.resized_image_url,
        c.original_image_url,
      ];
      const hit = candidates.find((x): x is string => typeof x === "string" && x.length > 0);
      if (hit) thumb = hit;
    }
  }
  return { ...(thumb ? { thumb } : {}), ...(video ? { video } : {}) };
}

export function appStoreLinkStats(urls: unknown[]) {
  const storeUrls = urls.filter(
    (u): u is string => typeof u === "string" && /(apps|itunes)\.apple\.com/i.test(u)
  );
  const extractParam = (key: string) =>
    storeUrls
      .map((u) => {
        try {
          return new URL(u).searchParams.get(key);
        } catch {
          return null;
        }
      })
      .filter((v): v is string => Boolean(v));

  const otherParams: string[] = [];
  const standardKeys: Record<string, true> = {
    ppid: true,
    ct: true,
    pt: true,
    mt: true,
    l: true,
    ls: true,
  };
  for (const u of storeUrls) {
    try {
      for (const k of new URL(u).searchParams.keys()) {
        if (!Object.hasOwn(standardKeys, k)) otherParams.push(k);
      }
    } catch {}
  }

  return {
    linksToAppStore: storeUrls.length,
    customProductPages: tallyStrings(extractParam("ppid")),
    campaignTokens: tallyStrings(extractParam("ct")),
    providerTokens: tallyStrings(extractParam("pt")),
    otherParams: tallyStrings(otherParams),
  };
}

function landingKey(u: unknown): string | null {
  if (typeof u !== "string") return null;
  try {
    const parsed = new URL(u);
    if (/^(fb\.me|l\.facebook\.com)$/i.test(parsed.hostname)) return null;
    return `${parsed.hostname.replace(/^www\./, "")}${parsed.pathname.replace(/\/$/, "")}`;
  } catch {
    return null;
  }
}

function extractQueryParam(u: unknown, key: string): string | null {
  if (typeof u !== "string") return null;
  try {
    return new URL(u).searchParams.get(key);
  } catch {
    return null;
  }
}

export async function collectPaid(ctx: RemCollectorContext): Promise<void> {
  const { store, target, found } = ctx;
  const brand = found.brandName ?? target.brand ?? target.domain ?? "";
  const links = adLibraryManualLinks(brand, target.domain);

  store.unknown({
    channel: "paid_tiktok",
    reason:
      "TikTok has no global ad library API; check the EU library / Creative Center by hand (TikTok pixel presence is reported under tracking)",
    manualCheck: links.tiktok,
  });
  store.unknown({
    channel: "paid_reddit",
    reason: "Reddit's ad library was shut down; Reddit pixel presence (tracking) is the only signal",
    manualCheck: links.reddit,
  });

  if (!ctx.sc) {
    store.unknown({
      channel: "paid_meta",
      reason: "SCRAPECREATORS_API_KEY not configured",
      manualCheck: links.meta,
    });
    store.unknown({
      channel: "paid_google",
      reason: "SCRAPECREATORS_API_KEY not configured",
      manualCheck: links.google,
    });
    store.unknown({
      channel: "paid_linkedin",
      reason: "SCRAPECREATORS_API_KEY not configured",
      manualCheck: links.linkedin,
    });
    return;
  }

  await Promise.allSettled([
    collectMetaAds(ctx, brand, links.meta),
    collectGoogleAds(ctx, links.google),
    collectLinkedinAds(ctx, brand, links.linkedin),
  ]);
}

async function collectMetaAds(
  ctx: RemCollectorContext,
  brand: string,
  manualUrl: string
): Promise<void> {
  const sc = ctx.sc!;
  const { store, found } = ctx;
  try {
    const ig = found.socials.instagram?.toLowerCase();
    const fb = found.socials.facebook?.toLowerCase();
    const queries = [
      ...new Set(
        [brand, found.socials.instagram, ctx.target.domain?.split(".")[0]].filter(
          (q): q is string => Boolean(q)
        )
      ),
    ];

    let matchedPage: Record<string, unknown> | null = null;
    let candidates: Array<Record<string, unknown>> = [];
    for (const q of queries.slice(0, 2)) {
      const search = await sc.get<{ searchResults?: unknown[] }>(
        "/v1/facebook/adLibrary/search/companies",
        { query: q }
      );
      candidates = (search?.searchResults ?? []).filter(isObjectRecord);
      matchedPage =
        candidates.find(
          (p) => Boolean(ig && typeof p.ig_username === "string" && p.ig_username.toLowerCase() === ig)
        ) ??
        candidates.find(
          (p) =>
            Boolean(
              fb &&
                typeof p.page_alias === "string" &&
                (p.page_alias.toLowerCase() === fb || normAlphaNum(p.page_alias) === normAlphaNum(fb))
            )
        ) ??
        candidates.find((p) => normAlphaNum(p.name) === normAlphaNum(brand)) ??
        null;
      if (matchedPage) break;
    }

    if (!matchedPage || !matchedPage.page_id) {
      const candNames = candidates
        .slice(0, 4)
        .map((p) => sanitizeUntrustedInline(String(p.name || ""), 40))
        .filter(Boolean)
        .join(", ");
      store.unknown({
        channel: "paid_meta",
        reason: `No Meta page matched "${brand}" with confidence (candidates: ${candNames || "none"})`,
        manualCheck: manualUrl,
      });
      return;
    }

    const pageId = String(matchedPage.page_id);
    type MetaAdsPage = {
      results?: unknown[];
      searchResultsCount?: number;
      cursor?: string;
    };

    const [winners, all, activeOnly] = await Promise.all([
      sc
        .get<MetaAdsPage>("/v1/facebook/adLibrary/company/ads", {
          pageId,
          status: "ALL",
          sort_by: "total_impressions",
        })
        .catch(() => null),
      sc.get<MetaAdsPage>("/v1/facebook/adLibrary/company/ads", {
        pageId,
        status: "ALL",
      }),
      sc
        .get<MetaAdsPage>("/v1/facebook/adLibrary/company/ads", {
          pageId,
          status: "ACTIVE",
        })
        .catch(() => null),
    ]);

    const page2 =
      all?.cursor && sc.can(4)
        ? await sc
            .get<MetaAdsPage>("/v1/facebook/adLibrary/company/ads", {
              pageId,
              status: "ALL",
              cursor: all.cursor,
            })
            .catch(() => null)
        : null;

    const winnerRows = (winners?.results ?? []).filter(isObjectRecord);
    const topIds = new Set(
      winnerRows.slice(0, 10).map((a) => String(a.ad_archive_id || ""))
    );
    const seen = new Set<string>();
    const ads = [
      ...winnerRows,
      ...(all?.results ?? []).filter(isObjectRecord),
      ...(page2?.results ?? []).filter(isObjectRecord),
      ...(activeOnly?.results ?? []).filter(isObjectRecord),
    ].filter((a) => {
      const id = typeof a.ad_archive_id === "string" || typeof a.ad_archive_id === "number"
        ? String(a.ad_archive_id)
        : "";
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });

    const total = Number(all?.searchResultsCount ?? ads.length);
    const activeTotal = Number(
      activeOnly?.searchResultsCount ?? ads.filter((a) => Boolean(a.is_active)).length
    );
    const nowSec = Date.now() / 1000;
    const ranDays = (a: Record<string, unknown>) => {
      const start = typeof a.start_date === "number" ? a.start_date : 0;
      if (!start) return 0;
      const end =
        a.is_active || typeof a.end_date !== "number" ? nowSec : a.end_date;
      return Math.max(1, Math.round((end - start) / 86_400));
    };

    const adLinks = (a: Record<string, unknown>): string[] => {
      const snap = isObjectRecord(a.snapshot) ? a.snapshot : {};
      const primary = typeof snap.link_url === "string" ? [snap.link_url] : [];
      const extras = Array.isArray(snap.extra_links)
        ? snap.extra_links.filter((u): u is string => typeof u === "string")
        : [];
      return [...primary, ...extras];
    };

    const viewAd = (a: Record<string, unknown>) => {
      const snap = isObjectRecord(a.snapshot) ? a.snapshot : {};
      const cards = Array.isArray(snap.cards) ? snap.cards.filter(isObjectRecord) : [];
      const rawBody = isObjectRecord(snap.body) ? snap.body.text : cards[0]?.body;
      const rawTitle = snap.title ?? cards[0]?.title;
      return {
        runningDays: ranDays(a),
        active: Boolean(a.is_active),
        started: typeof a.start_date_string === "string" ? a.start_date_string.slice(0, 10) : undefined,
        ended: a.is_active
          ? undefined
          : typeof a.end_date_string === "string"
          ? a.end_date_string.slice(0, 10)
          : undefined,
        format: typeof snap.display_format === "string" ? snap.display_format : undefined,
        variants: typeof a.collation_count === "number" ? a.collation_count : 1,
        title: sanitizeUntrustedInline(String(rawTitle ?? ""), 140),
        body: fenceUntrustedEvidence(String(rawBody ?? "").slice(0, 400), "meta_ad_copy"),
        cta: typeof snap.cta_text === "string" ? snap.cta_text : undefined,
        landing: typeof snap.link_url === "string" ? snap.link_url : undefined,
        hasVideo: Boolean(extractMetaAdMedia(snap).video),
        url: typeof a.url === "string" ? a.url : undefined,
      };
    };

    const lastRanSec = ads
      .map((a) => (a.is_active ? nowSec : typeof a.end_date === "number" ? a.end_date : 0))
      .reduce((m, x) => Math.max(m, x), 0);
    const launched30d = ads.filter(
      (a) => typeof a.start_date === "number" && daysSinceEpochSec(a.start_date) <= 30
    ).length;

    const ev = store.add({
      source: "meta_ads",
      kind: "observation",
      title: `Meta ads: ${total} ads in library, ${activeTotal} active now${
        activeTotal === 0 && total > 0
          ? ` (paused — last ran ${new Date(lastRanSec * 1000).toISOString().slice(0, 10)})`
          : ""
      }, ${launched30d} launched in last 30d (sample of ${ads.length})`,
      url: `https://www.facebook.com/ads/library/?active_status=all&ad_type=all&country=ALL&view_all_page_id=${pageId}`,
      data: {
        page: {
          id: pageId,
          name: matchedPage.name,
          likes: matchedPage.likes,
          igUsername: matchedPage.ig_username,
          igFollowers: matchedPage.ig_followers,
        },
        totalInLibrary: total,
        activeNow: activeTotal,
        sampled: ads.length,
        activeInSample: ads.filter((a) => Boolean(a.is_active)).length,
        lastRan: lastRanSec ? new Date(lastRanSec * 1000).toISOString().slice(0, 10) : null,
        launchedLast30d: launched30d,
        formats: tallyStrings(
          ads.map((a) =>
            isObjectRecord(a.snapshot) && typeof a.snapshot.display_format === "string"
              ? a.snapshot.display_format
              : ""
          )
        ),
        ctas: tallyStrings(
          ads.map((a) =>
            isObjectRecord(a.snapshot) && typeof a.snapshot.cta_text === "string"
              ? a.snapshot.cta_text
              : ""
          )
        ),
        platforms: tallyStrings(
          ads.flatMap((a) =>
            Array.isArray(a.publisher_platform)
              ? a.publisher_platform.filter((p): p is string => typeof p === "string")
              : []
          )
        ),
        landingPages: tallyStrings(ads.flatMap(adLinks).map(landingKey)),
        utmCampaigns: tallyStrings(
          ads.flatMap(adLinks).map((u) => extractQueryParam(u, "utm_campaign"))
        ),
        appStoreLinks: appStoreLinkStats(ads.flatMap(adLinks)),
        longestRunning: [...ads]
          .sort((x, y) => ranDays(y) - ranDays(x))
          .slice(0, 8)
          .map(viewAd),
        longestRunningActive: ads
          .filter((a) => Boolean(a.is_active))
          .sort((x, y) => ranDays(y) - ranDays(x))
          .slice(0, 5)
          .map(viewAd),
        mostShown: winnerRows.slice(0, 8).map(viewAd),
        newest: [...ads]
          .sort(
            (x, y) =>
              (typeof y.start_date === "number" ? y.start_date : 0) -
              (typeof x.start_date === "number" ? x.start_date : 0)
          )
          .slice(0, 5)
          .map(viewAd),
      },
    });

    addContentItems(
      ctx,
      ads.map((a) => {
        const archiveId = String(a.ad_archive_id);
        const v = viewAd(a);
        const m = extractMetaAdMedia(a.snapshot);
        const tags = [
          topIds.has(archiveId) ? "top by impressions" : "",
          v.runningDays >= 60 ? "proven (60d+)" : "",
          v.format || "",
          v.cta || "",
        ].filter(Boolean);
        return {
          id: `meta:${archiveId}`,
          platform: "meta_ads",
          kind: "ad",
          url:
            typeof a.url === "string"
              ? a.url
              : `https://www.facebook.com/ads/library/?id=${archiveId}`,
          ...(v.title ? { title: v.title } : {}),
          ...(v.body ? { text: v.body } : {}),
          ...(m.thumb ? { thumb: m.thumb } : {}),
          ...(m.video ? { video: m.video } : {}),
          ...(typeof a.page_name === "string"
            ? { author: sanitizeUntrustedInline(a.page_name, 80) }
            : {}),
          ...(v.started ? { date: v.started } : {}),
          status: a.is_active ? "active" : "inactive",
          metrics: { runningDays: v.runningDays, variants: v.variants },
          tags,
        };
      }),
      ev.id
    );
  } catch (err) {
    store.unknown({
      channel: "paid_meta",
      reason: err instanceof Error ? err.message : String(err),
      manualCheck: manualUrl,
    });
  }
}

async function collectGoogleAds(ctx: RemCollectorContext, manualUrl: string): Promise<void> {
  const { store, target } = ctx;
  if (!target.domain) return;
  try {
    let domain = target.domain;
    type GoogleAdsResp = { ads?: unknown[]; number_of_ads_estimate?: number };
    let res = await ctx.sc!.get<GoogleAdsResp>("/v1/google/company/ads", { domain });
    for (const alias of target.aliases ?? []) {
      if ((res?.ads ?? []).length > 0 || !ctx.sc!.can(4)) break;
      domain = alias;
      res = await ctx.sc!.get<GoogleAdsResp>("/v1/google/company/ads", { domain });
    }
    const ads = (res?.ads ?? []).filter(isObjectRecord);
    const advertisers = tallyStrings(
      ads.map((a) => (typeof a.advertiserName === "string" ? a.advertiserName : ""))
    );
    const recent = ads.filter((a) => {
      const ts = typeof a.lastShown === "string" ? Date.parse(a.lastShown) : NaN;
      return Number.isFinite(ts) && Date.now() - ts < 30 * 86_400_000;
    }).length;
    const formats = tallyStrings(
      ads.map((a) => (typeof a.format === "string" ? a.format : ""))
    );

    const ge = store.add({
      source: "google_ads",
      kind: "observation",
      title: `Google ads: ~${res?.number_of_ads_estimate ?? ads.length} ads pointing at ${domain} (${recent} shown in last 30d), formats ${
        Object.keys(formats).join("/") || "n/a"
      }`,
      url: `https://adstransparency.google.com/?region=anywhere&domain=${domain}`,
      data: {
        domain,
        estimate: res?.number_of_ads_estimate ?? ads.length,
        formats,
        advertisers,
        ...(Object.keys(advertisers).length > 1
          ? {
              note: "Multiple advertiser names bid on this domain — check for resellers, affiliates, or agencies.",
            }
          : {}),
        shownLast30d: recent,
        sample: ads.slice(0, 8).map((a) => ({
          advertiser: sanitizeUntrustedInline(String(a.advertiserName ?? ""), 80),
          format: a.format,
          firstShown: typeof a.firstShown === "string" ? a.firstShown.slice(0, 10) : undefined,
          lastShown: typeof a.lastShown === "string" ? a.lastShown.slice(0, 10) : undefined,
          url: a.adUrl,
          image: a.imageUrl,
        })),
      },
    });

    addContentItems(
      ctx,
      ads.map((a, idx) => {
        const lastTs = typeof a.lastShown === "string" ? Date.parse(a.lastShown) : NaN;
        return {
          id: `google:${String(a.creativeId ?? idx)}`,
          platform: "google_ads",
          kind: "ad",
          url: typeof a.adUrl === "string" ? a.adUrl : manualUrl,
          title: sanitizeUntrustedInline(
            `${String(a.format ?? "ad")} by ${String(a.advertiserName ?? "?")}`,
            100
          ),
          ...(typeof a.imageUrl === "string" ? { thumb: a.imageUrl } : {}),
          ...(typeof a.advertiserName === "string"
            ? { author: sanitizeUntrustedInline(a.advertiserName, 80) }
            : {}),
          ...(typeof a.firstShown === "string" ? { date: a.firstShown.slice(0, 10) } : {}),
          status:
            Number.isFinite(lastTs) && Date.now() - lastTs < 30 * 86_400_000
              ? "active"
              : "inactive",
          tags: typeof a.format === "string" ? [a.format] : [],
        };
      }),
      ge.id
    );
  } catch (err) {
    store.unknown({
      channel: "paid_google",
      reason: err instanceof Error ? err.message : String(err),
      manualCheck: manualUrl,
    });
  }
}

async function collectLinkedinAds(
  ctx: RemCollectorContext,
  brand: string,
  manualUrl: string
): Promise<void> {
  const { store, found } = ctx;
  try {
    const res = await ctx.sc!.get<{ ads?: unknown[]; totalAds?: number }>(
      "/v1/linkedin/ads/search",
      { company: brand }
    );
    const all = (res?.ads ?? []).filter(isObjectRecord);
    const slug = found.socials.linkedin?.toLowerCase();
    const ads = all.filter(
      (a) =>
        normAlphaNum(a.advertiser) === normAlphaNum(brand) ||
        Boolean(
          slug &&
            typeof a.advertiserLinkedinPage === "string" &&
            a.advertiserLinkedinPage.toLowerCase().includes(slug)
        )
    );
    if (ads.length === 0) {
      store.add({
        source: "linkedin_ads",
        kind: "observation",
        title: `LinkedIn ads: none found for advertiser "${brand}"`,
        url: manualUrl,
        data: {
          otherAdvertisersMatched: Object.keys(
            tallyStrings(
              all.map((a) => (typeof a.advertiser === "string" ? a.advertiser : ""))
            )
          ).slice(0, 8),
        },
      });
      return;
    }

    const advName = sanitizeUntrustedInline(String(ads[0]!.advertiser ?? brand), 80);
    const le = store.add({
      source: "linkedin_ads",
      kind: "observation",
      title: `LinkedIn ads: ${ads.length} ads by ${advName} in first page (${res?.totalAds ?? "?"} fuzzy matches)`,
      url: manualUrl,
      data: {
        adTypes: tallyStrings(
          ads.map((a) => (typeof a.adType === "string" ? a.adType : ""))
        ),
        ctas: tallyStrings(ads.map((a) => (typeof a.cta === "string" ? a.cta : ""))),
        sample: ads.slice(0, 8).map((a) => ({
          headline: sanitizeUntrustedInline(String(a.headline ?? ""), 140),
          body: fenceUntrustedEvidence(String(a.description ?? "").slice(0, 300), "linkedin_ad"),
          type: a.adType,
          cta: a.cta,
          url: a.url,
          impressions: a.totalImpressions,
          targeting: a.targeting,
        })),
      },
    });

    addContentItems(
      ctx,
      ads.map((a, idx) => ({
        id: `liad:${String(a.id ?? idx)}`,
        platform: "linkedin_ads",
        kind: "ad",
        url: typeof a.url === "string" ? a.url : manualUrl,
        title: sanitizeUntrustedInline(String(a.headline ?? ""), 140) || undefined,
        text: fenceUntrustedEvidence(String(a.description ?? "").slice(0, 500), "linkedin_ad"),
        ...(typeof a.image === "string" ? { thumb: a.image } : {}),
        author: advName,
        ...(typeof a.startDate === "string" ? { date: a.startDate } : {}),
        tags: [
          typeof a.adType === "string" ? a.adType : "",
          typeof a.cta === "string" ? a.cta : "",
        ].filter(Boolean),
      })),
      le.id
    );
  } catch (err) {
    store.unknown({
      channel: "paid_linkedin",
      reason: err instanceof Error ? err.message : String(err),
      manualCheck: manualUrl,
    });
  }
}

/* ============================================================================
   Organic Social Collectors: TikTok, Instagram, YouTube, X & LinkedIn Company
   ============================================================================ */

export async function collectSocial(ctx: RemCollectorContext): Promise<void> {
  const { found, store } = ctx;
  const s = found.socials;
  const manual: Record<string, string | undefined> = {
    organic_tiktok: s.tiktok ? `https://www.tiktok.com/@${s.tiktok}` : undefined,
    organic_instagram: s.instagram ? `https://www.instagram.com/${s.instagram}/` : undefined,
    organic_youtube: s.youtube ? `https://www.youtube.com/${s.youtube}` : undefined,
    organic_x: s.x ? `https://x.com/${s.x}` : undefined,
    organic_linkedin: s.linkedin ? `https://www.linkedin.com/company/${s.linkedin}` : undefined,
  };

  if (!ctx.sc) {
    for (const [channel, url] of Object.entries(manual)) {
      store.unknown({
        channel,
        reason: url
          ? "Account found on site, but SCRAPECREATORS_API_KEY is not configured — stats unread"
          : "No account linked from the site",
        ...(url ? { manualCheck: url } : {}),
      });
    }
    return;
  }

  await discoverMissingSocials(ctx).catch(() => {});
  if (s.x && !manual.organic_x) manual.organic_x = `https://x.com/${s.x}`;
  if (s.instagram && !manual.organic_instagram) {
    manual.organic_instagram = `https://www.instagram.com/${s.instagram}/`;
  }
  if (s.linkedin && !manual.organic_linkedin) {
    manual.organic_linkedin = `https://www.linkedin.com/company/${s.linkedin}`;
  }
  if (s.youtube && !manual.organic_youtube) {
    manual.organic_youtube = `https://www.youtube.com/${s.youtube}`;
  }

  let tiktokMatchedReason: string | undefined;
  if (!s.tiktok && ctx.sc.can(6)) {
    const foundTt = await findTikTokHandle(ctx).catch(() => null);
    if (foundTt) {
      s.tiktok = foundTt.handle;
      tiktokMatchedReason = foundTt.reason;
      manual.organic_tiktok = `https://www.tiktok.com/@${foundTt.handle}`;
    }
  }

  for (const [channel, url] of Object.entries(manual)) {
    if (!url) {
      store.unknown({
        channel,
        reason: "No account linked from the website (they may still have one)",
      });
    }
  }

  await Promise.allSettled([
    s.tiktok ? collectTikTok(ctx, s.tiktok, tiktokMatchedReason) : Promise.resolve(),
    s.instagram ? collectInstagram(ctx, s.instagram) : Promise.resolve(),
    s.youtube ? collectYouTube(ctx, s.youtube) : Promise.resolve(),
    s.x ? collectX(ctx, s.x) : Promise.resolve(),
    s.linkedin ? collectLinkedinCompany(ctx, s.linkedin) : Promise.resolve(),
  ]);
}

async function discoverMissingSocials(ctx: RemCollectorContext): Promise<void> {
  const s = ctx.found.socials;
  const missing = (["x", "instagram", "linkedin", "youtube"] as const).filter((k) => !s[k]);
  if (missing.length === 0 || !ctx.sc?.can(8)) return;
  const brand = ctx.found.brandName ?? ctx.target.brand ?? "";
  const keys = [normAlphaNum(brand), normAlphaNum(ctx.target.domain?.split(".")[0])].filter(
    (k) => k.length >= 3
  );
  const siteClause: Record<(typeof missing)[number], string> = {
    x: "site:x.com",
    instagram: "site:instagram.com",
    linkedin: "site:linkedin.com/company",
    youtube: "site:youtube.com",
  };
  const res = await ctx.sc.get<{ results?: Array<{ url?: string }> }>("/v1/google/search", {
    query: `"${brand}" (${missing.map((k) => siteClause[k]).join(" OR ")})`,
  });
  const extracted = extractSocials((res?.results ?? []).map((r) => String(r.url ?? "")));
  const added: Record<string, string> = {};
  for (const k of missing) {
    const h = extracted[k];
    if (h && keys.some((key) => normAlphaNum(h).includes(key))) {
      s[k] = h;
      added[k] = h;
    }
  }
  if (Object.keys(added).length > 0) {
    ctx.store.add({
      source: "website",
      kind: "observation",
      title: `Accounts found by search (not linked from site): ${Object.entries(added)
        .map(([k, v]) => `${k} ${v}`)
        .join(", ")}`,
      url: `https://www.google.com/search?q=${encodeURIComponent(brand)}`,
      data: added,
    });
  }
}

async function findTikTokHandle(
  ctx: RemCollectorContext
): Promise<{ handle: string; reason: string } | null> {
  const brand = ctx.found.brandName ?? ctx.target.brand;
  if (!brand || !ctx.sc) return null;
  const res = await ctx.sc.get<{ user_list?: Array<{ user_info?: Record<string, unknown> }> }>(
    "/v1/tiktok/search/users",
    { query: brand }
  );
  const users = (res?.user_list ?? []).map((u) => u.user_info).filter(isObjectRecord);
  for (const [platform, handle] of [
    ["Instagram", ctx.found.socials.instagram],
    ["X", ctx.found.socials.x],
  ] as const) {
    const hit =
      handle &&
      users.find((u) => normAlphaNum(u.unique_id) === normAlphaNum(handle));
    if (hit && typeof hit.unique_id === "string") {
      return {
        handle: hit.unique_id,
        reason: `found by search; handle matches their ${platform} @${handle}`,
      };
    }
  }
  const exact = users.find(
    (u) =>
      normAlphaNum(u.nickname) === normAlphaNum(brand) &&
      Boolean(u.custom_verify) &&
      normAlphaNum(u.unique_id).includes(normAlphaNum(brand))
  );
  if (exact && typeof exact.unique_id === "string") {
    return {
      handle: exact.unique_id,
      reason: `found by search; verified account named "${sanitizeUntrustedInline(
        String(exact.nickname ?? ""),
        40
      )}" (confirm)`,
    };
  }
  return null;
}

async function collectTikTok(
  ctx: RemCollectorContext,
  handle: string,
  matchedBy?: string
): Promise<void> {
  const sc = ctx.sc!;
  const [profile, latest, popular] = await Promise.all([
    sc.get<Record<string, unknown>>("/v1/tiktok/profile", { handle }),
    sc.get<{ aweme_list?: unknown[] }>("/v3/tiktok/profile/videos", { handle }).catch(() => null),
    sc
      .get<{ aweme_list?: unknown[] }>("/v3/tiktok/profile/videos", {
        handle,
        sort_by: "popular",
      })
      .catch(() => null),
  ]);
  if (!profile) return;

  const mapVid = (v: Record<string, unknown>) => {
    const stats = isObjectRecord(v.statistics) ? v.statistics : {};
    const vidObj = isObjectRecord(v.video) ? v.video : {};
    const coverObj = isObjectRecord(vidObj.cover) ? vidObj.cover : {};
    const playObj = isObjectRecord(vidObj.play_addr) ? vidObj.play_addr : {};
    const coverUrls = Array.isArray(coverObj.url_list) ? coverObj.url_list : [];
    const playUrls = Array.isArray(playObj.url_list) ? playObj.url_list : [];
    const awemeId = String(v.aweme_id ?? "");
    return {
      id: awemeId,
      views: parseNum(stats.play_count),
      likes: parseNum(stats.digg_count),
      comments: parseNum(stats.comment_count),
      shares: parseNum(stats.share_count),
      saves: parseNum(stats.collect_count),
      created: parseNum(v.create_time),
      hook: sanitizeUntrustedInline(String(v.desc ?? ""), 160),
      isAd: Boolean(v.is_ads),
      url:
        typeof v.share_url === "string"
          ? v.share_url.split("?")[0]!
          : `https://www.tiktok.com/@${handle}/video/${awemeId}`,
      cover: typeof coverUrls[0] === "string" ? coverUrls[0] : undefined,
      play: typeof playUrls[0] === "string" ? playUrls[0] : undefined,
    };
  };

  const recent = (latest?.aweme_list ?? []).filter(isObjectRecord).map(mapVid);
  const top = (popular?.aweme_list ?? [])
    .filter(isObjectRecord)
    .map(mapVid)
    .sort((a, b) => (b.views || 0) - (a.views || 0));

  const pStats = isObjectRecord(profile.stats) ? profile.stats : {};
  const pUser = isObjectRecord(profile.user) ? profile.user : {};
  const followers = parseNum(pStats.followerCount);
  const videoCount = parseNum(pStats.videoCount);
  const pw = computePostsPerWeek(recent.map((r) => r.created));
  const medViews = computeMedian(recent.map((r) => r.views));

  const te = ctx.store.add({
    source: "tiktok",
    kind: "derivation",
    title: `TikTok @${handle}: ${fmtCompact(followers)} followers, ${fmtCompact(
      videoCount
    )} videos, ${pw ?? "?"} posts/wk, median ${fmtCompact(medViews)} views (recent)`,
    url: `https://www.tiktok.com/@${handle}`,
    data: {
      handleSource: matchedBy ?? "linked from website",
      followers: Number.isFinite(followers) ? followers : null,
      totalLikes: parseNum(pStats.heartCount),
      videos: Number.isFinite(videoCount) ? videoCount : null,
      bio: sanitizeUntrustedInline(String(pUser.signature ?? ""), 240),
      postsPerWeek: pw,
      medianViewsRecent: medViews,
      lastPostDaysAgo:
        recent.length > 0 && Number.isFinite(recent[0]!.created)
          ? Math.round(
              (Date.now() / 1000 - Math.max(...recent.map((r) => r.created || 0))) / 86_400
            )
          : null,
      sparkAdsInRecent: recent.filter((r) => r.isAd).length,
      topVideos: top.slice(0, 6).map(({ cover: _c, play: _p, ...rest }) => rest),
      recentVideos: recent.slice(0, 6).map(({ cover: _c, play: _p, ...rest }) => rest),
    },
  });

  const topIds = new Set(top.slice(0, 5).map((v) => v.id));
  addContentItems(
    ctx,
    [...top, ...recent].map((v) => ({
      id: `tiktok:${v.id}`,
      platform: "tiktok",
      kind: "video",
      url: v.url,
      ...(v.hook ? { text: v.hook } : {}),
      ...(v.cover ? { thumb: v.cover } : {}),
      ...(v.play ? { video: v.play } : {}),
      author: `@${handle}`,
      ...(Number.isFinite(v.created)
        ? { date: new Date(v.created * 1000).toISOString().slice(0, 10) }
        : {}),
      metrics: {
        ...(Number.isFinite(v.views) ? { views: v.views } : {}),
        ...(Number.isFinite(v.likes) ? { likes: v.likes } : {}),
        ...(Number.isFinite(v.comments) ? { comments: v.comments } : {}),
        ...(Number.isFinite(v.shares) ? { shares: v.shares } : {}),
      },
      tags: [topIds.has(v.id) ? "top" : "", v.isAd ? "spark ad" : ""].filter(Boolean),
    })),
    te.id
  );
}

async function collectInstagram(ctx: RemCollectorContext, handle: string): Promise<void> {
  const res = await ctx.sc!.get<Record<string, unknown>>("/v2/instagram/user/posts", { handle });
  if (!res) return;
  const rawItems = Array.isArray(res.items) ? res.items.filter(isObjectRecord) : [];
  const posts = rawItems.map((p) => {
    const caption = isObjectRecord(p.caption) ? p.caption.text : "";
    const code = typeof p.code === "string" ? p.code : "";
    return {
      id: String(p.pk ?? p.id ?? code),
      thumb: typeof p.display_uri === "string" ? p.display_uri : undefined,
      video: typeof p.video_url === "string" ? p.video_url : undefined,
      type:
        p.product_type === "clips"
          ? "reel"
          : p.product_type === "carousel_container"
          ? "carousel"
          : "image",
      likes: parseNum(p.like_count),
      comments: parseNum(p.comment_count),
      views: parseNum(p.play_count ?? p.ig_play_count ?? p.view_count),
      created: parseNum(p.taken_at),
      hook: sanitizeUntrustedInline(String(caption ?? ""), 160),
      url: code ? `https://www.instagram.com/p/${code}/` : `https://www.instagram.com/${handle}/`,
    };
  });

  const userObj = isObjectRecord(res.user) ? res.user : {};
  const followers = parseNum(userObj.follower_count);
  const avatar = typeof userObj.profile_pic_url === "string" ? userObj.profile_pic_url : undefined;
  if (avatar) ctx.found.logos.push({ url: avatar, source: "instagram", size: 320 });

  const pw = computePostsPerWeek(posts.map((p) => p.created));
  const medLikes = computeMedian(posts.map((p) => p.likes));
  const medEng = computeMedian(posts.map((p) => (p.likes || 0) + (p.comments || 0)));

  const ie = ctx.store.add({
    source: "instagram",
    kind: "derivation",
    title: `Instagram @${handle}: ${fmtCompact(followers)} followers, ${pw ?? "?"} posts/wk, median ${fmtCompact(
      medLikes
    )} likes`,
    url: `https://www.instagram.com/${handle}/`,
    data: {
      followers: Number.isFinite(followers) ? followers : null,
      bio: sanitizeUntrustedInline(String(userObj.biography ?? ""), 240),
      postsPerWeek: pw,
      formatMix: tallyStrings(posts.map((p) => p.type)),
      medianLikes: medLikes,
      engagementRate:
        followers > 0 && medEng !== null ? Math.round((medEng / followers) * 10_000) / 100 : null,
      topPosts: [...posts]
        .sort((a, b) => (b.likes || 0) - (a.likes || 0))
        .slice(0, 5)
        .map(({ thumb: _t, video: _v, ...rest }) => rest),
    },
  });

  addContentItems(
    ctx,
    posts.map((p) => ({
      id: `ig:${p.id}`,
      platform: "instagram",
      kind: p.type === "reel" ? "video" : "post",
      url: p.url,
      ...(p.hook ? { text: p.hook } : {}),
      ...(p.thumb ? { thumb: p.thumb } : {}),
      ...(p.video ? { video: p.video } : {}),
      author: `@${handle}`,
      ...(Number.isFinite(p.created)
        ? { date: new Date(p.created * 1000).toISOString().slice(0, 10) }
        : {}),
      metrics: {
        ...(Number.isFinite(p.views) ? { views: p.views } : {}),
        ...(Number.isFinite(p.likes) ? { likes: p.likes } : {}),
        ...(Number.isFinite(p.comments) ? { comments: p.comments } : {}),
      },
      tags: [p.type],
    })),
    ie.id
  );
}

async function collectYouTube(ctx: RemCollectorContext, ref: string): Promise<void> {
  const sc = ctx.sc!;
  const params = ref.startsWith("channel/")
    ? { channelId: ref.slice(8) }
    : { handle: ref.startsWith("@") ? ref.slice(1) : ref.replace(/^(c|user)\//, "") };
  const ch = await sc.get<Record<string, unknown>>("/v1/youtube/channel", params);
  if (!ch) return;
  const vids = await sc
    .get<{ videos?: unknown[] }>("/v1/youtube/channel-videos", { ...params, sort: "popular" })
    .catch(() => null);
  const vidList = (vids?.videos ?? []).filter(isObjectRecord);
  const subs = parseNum(ch.subscriberCount);

  const ye = ctx.store.add({
    source: "youtube",
    kind: "observation",
    title: `YouTube ${String(ch.handle ?? ref)}: ${fmtCompact(subs)} subscribers, ${fmtCompact(
      ch.videoCount
    )} videos, ${fmtCompact(ch.viewCount)} total views`,
    url: typeof ch.channel === "string" ? ch.channel : `https://www.youtube.com/${ref}`,
    data: {
      subscribers: Number.isFinite(subs) ? subs : ch.subscriberCount,
      videos: ch.videoCount,
      views: ch.viewCount,
      description: sanitizeUntrustedInline(String(ch.description ?? ""), 400),
      topVideos: vidList.slice(0, 6).map((v) => ({
        title: sanitizeUntrustedInline(String(v.title ?? ""), 140),
        views: parseNum(v.viewCountInt),
        published: typeof v.publishedTime === "string" ? v.publishedTime.slice(0, 10) : undefined,
        lengthSeconds: parseNum(v.lengthSeconds),
        url: v.url,
      })),
    },
  });

  addContentItems(
    ctx,
    vidList.slice(0, 12).map((v, idx) => {
      const len = parseNum(v.lengthSeconds);
      return {
        id: `yt:${String(v.id ?? idx)}`,
        platform: "youtube",
        kind: "video",
        url: typeof v.url === "string" ? v.url : `https://www.youtube.com/${ref}`,
        title: sanitizeUntrustedInline(String(v.title ?? ""), 160),
        ...(typeof v.thumbnail === "string" ? { thumb: v.thumbnail } : {}),
        ...(typeof ch.handle === "string" ? { author: ch.handle } : {}),
        metrics: {
          ...(Number.isFinite(parseNum(v.viewCountInt))
            ? { views: parseNum(v.viewCountInt) }
            : {}),
        },
        tags: [Number.isFinite(len) && len <= 60 ? "short" : "long-form"],
      };
    }),
    ye.id
  );
}

async function collectX(ctx: RemCollectorContext, handle: string): Promise<void> {
  const sc = ctx.sc!;
  const [profile, tl] = await Promise.all([
    sc.get<Record<string, unknown>>("/v1/twitter/profile", { handle }),
    sc.get<{ tweets?: unknown[] }>("/v1/twitter/user-tweets", { handle }).catch(() => null),
  ]);
  if (!profile) return;
  const legacy = isObjectRecord(profile.legacy) ? profile.legacy : {};
  const followers = parseNum(legacy.followers_count);

  const tweets = (tl?.tweets ?? []).filter(isObjectRecord).map((t) => {
    const tLeg = isObjectRecord(t.legacy) ? t.legacy : {};
    const viewsObj = isObjectRecord(t.views) ? t.views : {};
    const createdSec =
      typeof tLeg.created_at === "string" ? Date.parse(tLeg.created_at) / 1000 : NaN;
    return {
      id: String(t.rest_id ?? tLeg.id_str ?? ""),
      text: sanitizeUntrustedInline(String(tLeg.full_text ?? ""), 240),
      likes: parseNum(tLeg.favorite_count),
      reposts: parseNum(tLeg.retweet_count),
      views: parseNum(viewsObj.count),
      created: createdSec,
      url:
        typeof t.url === "string"
          ? t.url
          : `https://x.com/${handle}/status/${String(t.rest_id ?? "")}`,
    };
  });

  const pw = computePostsPerWeek(tweets.map((t) => t.created));
  const medViews = computeMedian(tweets.map((t) => t.views));

  const xe = ctx.store.add({
    source: "x",
    kind: "derivation",
    title: `X @${handle}: ${fmtCompact(followers)} followers, ${pw ?? "?"} posts/wk, median ${fmtCompact(
      medViews
    )} views`,
    url: `https://x.com/${handle}`,
    data: {
      followers: Number.isFinite(followers) ? followers : null,
      bio: sanitizeUntrustedInline(String(legacy.description ?? ""), 240),
      verified: Boolean(profile.is_blue_verified),
      postsPerWeek: pw,
      medianViews: medViews,
      topPosts: [...tweets].sort((a, b) => (b.views || 0) - (a.views || 0)).slice(0, 5),
    },
  });

  addContentItems(
    ctx,
    tweets.map((t) => ({
      id: `x:${t.id}`,
      platform: "x",
      kind: "post",
      url: t.url,
      ...(t.text ? { text: t.text } : {}),
      author: `@${handle}`,
      ...(Number.isFinite(t.created)
        ? { date: new Date(t.created * 1000).toISOString().slice(0, 10) }
        : {}),
      metrics: {
        ...(Number.isFinite(t.views) ? { views: t.views } : {}),
        ...(Number.isFinite(t.likes) ? { likes: t.likes } : {}),
        ...(Number.isFinite(t.reposts) ? { shares: t.reposts } : {}),
      },
    })),
    xe.id
  );
}

async function collectLinkedinCompany(ctx: RemCollectorContext, slug: string): Promise<void> {
  const res = await ctx.sc!.get<Record<string, unknown>>("/v1/linkedin/company", {
    url: `https://www.linkedin.com/company/${slug}`,
  });
  if (!res) return;
  if (typeof res.logo === "string" && res.logo) {
    ctx.found.logos.push({ url: res.logo, source: "linkedin", size: 200 });
  }
  const followers = parseNum(res.followers);
  const posts = Array.isArray(res.posts) ? res.posts.filter(isObjectRecord) : [];

  const lie = ctx.store.add({
    source: "linkedin",
    kind: "observation",
    title: `LinkedIn ${sanitizeUntrustedInline(String(res.name ?? slug), 60)}: ${fmtCompact(
      followers
    )} followers, ${fmtCompact(res.employeeCount)} employees on LinkedIn`,
    url: typeof res.url === "string" ? res.url : `https://www.linkedin.com/company/${slug}`,
    data: {
      followers: Number.isFinite(followers) ? followers : res.followers,
      employees: res.employeeCount,
      size: res.size,
      founded: res.founded,
      hq: res.headquarters,
      industry: res.industry,
      recentPosts: posts.slice(0, 5).map((p) => ({
        date: typeof p.datePublished === "string" ? p.datePublished.slice(0, 10) : undefined,
        text: sanitizeUntrustedInline(String(p.text ?? ""), 240),
        url: p.url,
      })),
    },
  });

  addContentItems(
    ctx,
    posts.map((p, idx) => ({
      id: `li:${String(p.id ?? p.url ?? idx)}`,
      platform: "linkedin",
      kind: "post",
      url: typeof p.url === "string" ? p.url : `https://www.linkedin.com/company/${slug}`,
      text: sanitizeUntrustedInline(String(p.text ?? ""), 500),
      author: sanitizeUntrustedInline(String(res.name ?? slug), 60),
      ...(typeof p.datePublished === "string" ? { date: p.datePublished.slice(0, 10) } : {}),
      tags: ["company page"],
    })),
    lie.id
  );
}

/* ============================================================================
   Founders, Reddit & Community Collectors
   ============================================================================ */

const FOUNDER_ROLE_RE = /\b(co-?founder|founder|ceo|chief executive)\b/i;

export function isFounderOfBrand(text: string, brand: string): boolean {
  const cleanBrand = brand.trim();
  if (!cleanBrand) return false;
  const escaped = cleanBrand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s?");
  const role =
    "(?:co-?founder|founder|ceo|chief executive officer)(?:\\s*(?:&|and|,|/)\\s*(?:co-?founder|founder|ceo|cto|coo|cpo|president))?";
  const patterns = [
    new RegExp(`${role}\\s*(?:at|of|@|,|-|–|—|\\||·)?\\s*(${escaped})`, "gi"),
    new RegExp(`(${escaped})\\s*(?:'s\\s*)?(?:-|–|—|\\||·|,)?\\s*${role}`, "gi"),
  ];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      const idx = m.index ?? 0;
      const after = text.slice(idx + m[0].length, idx + m[0].length + 24);
      const brandEnd = re === patterns[0] ? after : text.slice(idx + m[1]!.length);
      if (
        /^[A-Za-z0-9]/.test(brandEnd) ||
        /^ (?!LinkedIn\b|Inc\b|Labs\b)[A-Z][A-Za-z]*/.test(brandEnd)
      ) {
        continue;
      }
      return true;
    }
  }
  return false;
}

export async function collectFounders(ctx: RemCollectorContext): Promise<void> {
  const { store, found, target } = ctx;
  const brand = found.brandName ?? target.brand ?? "";
  await collectWikidata(ctx).catch(() => {});

  const sc = ctx.sc;
  if (sc) {
    const [liRes, snipRes] = await Promise.all([
      sc
        .get<{ results?: Array<{ url?: string; title?: string; description?: string }> }>(
          "/v1/google/search",
          { query: `"${brand}" (founder OR co-founder OR CEO) site:linkedin.com/in` }
        )
        .catch(() => null),
      sc
        .get<{ results?: Array<{ url?: string; title?: string; description?: string }> }>(
          "/v1/google/search",
          { query: `"${brand}" founders "founded by"` }
        )
        .catch(() => null),
    ]);

    for (const r of liRes?.results ?? []) {
      const urlStr = String(r.url ?? "");
      const titleStr = String(r.title ?? "");
      const descStr = String(r.description ?? "");
      if (
        !/linkedin\.com\/in\//i.test(urlStr) ||
        !(isFounderOfBrand(titleStr, brand) || isFounderOfBrand(descStr, brand))
      ) {
        continue;
      }
      const parts = titleStr.split(/\s[-–|]\s/);
      const role = parts.slice(1).find((p) => FOUNDER_ROLE_RE.test(p));
      found.founderHints.push({
        name: sanitizeUntrustedInline(parts[0] || "", 60),
        role: sanitizeUntrustedInline(role || "Founder", 60),
        source: "linkedin_search",
        linkedin: urlStr.split("?")[0],
      });
    }

    for (const r of snipRes?.results ?? []) {
      const combined = `${String(r.title ?? "")}. ${String(r.description ?? "")}`;
      if (!normAlphaNum(combined).includes(normAlphaNum(brand))) continue;
      for (const f of extractFounderNames(combined, brand)) {
        found.founderHints.push({ ...f, source: "google_snippet" });
      }
    }
  }

  for (const liUrl of found.people) {
    const rawSlug = liUrl.split("/in/")[1] || "";
    const guessedName = rawSlug
      .replace(/-[a-z0-9]{6,}$/i, "")
      .replace(/-/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
    if (guessedName) {
      found.founderHints.push({ name: guessedName, source: "site_link", linkedin: liUrl });
    }
  }

  const founders: Founder[] = mergeFounders(found.founderHints, brand);

  if (sc) {
    for (const f of founders.filter((x) => !x.linkedin && x.score >= 2).slice(0, 2)) {
      if (!sc.can(4)) break;
      const r = await sc
        .get<{ results?: Array<{ url?: string }> }>("/v1/google/search", {
          query: `"${f.name}" "${brand}" site:linkedin.com/in`,
        })
        .catch(() => null);
      const hit = (r?.results ?? [])
        .map((x) => String(x.url ?? "").split("?")[0]!)
        .find((u) => /linkedin\.com\/in\//i.test(u));
      if (hit) f.linkedin = hit;
    }

    for (const f of founders.filter((x) => Boolean(x.linkedin)).slice(0, 3)) {
      if (!sc.can(3)) break;
      const p = await sc
        .get<Record<string, unknown>>("/v1/linkedin/profile", { url: f.linkedin! })
        .catch(() => null);
      if (!p) continue;
      if (typeof p.followers === "number") f.linkedinFollowers = p.followers;
      if (!f.photo && typeof p.image === "string") f.photo = p.image;
      if (typeof p.headline === "string") f.headline = sanitizeUntrustedInline(p.headline, 160);
    }

    for (const f of founders.filter((x) => x.confidence !== "low").slice(0, 2)) {
      if (!sc.can(3)) break;
      let handle = f.x?.handle;
      const surname = normAlphaNum(f.name.split(/\s+/).pop());
      if (!handle) {
        const searchX = await sc
          .get<{ results?: Array<{ url?: string }> }>("/v1/google/search", {
            query: `"${f.name}" (site:x.com OR site:twitter.com)`,
          })
          .catch(() => null);
        handle = (searchX?.results ?? [])
          .map(
            (r) =>
              String(r.url ?? "").match(/(?:x|twitter)\.com\/([A-Za-z0-9_]{2,15})(?:[/?]|$)/i)?.[1]
          )
          .find((h) => Boolean(h && !/^(i|home|search|intent|hashtag|share)$/i.test(h)));
      }
      if (!handle) continue;
      const prof = await sc
        .get<Record<string, unknown>>("/v1/twitter/profile", { handle })
        .catch(() => null);
      const pLeg = prof && isObjectRecord(prof.legacy) ? prof.legacy : {};
      const pCore = prof && isObjectRecord(prof.core) ? prof.core : {};
      const shown = `${String(pCore.name ?? "")} ${String(pLeg.name ?? "")} ${String(
        pLeg.description ?? ""
      )}`;
      if (prof && surname && !f.x && !normAlphaNum(`${handle} ${shown}`).includes(surname)) {
        continue;
      }
      f.x = {
        handle,
        followers: typeof pLeg.followers_count === "number" ? pLeg.followers_count : undefined,
        bio: sanitizeUntrustedInline(String(pLeg.description ?? ""), 200),
      };
    }

    const lead = founders[0];
    if (lead?.x?.handle && sc.can(2)) {
      const tl = await sc
        .get<{ tweets?: unknown[] }>("/v1/twitter/user-tweets", { handle: lead.x.handle })
        .catch(() => null);
      lead.recentPosts = (tl?.tweets ?? [])
        .filter(isObjectRecord)
        .slice(0, 10)
        .map((t) => {
          const tLeg = isObjectRecord(t.legacy) ? t.legacy : {};
          const vObj = isObjectRecord(t.views) ? t.views : {};
          return {
            platform: "x" as const,
            text: sanitizeUntrustedInline(String(tLeg.full_text ?? ""), 280),
            url:
              typeof t.url === "string"
                ? t.url
                : `https://x.com/${lead.x!.handle}/status/${String(t.rest_id ?? "")}`,
            date:
              typeof tLeg.created_at === "string"
                ? new Date(tLeg.created_at).toISOString().slice(0, 10)
                : undefined,
            likes: typeof tLeg.favorite_count === "number" ? tLeg.favorite_count : undefined,
            views: Number.isFinite(parseNum(vObj.count)) ? parseNum(vObj.count) : undefined,
          };
        });
    }
  } else {
    store.unknown({
      channel: "founder_led",
      reason:
        "SCRAPECREATORS_API_KEY not configured — founder names from free sources only; audience/posting not checked",
      manualCheck: `https://www.google.com/search?q=${encodeURIComponent(
        `"${brand}" founder site:linkedin.com/in`
      )}`,
    });
  }

  const fmtFounder = (f: Founder) =>
    `${f.name}${f.role ? ` (${f.role})` : ""}${
      f.linkedinFollowers ? ` · ${f.linkedinFollowers.toLocaleString("en-US")} LI followers` : ""
    }${f.x?.followers ? ` · X ${f.x.followers.toLocaleString("en-US")}` : ""}${
      f.confidence === "low" ? " [weak match]" : ""
    }`;

  store.add({
    source: "founders",
    kind: "observation",
    title: founders.length
      ? `Founders/leaders: ${founders.slice(0, 4).map(fmtFounder).join("; ")}`
      : "No founder names found",
    url: `https://www.google.com/search?q=${encodeURIComponent(`"${brand}" founder`)}`,
    data: founders,
  });
}

const SELF_PROMO_RE =
  /\b(?:i|we) (?:just )?(?:built|made|created|launched|developed|shipped)\b|\bmy (?:app|startup|tool|side ?project|product|saas)\b|\bfeedback on my\b/i;
const COMPARISON_RE =
  /\bvs\.?\b|\bversus\b|alternative|better than|switch(?:ed|ing)? (?:from|to)|compared? to|instead of/i;
const ASK_RE =
  /recommend|suggestions?|best .{0,30}(?:app|tool|software)|looking for|which .{0,20}should|anyone (?:use|tried)/i;

export function isRedditAffiliated(
  text: string,
  author: string,
  brand: string,
  founderKeys: string[] = []
): boolean {
  const a = normAlphaNum(author);
  if (normAlphaNum(brand).length >= 4 && a.includes(normAlphaNum(brand))) return true;
  if (founderKeys.some((k) => k.length >= 5 && a.includes(k))) return true;
  const escaped = brand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "[\\s-]?");
  return [
    new RegExp(
      `\\b(?:i|we)(?: just| finally| recently)? (?:built|made|created|launched|developed|shipped|run|started|founded) ${escaped}\\b`,
      "i"
    ),
    new RegExp(
      `\\b(?:co-?founder|founder|ceo|dev|developer|maker|creator|team) (?:of|at|behind|from) ${escaped}\\b`,
      "i"
    ),
    new RegExp(`\\b${escaped} (?:co-?founder|founder|dev|team|ceo) here\\b`, "i"),
  ].some((re) => re.test(text));
}

export function mentionsBrandWordBoundary(
  text: string,
  brand: string,
  domain?: string
): boolean {
  const lower = text.toLowerCase();
  if (domain && lower.includes(domain.toLowerCase())) return true;
  const escaped = brand
    .toLowerCase()
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\s+/g, "[\\s-]?");
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(lower);
}

function walkRedditComments(
  list: unknown[],
  visit: (c: Record<string, unknown>) => void,
  depth = 0
): void {
  if (!Array.isArray(list) || depth > 6) return;
  for (const item of list) {
    if (!isObjectRecord(item)) continue;
    visit(item);
    const replies = item.replies;
    const childList = Array.isArray(replies)
      ? replies
      : isObjectRecord(replies) && Array.isArray(replies.items)
      ? replies.items
      : isObjectRecord(replies) && Array.isArray(replies.comments)
      ? replies.comments
      : [];
    walkRedditComments(childList, visit, depth + 1);
  }
}

export async function collectReddit(ctx: RemCollectorContext): Promise<void> {
  const { store, found, target } = ctx;
  const brand = found.brandName ?? target.brand ?? target.domain ?? "";
  const domain = target.domain;
  const q = encodeURIComponent(brand);

  if (!ctx.sc) {
    store.unknown({
      channel: "reddit_marketing",
      reason: "SCRAPECREATORS_API_KEY not configured — Reddit not checked",
      manualCheck: `https://www.reddit.com/search/?q=${q}`,
    });
    return;
  }

  const sc = ctx.sc;
  const ownGuess = found.socials.reddit ?? brand.replace(/[^A-Za-z0-9_]/g, "");
  const founderKeys = found.founderHints
    .map((h) => normAlphaNum(h.name.split(/\s+/).pop()))
    .filter((k) => k.length >= 5);
  const label = domain?.split(".")[0];

  const [byBrand, byDomain, topYear, googleReddit, subDetails] = await Promise.all([
    sc.get<{ posts?: unknown[] }>("/v1/reddit/search", { query: `"${brand}"` }).catch(() => null),
    domain
      ? sc
          .get<{ posts?: unknown[] }>("/v1/reddit/search", {
            query: label && normAlphaNum(label) !== normAlphaNum(brand) ? `${domain} OR ${label}` : domain,
          })
          .catch(() => null)
      : Promise.resolve(null),
    sc.can(6)
      ? sc
          .get<{ posts?: unknown[] }>("/v1/reddit/search", {
            query: `"${brand}"`,
            sort: "top",
            timeframe: "year",
          })
          .catch(() => null)
      : Promise.resolve(null),
    sc.can(6)
      ? sc
          .get<{ results?: Array<{ title?: string; url?: string; description?: string }> }>(
            "/v1/google/search",
            { query: `site:reddit.com "${brand}"` }
          )
          .catch(() => null)
      : Promise.resolve(null),
    ownGuess.length >= 3 && sc.can(6)
      ? sc
          .get<Record<string, unknown>>("/v1/reddit/subreddit/details", { subreddit: ownGuess })
          .catch(() => null)
      : Promise.resolve(null),
  ]);

  const seenIds = new Set<string>();
  const posts: Array<{
    id: string;
    subreddit: string;
    title: string;
    author: string;
    score: number;
    comments: number;
    date?: string;
    url: string;
    selfPromo: boolean;
    affiliated: boolean;
    comparison: boolean;
  }> = [];

  for (const raw of [
    ...(byBrand?.posts ?? []),
    ...(byDomain?.posts ?? []),
    ...(topYear?.posts ?? []),
  ]) {
    if (!isObjectRecord(raw) || !raw.id) continue;
    const id = String(raw.id);
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    const title = String(raw.title ?? "");
    const selftext = String(raw.selftext ?? "");
    const fullText = `${title}\n${selftext}`;
    if (!mentionsBrandWordBoundary(fullText, brand, domain)) continue;
    const author = String(raw.author ?? "unknown");
    posts.push({
      id,
      subreddit: String(raw.subreddit ?? ""),
      title: sanitizeUntrustedInline(title, 180),
      author,
      score: typeof raw.score === "number" ? raw.score : 0,
      comments: typeof raw.num_comments === "number" ? raw.num_comments : 0,
      ...(typeof raw.created_at_iso === "string"
        ? { date: raw.created_at_iso.slice(0, 10) }
        : {}),
      url:
        typeof raw.url === "string" && raw.url.startsWith("http")
          ? raw.url
          : `https://www.reddit.com${String(raw.permalink ?? "")}`,
      selfPromo: SELF_PROMO_RE.test(fullText),
      affiliated: isRedditAffiliated(fullText, author, brand, founderKeys),
      comparison: COMPARISON_RE.test(title),
    });
  }

  const brandComments: Array<{
    author: string;
    score: number;
    body: string;
    affiliated: boolean;
    thread: string;
    url?: string;
    date?: string;
  }> = [];

  const topCommented = [...posts].sort((a, b) => b.comments - a.comments).slice(0, 3);
  await Promise.all(
    topCommented.map(async (t) => {
      if (!sc.can(3)) return;
      const res = await sc
        .get<{ comments?: unknown[] }>("/v1/reddit/post/comments", { url: t.url })
        .catch(() => null);
      walkRedditComments(res?.comments ?? [], (c) => {
        const body = String(c.body ?? "");
        if (!mentionsBrandWordBoundary(body, brand, domain)) return;
        const author = String(c.author ?? "unknown");
        brandComments.push({
          author,
          score: typeof c.score === "number" ? c.score : 0,
          body: fenceUntrustedEvidence(body.slice(0, 280), "reddit_comment"),
          affiliated: isRedditAffiliated(body, author, brand, founderKeys),
          thread: t.title,
          ...(typeof c.url === "string" ? { url: c.url } : {}),
          ...(typeof c.created_at_iso === "string"
            ? { date: c.created_at_iso.slice(0, 10) }
            : {}),
        });
      });
    })
  );

  const affiliatedPosts = posts.filter((p) => p.affiliated);
  const affiliatedComments = brandComments.filter((c) => c.affiliated);
  const organicComments = brandComments
    .filter((c) => !c.affiliated)
    .sort((a, b) => b.score - a.score);

  const ownSub =
    subDetails && typeof subDetails.display_name === "string"
      ? {
          name: subDetails.display_name,
          weeklyActive:
            typeof subDetails.weekly_active_users === "number"
              ? subDetails.weekly_active_users
              : null,
          linkedFromSite: Boolean(found.socials.reddit),
        }
      : null;

  const re1 = store.add({
    source: "reddit",
    kind: "derivation",
    title: `Reddit marketing: ${affiliatedPosts.length} brand/founder posts, ${affiliatedComments.length} brand/founder replies in big threads`,
    url: `https://www.reddit.com/search/?q=${q}`,
    data: {
      affiliatedPosts: affiliatedPosts.slice(0, 8),
      affiliatedComments: affiliatedComments.slice(0, 8),
      launchPosts: posts.filter((p) => p.selfPromo).slice(0, 6),
      ownSubreddit: ownSub,
    },
  });

  store.add({
    source: "reddit",
    kind: "observation",
    title: `Reddit mentions: ${posts.length} threads naming ${brand}, ${
      posts.filter((p) => p.comparison).length
    } comparison threads, ${organicComments.length} organic mentions in comments`,
    url: `https://www.reddit.com/search/?q=${q}`,
    data: {
      subreddits: tallyStrings(posts.map((p) => p.subreddit)),
      topThreads: [...posts].sort((a, b) => b.score - a.score).slice(0, 8),
      comparisonThreads: posts.filter((p) => p.comparison).slice(0, 6),
      askThreads: posts.filter((p) => ASK_RE.test(p.title)).slice(0, 6),
      organicMentions: organicComments.slice(0, 8),
    },
  });

  const ranking = (googleReddit?.results ?? [])
    .filter((r) => /reddit\.com\/r\//i.test(String(r.url ?? "")))
    .slice(0, 8)
    .map((r) => ({
      title: sanitizeUntrustedInline(String(r.title ?? ""), 140),
      url: String(r.url ?? ""),
      snippet: sanitizeUntrustedInline(String(r.description ?? ""), 180),
    }));
  if (ranking.length > 0) {
    store.add({
      source: "reddit",
      kind: "observation",
      title: `Reddit threads ranking on Google for "${brand}": ${ranking.length}`,
      url: `https://www.google.com/search?q=${encodeURIComponent(`site:reddit.com "${brand}"`)}`,
      data: ranking,
    });
  }

  addContentItems(
    ctx,
    posts.slice(0, 15).map((p) => ({
      id: `reddit:${p.id}`,
      platform: "reddit",
      kind: "thread",
      url: p.url,
      title: p.title,
      author: `u/${p.author} · r/${p.subreddit}`,
      ...(p.date ? { date: p.date } : {}),
      metrics: { score: p.score, comments: p.comments },
      tags: [
        p.affiliated ? "brand/founder post" : "",
        p.comparison ? "comparison" : "",
      ].filter(Boolean),
    })),
    re1.id
  );
}

export async function collectCommunity(ctx: RemCollectorContext): Promise<void> {
  const { store, found, target } = ctx;
  const brand = found.brandName ?? target.brand ?? "";
  if (!ctx.sc) {
    store.unknown({
      channel: "community",
      reason: "SCRAPECREATORS_API_KEY not configured — Reddit/Product Hunt skipped",
      manualCheck: `https://www.reddit.com/search/?q=${encodeURIComponent(target.domain ?? brand)}`,
    });
    await collectReddit(ctx);
    return;
  }

  const [, ph] = await Promise.all([
    collectReddit(ctx).catch(() => {}),
    ctx.sc.can(2)
      ? ctx.sc
          .get<{ results?: Array<{ url?: string; title?: string; description?: string }> }>(
            "/v1/google/search",
            { query: `site:producthunt.com/products ${brand}` }
          )
          .catch(() => null)
      : Promise.resolve(null),
  ]);

  const phHits = (ph?.results ?? [])
    .filter((r) => {
      const u = String(r.url ?? "");
      if (!/producthunt\.com\/products\//i.test(u)) return false;
      const slug = u.split("/products/")[1] || "";
      const firstTitle = String(r.title ?? "").split(/[:|-]/)[0] || "";
      return (
        normAlphaNum(slug).includes(normAlphaNum(brand)) ||
        normAlphaNum(firstTitle) === normAlphaNum(brand)
      );
    })
    .slice(0, 3);

  if (phHits.length > 0 || found.socials.producthunt) {
    store.add({
      source: "producthunt",
      kind: "observation",
      title: `Product Hunt presence: ${
        phHits.map((r) => sanitizeUntrustedInline(String(r.title ?? ""), 60)).join("; ") ||
        found.socials.producthunt
      }`,
      url: phHits[0]?.url ?? `https://www.producthunt.com/products/${found.socials.producthunt}`,
      data: phHits.map((r) => ({
        title: sanitizeUntrustedInline(String(r.title ?? ""), 120),
        url: String(r.url ?? ""),
        snippet: sanitizeUntrustedInline(String(r.description ?? ""), 200),
      })),
    });
  }
}
