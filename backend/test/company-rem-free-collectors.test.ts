import * as zlib from "node:zlib";
import { describe, expect, test } from "bun:test";
import {
  analyzeSitemap,
  collectAppleAds,
  collectAppStore,
  collectHackerNews,
  collectSeo,
  collectWayback,
  collectWebsite,
  collectWikidata,
  mergeFounders,
  parseRobots,
  type RemCollectorContext,
} from "../src/company/rem/collectors-free";
import { EvidenceStore, parseTarget } from "../src/company/rem/types";

const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];

function makeCtx(
  input: string,
  fetchHandler: (url: URL) => Response | Promise<Response>,
  renderSpaHtml?: (url: string) => Promise<string | null>
): RemCollectorContext {
  return {
    target: parseTarget(input),
    store: new EvidenceStore(),
    found: {
      socials: {},
      people: [],
      appStoreIds: [],
      playIds: [],
      logos: [],
      founderHints: [],
    },
    content: [],
    sc: null,
    http: {
      resolveDns: publicDns,
      fetchImpl: (async (rawUrl: string | URL | Request) => {
        const u = new URL(typeof rawUrl === "string" ? rawUrl : rawUrl.toString());
        return await fetchHandler(u);
      }) as unknown as typeof fetch,
    },
    ...(renderSpaHtml ? { renderSpaHtml } : {}),
  };
}

