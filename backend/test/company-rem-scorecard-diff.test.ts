import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { enrichLead } from "../src/company/leads-service";
import { runCompanyResearch } from "../src/company/research-service";

describe("REM Phase 2.4 — 21-Channel Scorecard, Pixel Likely Fallback, Multi-Run Diff & Lead Enrichment", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-rem-scorecard-test-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("computes deterministic 21-channel scorecard (with pixel-to-likely fallback), persists runs per project, and diffs two runs", async () => {
    let runNumber = 1;
    const mockFetch = (async (rawUrl: string | URL | Request) => {
      const u = new URL(typeof rawUrl === "string" ? rawUrl : rawUrl.toString());
      if (u.hostname === "linear.app" && u.pathname === "/") {
        const h1 =
          runNumber === 1
            ? "Linear is a purpose-built tool for planning products"
            : "Linear is the AI-native system for modern software development";
        return new Response(
          `<!doctype html><html><head>
            <title>Linear — Plan and build</title>
            <script src="https://www.googletagmanager.com/gtm.js?id=GTM-LIN001"></script>
          </head><body>
            <h1>${h1}</h1>
            <a href="/pricing" class="btn">Get started</a>
            <a href="/contact-sales">Contact sales</a>
          </body></html>`,
          { status: 200 }
        );
      }
      if (u.hostname === "www.googletagmanager.com") {
        // Install TikTok & Meta pixels inside GTM without ScrapeCreators key -> should score "likely" (1/3)
        return new Response(
          `fbq('init', '111222333444'); ttq.load('TIKTOK999999999'); rb2b.com/rb2b.js; app.loops.so/track.js`,
          { status: 200 }
        );
      }
      if (u.hostname === "linear.app" && u.pathname === "/robots.txt") {
        return new Response(`Sitemap: https://linear.app/sitemap.xml\n`, { status: 200 });
      }
      if (u.hostname === "linear.app" && u.pathname === "/llms.txt") {
        return new Response(`# Linear\n> Product development platform`, { status: 200 });
      }
      if (u.hostname === "linear.app" && u.pathname === "/sitemap.xml") {
        const count = runNumber === 1 ? 50 : 120;
        const locs = Array.from(
          { length: count },
          (_, i) => `<url><loc>https://linear.app/integrations/app-${i}</loc></url>`
        ).join("");
        return new Response(`<?xml version="1.0"?><urlset>${locs}</urlset>`, { status: 200 });
      }
      if (u.hostname === "hn.algolia.com") {
        return Response.json({
          nbHits: 5,
          hits: [{ objectID: "1", title: "Show HN: Linear", points: 420, num_comments: 130 }],
        });
      }
      return new Response("404", { status: 404 });
    }) as unknown as typeof fetch;

    const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];

    // Run #1 (0-key mode)
    const r1 = await runCompanyResearch({
      source: "teardown",
      url: "linear.app",
      projectPath: tempDir,
      fetchImpl: mockFetch,
      httpOptions: { resolveDns: publicDns },
    });
    expect(r1.provider_mode).toBe("rem_free");
    expect(r1.teardown?.scorecard).toHaveLength(21);

    // Pixel-to-"likely" fallback verified!
    const paidMeta = r1.teardown?.scorecard.find((c) => c.channel === "paid_meta");
    const paidTiktok = r1.teardown?.scorecard.find((c) => c.channel === "paid_tiktok");
    expect(paidMeta?.status).toBe("likely");
    expect(paidMeta?.strength).toBe(1);
    expect(paidTiktok?.status).toBe("likely");

    // GEO, SEO, Launches, Lifecycle, Sales-led verified!
    expect(r1.teardown?.scorecard.find((c) => c.channel === "geo")?.status).toBe("active");
    expect(r1.teardown?.scorecard.find((c) => c.channel === "seo")?.status).toBe("active");
    expect(r1.teardown?.scorecard.find((c) => c.channel === "launches")?.strength).toBe(3);
    expect(r1.teardown?.scorecard.find((c) => c.channel === "lifecycle")?.status).toBe("active");
    expect(r1.teardown?.scorecard.find((c) => c.channel === "sales_led")?.status).toBe("active");

    // Fetch specific [E#] items via source='evidence'
    const evLookup = await runCompanyResearch({
      source: "evidence",
      runId: r1.teardown?.runId,
      ids: ["E1"],
      projectPath: tempDir,
    });
    expect(evLookup.count).toBe(1);
    expect(evLookup.items[0]?.title).toContain("[E1]");

    // Run #2 (repositioning + sitemap growth)
    runNumber = 2;
    const r2 = await runCompanyResearch({
      source: "teardown",
      url: "linear.app",
      projectPath: tempDir,
      fetchImpl: mockFetch,
      httpOptions: { resolveDns: publicDns },
    });
    expect(r2.teardown?.runId).not.toBe(r1.teardown?.runId);

    // Diff the two saved project runs!
    const diffRes = await runCompanyResearch({
      source: "diff",
      url: "linear.app",
      projectPath: tempDir,
    });
    expect(diffRes.diff?.summary.positioning).toEqual({
      before: "Linear is a purpose-built tool for planning products",
      after: "Linear is the AI-native system for modern software development",
    });
    const sitemapDelta = diffRes.diff?.summary.metrics.find(
      (m) => m.name === "Indexed URLs (sitemap)"
    );
    expect(sitemapDelta?.delta).toBe(70);
  });

  test("enrichLead extracts GTM ad pixels, ABM visitor-ID tech stack, and JSON-LD founder details", async () => {
    await fs.mkdir(path.join(tempDir, "company"), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, "company", "PRODUCT_TRUTH.json"),
      JSON.stringify({ target_buyer: "B2B pipeline SaaS teams" }),
      "utf-8"
    );
    const res = await enrichLead(tempDir, "acme-abm.io", {
      fetchImpl: (async (rawUrl: string | URL | Request) => {
        const u = new URL(typeof rawUrl === "string" ? rawUrl : rawUrl.toString());
        if (u.hostname === "www.googletagmanager.com") {
          return new Response(`fbq('init', '555666777888'); rb2b.com/script.js; posthog.init('x');`);
        }
        return new Response(`<!doctype html><html><head>
          <title>AcmeABM — Pipeline Intelligence</title>
          <meta name="description" content="Identify anonymous B2B buyers." />
          <script src="https://www.googletagmanager.com/gtm.js?id=GTM-ABM777"></script>
          <script type="application/ld+json">
            {"@type":"Organization","name":"AcmeABM","founder":{"@type":"Person","name":"Elena Rostova","jobTitle":"Co-Founder & CEO"}}
          </script>
        </head><body>
          <a href="mailto:founders@acme-abm.io">Email</a>
          <a href="https://www.linkedin.com/company/acme-abm">LinkedIn</a>
        </body></html>`);
      }) as unknown as typeof fetch,
    });

    expect(res.enriched).toBe(true);
    expect(res.lead?.contact_name).toBe("Elena Rostova");
    expect(res.lead?.role).toBe("Co-Founder & CEO");
    expect(res.lead?.contact_email).toBe("founders@acme-abm.io");
    expect(res.lead?.ad_pixels).toContain("Meta Pixel");
    expect(res.lead?.tech_stack).toContain("RB2B");
    expect(res.lead?.tech_stack).toContain("PostHog");
    expect(res.lead?.icp_score).toBeGreaterThanOrEqual(82);
  });
});
