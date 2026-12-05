import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import {
  auditProjectSeoGeo,
  runCompanyResearch,
  validateResearchCitations,
} from "../src/company/research-service";
import {
  discoverLeads,
  enrichLead,
  listLeads,
  readCompanyStateSidecar,
  syncLeadsToCrm,
  upsertLeads,
  writeCompanyStateSidecar,
} from "../src/company/leads-service";
import {
  buildProjectContextBundle,
  mergeCompanyContextIntoAgentsMd,
} from "../src/company/project-context";
import { BASELINE_COMPANY_AGENTS } from "../src/company/templates";

describe("WP4: Social/Ad-Library Research CLI & Deduplicated ICP Leads Store", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-wp4-test-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  test("queries Reddit (+ pain comments), HN Algolia, YouTube, SERP, and Ad Library (>30d filter) with zero paid keys", async () => {
    const fortyFiveDaysAgoIso = new Date(Date.now() - 45 * 86_400_000).toISOString();
    const fiveDaysAgoIso = new Date(Date.now() - 5 * 86_400_000).toISOString();

    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

      if (url.includes("reddit.com/search.json")) {
        return Response.json({
          data: {
            children: [
              {
                data: {
                  title: "Dental clinic no-shows are costing us $1,500 every week",
                  permalink: "/r/dentistry/comments/abc123/dental_no_shows/",
                  selftext: "Front desk spends 2 hours calling patients and still gets 6 empty chairs.",
                  subreddit: "dentistry",
                  author: "clinic_owner",
                  score: 84,
                  num_comments: 31,
                  created_utc: 1730000000,
                },
              },
            ],
          },
        });
      }
      if (url.includes("reddit.com/r/dentistry/comments/abc123")) {
        return Response.json([
          {},
          {
            data: {
              children: [
                { data: { body: "We switched to 2-way SMS confirmations and cut no-shows by 40%." } },
              ],
            },
          },
        ]);
      }
      if (url.includes("hn.algolia.com/api/v1/search")) {
        return Response.json({
          hits: [
            {
              objectID: "42001",
              title: "Ask HN: Best SMS reminder automation for small clinics?",
              url: "https://clinicops.io/sms-guide",
              author: "founder1",
              points: 62,
              num_comments: 29,
              created_at: "2026-10-01T10:00:00.000Z",
            },
          ],
        });
      }
      if (url.includes("youtube.com/results")) {
        const ytHtml = `var ytInitialData = {"videoRenderer":{"videoId":"dQw4w9WgXcQ","title":{"runs":[{"text":"How Dental Clinics Cut No-Shows by 50%"}]},"ownerText":{"runs":[{"text":"Dental Growth Lab"}]},"viewCountText":{"simpleText":"18K views"}}};`;
        return new Response(ytHtml, { status: 200, headers: { "Content-Type": "text/html" } });
      }
      if (url.includes("html.duckduckgo.com/html/")) {
        const ddgHtml = `<a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fbrightsmileclinic.com%2Fpricing">BrightSmile Dental Group — Modern Practice</a><a class="result__snippet">Independent 5-chair dental practice in Austin.</a>`;
        return new Response(ddgHtml, { status: 200, headers: { "Content-Type": "text/html" } });
      }
      if (url.includes("facebook.com/ads/library/")) {
        return Response.json({
          ads: [
            {
              id: "ad-winner-1",
              advertiser: "Weave Dental",
              hook: "Stop losing $1,200/wk to empty dental chairs",
              body: "Automated 2-way patient SMS reminders.",
              start_date: fortyFiveDaysAgoIso,
              url: "https://www.facebook.com/ads/library/?id=ad-winner-1",
              platform: "meta_ads",
            },
            {
              id: "ad-too-new-2",
              advertiser: "NewBrand",
              hook: "Brand new untested ad",
              body: "Launched 5 days ago.",
              start_date: fiveDaysAgoIso,
              url: "https://www.facebook.com/ads/library/?id=ad-too-new-2",
              platform: "meta_ads",
            },
          ],
        });
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const reddit = await runCompanyResearch({
      source: "reddit",
      query: "dental no-shows",
      includeComments: true,
      fetchImpl: mockFetch,
    });
    expect(reddit.count).toBe(1);
    expect(reddit.items[0]?.subreddit).toBe("r/dentistry");
    expect(reddit.items[0]?.top_comments?.[0]).toContain("2-way SMS");

    const hn = await runCompanyResearch({ source: "hn", query: "sms clinic", fetchImpl: mockFetch });
    expect(hn.count).toBe(1);
    expect(hn.items[0]?.url).toBe("https://clinicops.io/sms-guide");

    const yt = await runCompanyResearch({ source: "youtube", query: "dental no-shows", fetchImpl: mockFetch });
    expect(yt.count).toBe(1);
    expect(yt.items[0]?.url).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");

    const serp = await runCompanyResearch({ source: "serp", query: "independent dental clinic", fetchImpl: mockFetch });
    expect(serp.count).toBe(1);
    expect(serp.items[0]?.url).toBe("https://brightsmileclinic.com/pricing");

    const ads = await runCompanyResearch({
      source: "ad-library",
      query: "dental sms",
      minDaysActive: 30,
      fetchImpl: mockFetch,
    });
    // Only the 45-day active winner passes the >=30d filter
    expect(ads.count).toBe(1);
    expect(ads.items[0]?.author).toBe("Weave Dental");
    expect(ads.items[0]?.days_active).toBeGreaterThanOrEqual(44);

    // Research citation gate accepts real cited URLs and rejects invented ones
    const allowed = [reddit.items[0]!.url, ads.items[0]!.url];
    const goodCitations = validateResearchCitations(
      `Clinic owners report $1,500/wk lost (source: ${reddit.items[0]!.url}).`,
      allowed
    );
    expect(goodCitations.valid).toBe(true);

    const badCitations = validateResearchCitations(
      `Study proves 99% ROI: https://invented-fake-study.example.org/report`,
      allowed
    );
    expect(badCitations.valid).toBe(false);
    expect(badCitations.unverifiedUrls).toEqual(["https://invented-fake-study.example.org/report"]);
  });

  test("audits codebase SEO/GEO (llms.txt, schema.org, og:image, sitemap.xml, robots.txt)", async () => {
    await fs.writeFile(path.join(tempDir, "index.html"), "<html><head><title>App</title></head></html>", "utf-8");
    const sparse = await auditProjectSeoGeo(tempDir);
    expect(sparse.passed).toBe(1);
    expect(sparse.score).toBeLessThan(30);

    await fs.mkdir(path.join(tempDir, "public"), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, "index.html"),
      `<html><head>
        <title>ChairPulse — Dental SMS Recovery</title>
        <meta name="description" content="Automated 2-way SMS appointment reminders for dental clinics." />
        <meta property="og:image" content="https://chairpulse.app/og.png" />
        <script type="application/ld+json">{"@type":"SoftwareApplication"}</script>
      </head></html>`,
      "utf-8"
    );
    await fs.writeFile(path.join(tempDir, "public", "llms.txt"), "# ChairPulse", "utf-8");
    await fs.writeFile(path.join(tempDir, "public", "sitemap.xml"), "<urlset/>", "utf-8");
    await fs.writeFile(path.join(tempDir, "public", "robots.txt"), "User-agent: *", "utf-8");

    const full = await auditProjectSeoGeo(tempDir);
    expect(full.score).toBe(100);
    expect(full.passed).toBe(full.total);
  });

  test("deduplicates leads in .80degrees_company_state.json, preserves sibling keys, discovers, enriches, and enforces SSRF guard", async () => {
    // Seed sibling tasksMeta key to prove leads updates never clobber other sidecar collections
    await writeCompanyStateSidecar(tempDir, {
      schema_version: 1,
      updated_at: new Date().toISOString(),
      tasksMeta: { "task-1": { department: "sales", budget_limit_usd: 2 } },
      leads: [],
    });

    const first = await upsertLeads(tempDir, [
      {
        company: "BrightSmile Dental",
        domain: "https://www.BrightSmileClinic.com/about",
        contact_email: "Founder@BrightSmileClinic.com",
        icp_score: 70,
        notes: "3-chair clinic in Austin",
      },
    ]);
    expect(first.created).toBe(1);
    expect(first.leads[0]?.domain).toBe("brightsmileclinic.com");
    expect(first.leads[0]?.contact_email).toBe("founder@brightsmileclinic.com");

    // Duplicate domain/email merges cleanly without creating a second row
    const second = await upsertLeads(tempDir, [
      {
        domain: "brightsmileclinic.com",
        contact_name: "Dr. Elena Park",
        icp_score: 88,
        notes: "Requested SMS pricing",
      },
    ]);
    expect(second.created).toBe(0);
    expect(second.updated).toBe(1);
    expect(second.total).toBe(1);
    expect(second.leads[0]?.contact_name).toBe("Dr. Elena Park");
    expect(second.leads[0]?.icp_score).toBe(88);
    expect(second.leads[0]?.notes).toContain("3-chair clinic in Austin");
    expect(second.leads[0]?.notes).toContain("Requested SMS pricing");

    // Sibling tasksMeta preserved intact
    const sidecar = await readCompanyStateSidecar(tempDir);
    expect(sidecar.tasksMeta).toEqual({ "task-1": { department: "sales", budget_limit_usd: 2 } });

    // SSRF guard blocks private/loopback URLs by default
    const ssrfBlocked = await enrichLead(tempDir, "http://127.0.0.1:8080");
    expect(ssrfBlocked.enriched).toBe(false);
    expect(ssrfBlocked.error).toContain("SSRF guard");

    // Enrichment against public domain extracts contact email & social links
    const enrichRes = await enrichLead(tempDir, "brightsmileclinic.com", {
      fetchImpl: (async () =>
        new Response(
          `<html><head><title>BrightSmile Dental — Austin</title><meta name="description" content="Family dental clinic with 5 chairs"/></head>
           <body><a href="mailto:hello@brightsmileclinic.com">Email</a>
           <a href="https://linkedin.com/company/brightsmile-dental">LI</a>
           <a href="https://x.com/brightsmile">X</a></body></html>`,
          { status: 200 }
        )) as unknown as typeof fetch,
    });
    expect(enrichRes.enriched).toBe(true);
    expect(enrichRes.lead?.social_links.linkedin).toBe("https://linkedin.com/company/brightsmile-dental");
    expect(enrichRes.lead?.social_links.twitter).toBe("https://x.com/brightsmile");

    // Discover leads from mock SERP + HN
    const discovered = await discoverLeads(tempDir, "independent dental clinic", {
      fetchImpl: (async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("duckduckgo.com")) {
          return new Response(
            `<a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Foakridgedental.io">Oakridge Dental — Austin</a><a class="result__snippet">Growing dental clinic</a>`,
            { status: 200 }
          );
        }
        return Response.json({ hits: [] });
      }) as unknown as typeof fetch,
    });
    expect(discovered.discovered).toBe(1);
    expect(discovered.created).toBe(1);

    const allLeads = await listLeads(tempDir);
    expect(allLeads.length).toBe(2);
    expect(allLeads[0]?.icp_score).toBeGreaterThanOrEqual(allLeads[1]!.icp_score);

    // Day-1 Zero-Account CRM sync reports local_only cleanly
    const origHs = process.env.HUBSPOT_ACCESS_TOKEN;
    const origAttio = process.env.ATTIO_API_KEY;
    delete process.env.HUBSPOT_ACCESS_TOKEN;
    delete process.env.ATTIO_API_KEY;
    try {
      const crm = await syncLeadsToCrm(tempDir);
      expect(crm.mode).toBe("local_only");
      expect(crm.detail).toContain("2 deduplicated lead(s)");
    } finally {
      if (origHs !== undefined) process.env.HUBSPOT_ACCESS_TOKEN = origHs;
      if (origAttio !== undefined) process.env.ATTIO_API_KEY = origAttio;
    }
  });

  test("mounts .tools/bin/crbn-research + crbn-leads, syncs leads.json snapshot, and executes seo-audit CLI offline", async () => {
    await upsertLeads(tempDir, [{ company: "Oakridge Dental", domain: "oakridgedental.io", icp_score: 82 }]);
    const bundle = await buildProjectContextBundle(tempDir, "chairpulse", "ChairPulse");

    expect(bundle.mountFiles.some((f) => f.path === ".tools/bin/crbn-research")).toBe(true);
    expect(bundle.mountFiles.some((f) => f.path === ".tools/bin/crbn-leads")).toBe(true);
    expect(bundle.mountFiles.some((f) => f.path === "company/artifacts/sales/leads.json")).toBe(true);

    const growthTpl = BASELINE_COMPANY_AGENTS.find((a) => a.id === "growth")!;
    const salesTpl = BASELINE_COMPANY_AGENTS.find((a) => a.id === "sales")!;
    expect(mergeCompanyContextIntoAgentsMd(growthTpl, bundle)).toContain(".tools/bin/crbn-research");
    expect(mergeCompanyContextIntoAgentsMd(salesTpl, bundle)).toContain(".tools/bin/crbn-leads");

    // Run `.tools/bin/crbn-research seo-audit` directly in a subprocess against company/PRODUCT_TRUTH.json
    const sandboxDir = path.join(tempDir, ".sandbox");
    await fs.mkdir(path.join(sandboxDir, "company"), { recursive: true });
    const truthFile = bundle.mountFiles.find((f) => f.path === "company/PRODUCT_TRUTH.json")!;
    const researchCli = bundle.mountFiles.find((f) => f.path === ".tools/bin/crbn-research")!;
    await fs.writeFile(path.join(sandboxDir, "company", "PRODUCT_TRUTH.json"), String(truthFile.content), "utf-8");
    const cliPath = path.join(sandboxDir, "crbn-research");
    await fs.writeFile(cliPath, String(researchCli.content), "utf-8");

    const proc = Bun.spawn(["sh", cliPath, "seo-audit"], { cwd: sandboxDir, stdout: "pipe", stderr: "pipe" });
    const stdout = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(0);
    const parsed = JSON.parse(stdout);
    expect(parsed.source).toBe("seo-audit");
    expect(Array.isArray(parsed.checks)).toBe(true);
  });
});