describe("REM Phase 2.2 — Keyless Free Collectors, Playwright SPA Fallback & Robots/Sitemap Fixes", () => {
  test("collectWebsite falls back to browser DOM renderer on empty SPA shells and unpacks GTM containers", async () => {
    let browserFallbackCalled = 0;
    const ctx = makeCtx(
      "pulseapp.io",
      (u) => {
        if (u.hostname === "pulseapp.io" && u.pathname === "/") {
          return new Response(
            `<!doctype html><html><head><title>PulseApp</title></head><body><div id="root"></div><script type="module" src="/main.js"></script></body></html>`,
            { status: 200, headers: { "Content-Type": "text/html" } }
          );
        }
        if (u.hostname === "pulseapp.io" && u.pathname === "/pricing") {
          return new Response(
            `<html><body><h1>Pricing</h1><p>Free plan or $49/seat/mo billed annually.</p></body></html>`,
            { status: 200, headers: { "Content-Type": "text/html" } }
          );
        }
        if (u.hostname === "www.googletagmanager.com") {
          return new Response(
            `fbq('init', '9988776655'); ttq.load('TIKTOK1234567890'); posthog.init('phc_123');`,
            { status: 200, headers: { "Content-Type": "application/javascript" } }
          );
        }
        return new Response("Not Found", { status: 404 });
      },
      async () => {
        browserFallbackCalled += 1;
        return `<!doctype html><html><head><title>PulseApp — Automated Revenue</title><script src="https://www.googletagmanager.com/gtm.js?id=GTM-XYZ999"></script></head><body><h1>Close Every Deal Automatically</h1><p>Trusted by 2,500+ teams worldwide.</p><a href="/pricing" class="btn">Start free trial</a><a href="https://x.com/pulseapp">X</a></body></html>`;
      }
    );

    await collectWebsite(ctx);
    expect(browserFallbackCalled).toBe(1);
    expect(ctx.found.brandName).toBe("PulseApp");
    expect(ctx.found.socials.x).toBe("pulseapp");

    const homeEv = ctx.store.find("website", "Homepage positioning:");
    expect(homeEv?.title).toContain("Close Every Deal Automatically");

    const trackingEv = ctx.store.find("tracking", "Ad/attribution pixels:");
    expect(trackingEv?.title).toContain("Meta Pixel");
    expect(trackingEv?.title).toContain("TikTok Pixel");

    const pricingEv = ctx.store.find("website", "Monetization:");
    expect(pricingEv?.title).toContain("free plan");
    expect(pricingEv?.title).toContain("$49/seat");
  });

  test("parseRobots honors User-agent: * Disallow: / and collectSeo crawls compressed .xml.gz sitemaps", async () => {
    const robots = parseRobots(`
      User-agent: *
      Disallow: /

      User-agent: PerplexityBot
      Allow: /

      Sitemap: https://acme.io/sitemap.xml.gz
    `);
    expect(robots.aiBots.GPTBot).toBe("blocked");
    expect(robots.aiBots.ClaudeBot).toBe("blocked");
    expect(robots.aiBots.PerplexityBot).toBe("allowed");

    const urlsXml = Array.from({ length: 45 }, (_, i) =>
      `<url><loc>https://acme.io/integrations/tool-${i}</loc><lastmod>${new Date().toISOString()}</lastmod></url>`
    ).join("");
    const gz = zlib.gzipSync(
      Buffer.from(`<?xml version="1.0"?><urlset>${urlsXml}</urlset>`, "utf-8")
    );

    const ctx = makeCtx("acme.io", (u) => {
      if (u.pathname === "/robots.txt") {
        return new Response(`User-agent: GPTBot\nDisallow: /\nSitemap: https://acme.io/sitemap.xml.gz\n`, {
          status: 200,
        });
      }
      if (u.pathname === "/llms.txt") {
        return new Response(`# Acme\n> Developer workflow platform`, { status: 200 });
      }
      if (u.pathname === "/sitemap.xml.gz") {
        return new Response(gz, { status: 200, headers: { "Content-Type": "application/gzip" } });
      }
      return new Response("404", { status: 404 });
    });

    await collectSeo(ctx);
    const smEv = ctx.store.find("seo", "Sitemap:");
    expect(smEv?.title).toContain("45 URLs");
    expect(smEv?.title).toContain("1 programmatic page families");

    const aiEv = ctx.store.find("seo", "AI-search stance:");
    expect(aiEv?.title).toContain("has llms.txt");
    expect(aiEv?.title).toContain("GPTBot");

    const directAnalysis = analyzeSitemap([
      { loc: "https://acme.io/en/acme-vs-linear" },
      { loc: "https://acme.io/fr/linear-alternatives" },
    ]);
    expect(directAnalysis.locales).toEqual(["en", "fr"]);
    expect(directAnalysis.patterns.comparison).toBe(1);
    expect(directAnalysis.patterns.alternatives).toBe(1);
  });

  test("collectAppStore, collectAppleAds, collectWayback, collectHackerNews, collectWikidata & mergeFounders run key-free", async () => {
    const ctx = makeCtx("https://apps.apple.com/us/app/cal-ai/id6480417616", (u) => {
      if (u.hostname === "itunes.apple.com") {
        return Response.json({
          results: [
            {
              trackId: 6480417616,
              trackName: "Cal AI",
              trackViewUrl: "https://apps.apple.com/us/app/cal-ai/id6480417616",
              sellerName: "Zach Yadegari",
              sellerUrl: "https://calai.app",
              userRatingCount: 85000,
              averageUserRating: 4.84,
              artworkUrl512: "https://is1-ssl.mzstatic.com/icon.png",
            },
          ],
        });
      }
      if (u.hostname === "adrepository.apple.com") {
        if (u.pathname.endsWith("/ad-repository-ads")) {
          return Response.json({
            pagination: { totalResults: 12 },
            dataStartDate: "2026-01-01",
            dataEndDate: "2026-12-01",
            data: [
              {
                adId: "ad-1",
                appId: 6480417616,
                appName: "Cal AI",
                developerId: 1,
                developerName: "Cal AI Inc",
                placement: "APPSTORE_SEARCH_RESULTS",
                format: "ICON_PLUS_ASSETS",
                countryOrRegion: "DE",
                firstImpressionDate: "2026-09-01",
                lastImpressionDate: "2026-11-30",
                adBanner: { subtitle: "Snap a photo, track calories" },
              },
            ],
          });
        }
        return Response.json({ data: [{ id: 999999, name: "Cal AI Clone" }] });
      }
      if (u.hostname === "web.archive.org") {
        if (u.pathname.startsWith("/cdx/")) {
          return Response.json([
            ["timestamp", "statuscode"],
            ["20250101000000", "200"],
            ["20261101000000", "200"],
          ]);
        }
        return new Response(`<html><head><title>Cal AI Archive</title></head><body><h1>Track Macros by Photo</h1></body></html>`);
      }
      if (u.hostname === "hn.algolia.com") {
        return Response.json({
          nbHits: 2,
          hits: [
            {
              objectID: "41000000",
              title: "Show HN: Cal AI – Photo calorie tracker",
              points: 185,
              num_comments: 74,
              created_at: "2026-03-10T12:00:00Z",
            },
          ],
        });
      }
      if (u.hostname === "www.wikidata.org") {
        if (u.searchParams.get("action") === "wbsearchentities") {
          return Response.json({ search: [{ id: "Q12345" }] });
        }
        const ids = u.searchParams.get("ids") || "";
        if (ids.includes("Q12345")) {
          return Response.json({
            entities: {
              Q12345: {
                labels: { en: { value: "Cal AI" } },
                claims: {
                  P856: [{ mainsnak: { datavalue: { value: "https://calai.app" } } }],
                  P112: [{ mainsnak: { datavalue: { value: { id: "Q999" } } } }],
                },
              },
            },
          });
        }
        return Response.json({
          entities: {
            Q999: {
              labels: { en: { value: "Zach Yadegari" } },
              claims: {
                P2002: [{ mainsnak: { datavalue: { value: "zachyadegari" } } }],
              },
            },
          },
        });
      }
      return new Response("404", { status: 404 });
    });

    await collectAppStore(ctx);
    expect(ctx.target.domain).toBe("calai.app");
    expect(ctx.store.find("appstore", "App Store:")?.title).toContain("85,000 ratings");

    await Promise.all([
      collectAppleAds(ctx),
      collectWayback(ctx),
      collectHackerNews(ctx),
      collectWikidata(ctx),
    ]);

    expect(ctx.store.find("apple_ads", "Apple Search Ads: 12")?.title).toContain("1 of 1 sampled");
    expect(ctx.content).toHaveLength(1);
    expect(ctx.store.find("wayback", "Homepage history:")?.title).toContain("2 monthly snapshots");
    expect(ctx.store.find("hackernews", "Hacker News:")?.title).toContain("has Show HN launch");
    expect(ctx.store.find("wikidata", "Wikidata:")?.title).toContain("Zach Yadegari");

    // Verify single google_snippet stays low confidence (score = 1) while wikidata+appstore hits high (score = 4)
    const merged = mergeFounders(
      [
        ...ctx.found.founderHints,
        { name: "Babak Hassibi", source: "google_snippet" },
      ],
      "Cal AI"
    );
    expect(merged.find((f) => f.name === "Zach Yadegari")?.confidence).toBe("high");
    expect(merged.find((f) => f.name === "Babak Hassibi")?.confidence).toBe("low");
  });
});
