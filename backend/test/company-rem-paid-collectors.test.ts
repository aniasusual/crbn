import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getDailySpendSummary } from "../src/company/governance-service";
import type { RemCollectorContext } from "../src/company/rem/collectors-free";
import {
  appStoreLinkStats,
  collectCommunity,
  collectFounders,
  collectPaid,
  collectSocial,
} from "../src/company/rem/collectors-paid";
import {
  ScrapeCreatorsClient,
  resolveScrapeCreatorsCredentials,
} from "../src/company/rem/scrapecreators";
import { EvidenceStore, parseTarget } from "../src/company/rem/types";

describe("REM Phase 2.3 — Hybrid ScrapeCreators Key Resolver, Atomic Credit Cap & Paid Collectors", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-rem-paid-test-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("resolves Vault key ahead of Platform key and falls back to 0-key mode", async () => {
    // 1. Neither key -> 0-key free mode
    const none = await resolveScrapeCreatorsCredentials({
      projectPath: tempDir,
      env: {},
    });
    expect(none).toEqual({ apiKey: null, source: "none" });

    // 2. Platform key resolved when Vault is empty
    const plat = await resolveScrapeCreatorsCredentials({
      projectPath: tempDir,
      env: { CRBN_SCRAPECREATORS_API_KEY: "plat_sc_key" },
    });
    expect(plat).toEqual({ apiKey: "plat_sc_key", source: "platform" });

    // 3. Founder Vault key overrides Platform key
    const vaultDir = path.join(tempDir, ".80degrees", "vault", "00-charter");
    await fs.mkdir(vaultDir, { recursive: true });
    await fs.writeFile(
      path.join(vaultDir, "SECRETS.env"),
      'SCRAPECREATORS_API_KEY="vault_sc_key_999"\n',
      "utf-8"
    );
    const vault = await resolveScrapeCreatorsCredentials({
      projectPath: tempDir,
      env: { CRBN_SCRAPECREATORS_API_KEY: "plat_sc_key" },
    });
    expect(vault).toEqual({ apiKey: "vault_sc_key_999", source: "vault" });

  });

  test("enforces atomic credit ceiling under concurrent Promise.all calls, caches for 24h, and records spend strictly for user vault API keys", async () => {
    let networkHits = 0;
    const gate = Promise.withResolvers<void>();
    const sc = new ScrapeCreatorsClient({
      apiKey: "plat_key",
      keySource: "platform",
      budget: 3,
      projectPath: tempDir,
      fetchImpl: (async (url: string | URL | Request) => {
        networkHits += 1;
        await gate.promise;
        return Response.json({ url: String(url), ok: true });
      }) as unknown as typeof fetch,
    });

    // Launch 8 concurrent distinct requests while gate holds all 3 reserved slots open
    const batchPromise = Promise.all(
      Array.from({ length: 8 }, (_, idx) => sc.get("/v1/google/search", { query: `q-${idx}` }))
    );
    gate.resolve();
    const results = await batchPromise;
    const succeeded = results.filter((r) => r !== null);
    expect(succeeded).toHaveLength(3);
    expect(sc.spent).toBe(3);
    expect(networkHits).toBe(3);

    // Repeat cached query `q-0` -> served from 24h project disk cache with 0 extra credits even at ceiling
    const cachedHit = await sc.get<{ ok: boolean }>("/v1/google/search", { query: "q-0" });
    expect(cachedHit?.ok).toBe(true);
    expect(sc.spent).toBe(3);
    expect(networkHits).toBe(3);

    // Platform-owned key does NOT bill the user's API key spend ledger
    const platformRecordedUsd = await sc.flushPlatformSpend(tempDir, "growth");
    expect(platformRecordedUsd).toBe(0);
    expect((await getDailySpendSummary(tempDir)).total_usd).toBe(0);

    // User's own Vault API key DOES record exact API key cost
    const vaultSc = new ScrapeCreatorsClient({
      apiKey: "user_vault_key",
      keySource: "vault",
      budget: 3,
      fetchImpl: (async (url: string | URL | Request) =>
        Response.json({ url: String(url), ok: true })) as unknown as typeof fetch,
    });
    await vaultSc.get("/v1/google/search", { query: "vault-1" });
    await vaultSc.get("/v1/google/search", { query: "vault-2" });
    await vaultSc.get("/v1/google/search", { query: "vault-3" });
    const vaultRecordedUsd = await vaultSc.flushPlatformSpend(tempDir, "growth");
    expect(vaultRecordedUsd).toBe(0.006);
    const summary = await getDailySpendSummary(tempDir);
    expect(summary.total_usd).toBe(0.006);
    expect(summary.company_llm_usd).toBe(0.006);
  });

  test("extracts 60d+ Meta proven winners, App Store ppid/ct forensics, social cadence, founders, and affiliated Reddit threads", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const ninetyDaysAgoSec = nowSec - 90 * 86_400;

    const sc = new ScrapeCreatorsClient({
      apiKey: "vault_key",
      keySource: "vault",
      budget: 50,
      projectPath: tempDir,
      fetchImpl: (async (rawUrl: string | URL | Request) => {
        const u = new URL(typeof rawUrl === "string" ? rawUrl : rawUrl.toString());
        if (u.pathname === "/v1/facebook/adLibrary/search/companies") {
          return Response.json({
            searchResults: [{ page_id: "pg_1", name: "Cal AI", ig_username: "calai" }],
          });
        }
        if (u.pathname === "/v1/facebook/adLibrary/company/ads") {
          return Response.json({
            searchResultsCount: 42,
            results: [
              {
                ad_archive_id: "meta_winner_1",
                page_name: "Cal AI",
                is_active: true,
                start_date: ninetyDaysAgoSec,
                start_date_string: "2026-09-01",
                collation_count: 6,
                publisher_platform: ["instagram", "facebook"],
                snapshot: {
                  display_format: "VIDEO",
                  title: "Track Macros With 1 Photo",
                  body: { text: "POV: you stopped weighing chicken breast." },
                  cta_text: "Download",
                  link_url:
                    "https://apps.apple.com/us/app/cal-ai/id6480417616?ppid=cpp-keto&ct=meta_ugc_q4&pt=12345",
                  videos: [{ video_hd_url: "https://cdn.example.com/ad.mp4" }],
                },
              },
            ],
          });
        }
        if (u.pathname === "/v1/google/company/ads") {
          return Response.json({ number_of_ads_estimate: 5, ads: [] });
        }
        if (u.pathname === "/v1/linkedin/ads/search") {
          return Response.json({ ads: [] });
        }
        if (u.pathname === "/v1/tiktok/profile") {
          return Response.json({
            stats: { followerCount: 120000, videoCount: 85, heartCount: 2400000 },
            user: { signature: "Snap your meal" },
          });
        }
        if (u.pathname === "/v3/tiktok/profile/videos") {
          return Response.json({
            aweme_list: [
              {
                aweme_id: "tt_1",
                create_time: nowSec - 7 * 86_400,
                desc: "POV: tracking macros in 3 seconds",
                is_ads: true,
                statistics: { play_count: 450000, digg_count: 22000, comment_count: 310, share_count: 900 },
              },
              {
                aweme_id: "tt_2",
                create_time: nowSec - 2 * 86_400,
                desc: "Testing restaurant calories",
                is_ads: false,
                statistics: { play_count: 150000, digg_count: 8000, comment_count: 110, share_count: 200 },
              },
            ],
          });
        }
        if (u.pathname === "/v1/reddit/search") {
          return Response.json({
            posts: [
              {
                id: "rd_1",
                subreddit: "loseit",
                title: "Cal AI vs MyFitnessPal — honest comparison",
                selftext: "I built Cal AI to make photo logging faster.",
                author: "zachyadegari",
                score: 142,
                num_comments: 38,
                permalink: "/r/loseit/comments/rd_1/cal_ai_vs_mfp/",
              },
            ],
          });
        }
        if (u.pathname === "/v1/reddit/post/comments") {
          return Response.json({
            comments: [
              {
                author: "happy_user",
                score: 29,
                body: "Switched to Cal AI last month and love it.",
              },
            ],
          });
        }
        return Response.json({});
      }) as unknown as typeof fetch,
    });

    const ctx: RemCollectorContext = {
      target: parseTarget("calai.app"),
      store: new EvidenceStore(),
      found: {
        brandName: "Cal AI",
        socials: { instagram: "calai", tiktok: "calai" },
        people: [],
        appStoreIds: ["6480417616"],
        playIds: [],
        logos: [],
        founderHints: [{ name: "Zach Yadegari", role: "Founder & CEO", source: "jsonld" }],
      },
      content: [],
      sc,
      http: {
        resolveDns: async () => [{ address: "93.184.216.34", family: 4 }],
        fetchImpl: (async () => Response.json({})) as unknown as typeof fetch,
      },
    };

    await Promise.all([
      collectPaid(ctx),
      collectSocial(ctx),
      collectFounders(ctx),
      collectCommunity(ctx),
    ]);

    const metaEv = ctx.store.find("meta_ads", "Meta ads:");
    expect(metaEv?.title).toContain("42 ads in library");
    expect(ctx.content.find((c) => c.id === "meta:meta_winner_1")?.tags).toContain(
      "proven (60d+)"
    );

    const linkForensics = appStoreLinkStats([
      "https://apps.apple.com/us/app/cal-ai/id6480417616?ppid=cpp-keto&ct=meta_ugc_q4&pt=12345",
    ]);
    expect(linkForensics.customProductPages).toEqual({ "cpp-keto": 1 });
    expect(linkForensics.campaignTokens).toEqual({ meta_ugc_q4: 1 });

    const ttEv = ctx.store.find("tiktok", "TikTok @calai:");
    expect(ttEv?.title).toContain("120K followers");

    const rdEv = ctx.store.find("reddit", "Reddit marketing:");
    expect(rdEv?.title).toContain("1 brand/founder posts");
  });
});
