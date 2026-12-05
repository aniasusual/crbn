import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { closeCompanyStateDb } from "../src/company/company-state-db";
import {
  discoverLeads,
  enrichLead,
  isListicleOrEditorialHit,
  listLeads,
  suppressLead,
  upsertLeads,
} from "../src/company/leads-service";

describe("Phase A-3 — 4-Axis ICP Fit Gate, Multi-Page People Crawler, DNS MX & SHA-256 Suppression", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-leads-v2-"));
    await fs.mkdir(path.join(tempDir, "company"), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, "company", "PRODUCT_TRUTH.json"),
      JSON.stringify(
        {
          stage: "building",
          product_name: "DentFlow",
          tagline: "2-Way SMS Confirmations for Dental Clinics",
          target_buyer: "dental clinics",
        },
        null,
        2
      ),
      "utf-8"
    );
  });

  afterEach(async () => {
    closeCompanyStateDb(tempDir);
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("disqualifies off-industry farm software (tend.com) while qualifying real multi-page dental clinic with personal email & MX check", async () => {
    // 1. tend.com (Farm Management Software) has GTM + Meta Pixel + hello@tend.com,
    //    which previously tricked v1 into ICP 82 — now hard-disqualified!
    const farmRes = await enrichLead(tempDir, "tend.com", {
      allowPrivateHosts: true,
      resolveMxImpl: async () => [{ exchange: "mx.tend.com", priority: 10 }],
      fetchImpl: async () =>
        new Response(
          `<html><head>
            <title>Tend — Diversified Farm Management Software</title>
            <meta name="description" content="Crop planning, task management, and harvest tracking software for organic farms." />
            <script>fbq('init','998877');</script>
          </head><body>
            <h1>All-in-One Farm Management Software</h1>
            <a href="mailto:hello@tend.com">hello@tend.com</a>
          </body></html>`
        ),
    });
    expect(farmRes.enriched).toBe(true);
    expect(farmRes.lead?.stage).toBe("disqualified");
    expect(farmRes.lead?.score_breakdown?.category_match).toBe(0);
    expect(farmRes.lead?.score_breakdown?.disqualified).toBe(true);
    expect(farmRes.lead?.icp_score).toBeLessThanOrEqual(20);

    // 2. grandstreetdental.com: homepage has NO doctor name and only generic info@,
    //    while /our-team has Dr. Jennifer Plotnick, DDS and /contact has dr.plotnick@grandstreetdental.com!
    const clinicRes = await enrichLead(tempDir, "grandstreetdental.com", {
      allowPrivateHosts: true,
      resolveMxImpl: async () => [{ exchange: "aspmx.l.google.com", priority: 1 }],
      fetchImpl: async (input) => {
        const u = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (u.endsWith("/our-team")) {
          return new Response(
            `<html><body><h1>Meet Our Dentists</h1><p>Dr. Jennifer Plotnick, DDS founded Grand Street Dental in Brooklyn.</p></body></html>`
          );
        }
        if (u.endsWith("/contact")) {
          return new Response(
            `<html><body><a href="mailto:info@grandstreetdental.com">Info</a><a href="mailto:dr.plotnick@grandstreetdental.com">Direct</a></body></html>`
          );
        }
        return new Response(
          `<html><head>
            <title>Grand Street Dental — Cosmetic & General Dentistry</title>
            <script>fbq('init','112233');</script>
          </head><body>
            <h1>Modern Dental Care in Williamsburg</h1>
            <a href="/our-team">Our Team</a>
            <a href="/contact">Book an Appointment via NexHealth</a>
          </body></html>`
        );
      },
    });

    expect(clinicRes.enriched).toBe(true);
    expect(clinicRes.lead?.stage).toBe("qualified");
    expect(clinicRes.lead?.contact_name).toBe("Dr. Jennifer Plotnick");
    expect(clinicRes.lead?.role).toContain("DDS");
    // Personal email ranked ahead of generic info@!
    expect(clinicRes.lead?.contact_email).toBe("dr.plotnick@grandstreetdental.com");
    expect(clinicRes.lead?.email_type).toBe("personal");
    expect(clinicRes.lead?.email_mx_valid).toBe(true);
    expect(clinicRes.lead?.crawled_pages?.length).toBe(3);
    expect(clinicRes.lead?.icp_score).toBeGreaterThanOrEqual(85);

    // Default listLeads hides disqualified farm software and returns ONLY real leads!
    const visibleLeads = await listLeads(tempDir);
    expect(visibleLeads.map((l) => l.domain)).toEqual(["grandstreetdental.com"]);
  });

  test("strips review directories and 'Top 10 / Best' blog listicles during discoverLeads and flags dead MX domains", async () => {
    expect(
      isListicleOrEditorialHit(
        "https://forbes.com/advisor/business/software/best-dental-software/",
        "10 Best Dental Software Tools in 2026"
      )
    ).toBe(true);
    expect(
      isListicleOrEditorialHit(
        "https://acme-agency.com/blog/top-15-dental-clinics-nyc",
        "Top 15 Dental Clinics in NYC"
      )
    ).toBe(true);
    expect(isListicleOrEditorialHit("https://yelp.com/biz/boston-dental", "Boston Dental")).toBe(
      true
    );
    expect(isListicleOrEditorialHit("https://bostondental.com/", "Boston Dental — Seaport")).toBe(
      false
    );

    const discovered = await discoverLeads(tempDir, "multi chair dental clinic", {
      fetchImpl: async (input) => {
        const u = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (u.includes("duckduckgo.com")) {
          return new Response(
            [
              `<a class="result__a" href="https://yelp.com/biz/boston-dental">Boston Dental Reviews</a>`,
              `<a class="result__a" href="https://dentalblog.io/blog/12-best-clinics">12 Best Dental Clinics</a>`,
              `<a class="result__a" href="https://bostondental.com/">Boston Dental — Downtown & Seaport</a>`,
            ].join("\n")
          );
        }
        return Response.json({ hits: [] });
      },
    });
    expect(discovered.leads.map((l) => l.domain)).toEqual(["bostondental.com"]);

    // Dead MX domain quarantines contact_email instead of marking deliverable
    const deadMxRes = await enrichLead(tempDir, "deadmaildental.example", {
      allowPrivateHosts: true,
      resolveMxImpl: async () => {
        const err = new Error("queryMx ENOTFOUND") as NodeJS.ErrnoException;
        err.code = "ENOTFOUND";
        throw err;
      },
      fetchImpl: async () =>
        new Response(
          `<html><head><title>DeadMail Dental Clinic</title></head><body><h1>Family Dental Practice</h1><a href="mailto:frontdesk@deadmaildental.example">Email</a></body></html>`
        ),
    });
    expect(deadMxRes.lead?.email_mx_valid).toBe(false);
    expect(deadMxRes.lead?.contact_email).toBeNull();
  });

  test("permanently blocks bounced, unsubscribed, and suppressed contacts/domains via SHA-256 lead_suppressions", async () => {
    await upsertLeads(tempDir, [
      {
        company: "Bounced Dental",
        domain: "bounceddental.com",
        contact_email: "dr@bounceddental.com",
        stage: "bounced",
      },
    ]);
    await suppressLead(tempDir, {
      domain: "nevercontactdental.com",
      reason: "unsubscribed",
    });

    // Attempting to re-import either the bounced email OR any address at the suppressed domain is permanently skipped!
    const retry = await upsertLeads(tempDir, [
      {
        company: "Bounced Dental Retry",
        domain: "otherdomain.com",
        contact_email: "DR@BOUNCEDDENTAL.COM",
        stage: "qualified",
      },
      {
        company: "Never Contact Dental",
        domain: "www.nevercontactdental.com",
        contact_email: "owner@nevercontactdental.com",
        stage: "qualified",
      },
      {
        company: "Fresh Dental",
        domain: "freshdental.com",
        contact_email: "hello@freshdental.com",
        stage: "qualified",
      },
    ]);

    expect(retry.skipped_suppressed).toBe(2);
    expect(retry.created).toBe(1);
    expect(retry.leads.map((l) => l.domain)).toEqual(["freshdental.com"]);
  });
});
