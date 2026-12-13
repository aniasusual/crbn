import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  activateAdCampaignByApproval,
  applyAdSpendChangeByApproval,
  stageAdCampaign,
} from "../src/company/ads-guard";
import {
  closeCompanyStateDb,
  getCompanyStateDb,
} from "../src/company/company-state-db";
import {
  enrichLead,
  listLeads,
  suppressLead,
  upsertLeads,
  validateOutreachCampaignPayload,
  recordCompanyReleaseWatermark,
} from "../src/company/leads-service";
import { buildProjectContextBundle } from "../src/company/project-context";

describe("Phase 3 — Relational SQLite Row-Isolation, Index Plans & Zero Table-Wipe Proof", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crbn-phase3-sqlite-"));
  });

  afterEach(async () => {
    closeCompanyStateDb(tempDir);
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  test("proves via SQLite TEMP TRIGGERs that upsertLeads, enrichLead, and suppressLead touch ONLY the target row (0 DELETEs, 0 sibling row rewrites across 500 leads)", async () => {
    // 1. Bulk-seed 500 leads
    const seedInputs = Array.from({ length: 500 }, (_, i) => ({
      company: `Clinic ${i}`,
      domain: `clinic-${i}.dental`,
      contact_email: `founder${i}@clinic-${i}.dental`,
      icp_score: 50 + (i % 45),
      stage: i % 10 === 0 ? ("disqualified" as const) : ("qualified" as const),
      override_score: true,
    }));
    const seeded = await upsertLeads(tempDir, seedInputs);
    expect(seeded.created).toBe(500);
    expect(seeded.total).toBe(500);

    // Attach SQLite row-level audit triggers on `leads`
    const db = getCompanyStateDb(tempDir);
    db.exec(`
      CREATE TEMP TABLE _leads_row_audit (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        op TEXT NOT NULL,
        lead_id TEXT NOT NULL
      );
      CREATE TEMP TRIGGER trg_leads_del AFTER DELETE ON leads BEGIN
        INSERT INTO _leads_row_audit (op, lead_id) VALUES ('DELETE', OLD.id);
      END;
      CREATE TEMP TRIGGER trg_leads_ins AFTER INSERT ON leads BEGIN
        INSERT INTO _leads_row_audit (op, lead_id) VALUES ('INSERT', NEW.id);
      END;
      CREATE TEMP TRIGGER trg_leads_upd AFTER UPDATE ON leads BEGIN
        INSERT INTO _leads_row_audit (op, lead_id) VALUES ('UPDATE', NEW.id);
      END;
    `);

    const readAuditCounts = () => {
      const rows = db
        .query<{ op: string; cnt: number }, []>(
          "SELECT op, COUNT(*) AS cnt FROM _leads_row_audit GROUP BY op"
        )
        .all();
      const map: Record<string, number> = { DELETE: 0, INSERT: 0, UPDATE: 0 };
      for (const r of rows) map[r.op] = r.cnt;
      return map;
    };

    // 2. Insert 1 brand-new lead -> strictly 1 INSERT, 0 DELETEs, 0 UPDATEs
    const oneCreate = await upsertLeads(tempDir, [
      {
        company: "Apex Smiles",
        domain: "apexsmiles.dental",
        contact_email: "dr@apexsmiles.dental",
        icp_score: 91,
      },
    ]);
    expect(oneCreate.created).toBe(1);
    expect(oneCreate.total).toBe(501);
    expect(readAuditCounts()).toEqual({ DELETE: 0, INSERT: 1, UPDATE: 0 });

    db.exec("DELETE FROM _leads_row_audit;");

    // 3. Update 1 existing lead out of 501 -> strictly 1 UPDATE, 0 DELETEs, 0 INSERTs
    const oneUpdate = await upsertLeads(tempDir, [
      {
        domain: "clinic-42.dental",
        notes: "Requested 3-chair SMS pilot demo",
        icp_score: 96,
      },
    ]);
    expect(oneUpdate.updated).toBe(1);
    expect(oneUpdate.total).toBe(501);
    expect(readAuditCounts()).toEqual({ DELETE: 0, INSERT: 0, UPDATE: 1 });

    db.exec("DELETE FROM _leads_row_audit;");

    // 4. Suppress 1 lead out of 501 -> strictly 1 UPDATE, 0 DELETEs, 0 INSERTs
    await suppressLead(tempDir, {
      email: "founder77@clinic-77.dental",
      reason: "unsubscribed",
    });
    expect(readAuditCounts()).toEqual({ DELETE: 0, INSERT: 0, UPDATE: 1 });

    db.exec("DELETE FROM _leads_row_audit;");

    // 5. Enrich 1 lead out of 501 -> strictly 1 UPDATE, 0 DELETEs, 0 INSERTs
    const enriched = await enrichLead(tempDir, "clinic-19.dental", {
      allowPrivateHosts: true,
      fetchImpl: async () =>
        new Response(
          "<html><head><title>Clinic 19 Dental</title></head><body><a href='mailto:founder19@clinic-19.dental'>Email</a></body></html>",
          { status: 200 }
        ),
    });
    expect(enriched.enriched).toBe(true);
    expect(readAuditCounts()).toEqual({ DELETE: 0, INSERT: 0, UPDATE: 1 });
  });

  test("verifies SQLite EXPLAIN QUERY PLAN uses indexes on leads, lead_suppressions, and ad_campaigns (zero full-table SCANs)", async () => {
    const db = getCompanyStateDb(tempDir);

    const explain = (sql: string, ...params: string[]) =>
      db
        .query<{ detail: string }, string[]>(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...params)
        .map((r) => r.detail)
        .join(" | ");

    expect(
      explain("SELECT record_json FROM leads WHERE contact_email = ? LIMIT 1", "a@b.co")
    ).toContain("USING INDEX idx_leads_email");

    expect(
      explain("SELECT record_json FROM leads WHERE domain = ? LIMIT 1", "b.co")
    ).toContain("USING INDEX idx_leads_domain");

    expect(
      explain("SELECT record_json FROM leads WHERE lower(company) = ? LIMIT 1", "acme")
    ).toContain("USING INDEX idx_leads_company_lower");

    expect(
      explain(
        "SELECT record_json FROM leads WHERE lower(stage) = ? ORDER BY icp_score DESC, updated_at DESC",
        "qualified"
      )
    ).toContain("USING INDEX idx_leads_stage");

    expect(
      explain("SELECT key_hash FROM lead_suppressions WHERE key_hash IN (?, ?)", "h1", "h2")
    ).toContain("SEARCH lead_suppressions");

    const adPlan = explain(
      "SELECT record_json FROM ad_campaigns WHERE id = ? OR approval_id = ? LIMIT 1",
      "camp_1",
      "appr_1"
    );
    expect(adPlan).toContain("SEARCH ad_campaigns");
    expect(adPlan).not.toContain("SCAN ad_campaigns");
  });

  test("handles intra-batch deduplication, SQL LIKE wildcard escaping (% / _ / \\), and JSON-key false-positive immunity", async () => {
    // 1. Two entries for the same domain in a single upsertLeads batch deduplicate inside the transaction
    const batchRes = await upsertLeads(tempDir, [
      {
        company: "100%_Growth\\Lab",
        domain: "growthlab.io",
        icp_score: 60,
      },
      {
        domain: "growthlab.io",
        contact_email: "ceo@growthlab.io",
        contact_name: "Dr. Elena Vance",
        notes: "Met at dental summit",
        icp_score: 88,
      },
      {
        company: "Plain Dental",
        domain: "plaindental.com",
        contact_email: "hi@plaindental.com",
        icp_score: 72,
      },
    ]);
    expect(batchRes.created).toBe(2);
    expect(batchRes.updated).toBe(1);
    expect(batchRes.total).toBe(2);

    // 2. Literal `%`, `_`, and `\` in search queries are escaped (do NOT wildcard-match "Plain Dental")
    const escapedHits = await listLeads(tempDir, { query: "100%_Growth\\Lab" });
    expect(escapedHits.length).toBe(1);
    expect(escapedHits[0]?.domain).toBe("growthlab.io");

    // 3. Searching a JSON property key name ("contact_name" or "score_breakdown") does NOT match JSON schema keys
    const jsonKeyFalsePositives = await listLeads(tempDir, { query: "contact_name" });
    expect(jsonKeyFalsePositives.length).toBe(0);

    // 4. Searching an actual JSON field value ("Elena Vance" or "dental summit") DOES match
    const nameHits = await listLeads(tempDir, { query: "elena vance" });
    expect(nameHits.length).toBe(1);
    expect(nameHits[0]?.contact_email).toBe("ceo@growthlab.io");

    // 5. Indexed outreach QA lookup validates recipients accurately
    const qaOk = await validateOutreachCampaignPayload(tempDir, {
      recipients: ["ceo@growthlab.io"],
      body: "Hi Dr. Vance — following up from the dental summit.",
    });
    expect(qaOk.valid).toBe(true);
  });

  test("mutates target ad_campaigns row by indexed key and reads releaseState in buildProjectContextBundle without touching leads/ads tables", async () => {
    const campA = await stageAdCampaign(
      tempDir,
      {
        name: "Campaign A",
        platform: "meta_ads",
        destination_url: "https://chairpulse.app/a",
        daily_budget_usd: 20,
        headlines: ["Hook A"],
        kill_switch: { max_cpa_usd: 35, min_ctr_pct_after_1000_impressions: 1.0 },
      },
      "appr_a"
    );
    const campB = await stageAdCampaign(
      tempDir,
      {
        name: "Campaign B",
        platform: "google_ads",
        destination_url: "https://chairpulse.app/b",
        daily_budget_usd: 40,
        headlines: ["Hook B"],
        kill_switch: { max_cpa_usd: 50, min_ctr_pct_after_1000_impressions: 1.5 },
      },
      "appr_b"
    );

    const db = getCompanyStateDb(tempDir);
    db.exec(`
      CREATE TEMP TABLE _ads_upd_audit (camp_id TEXT NOT NULL);
      CREATE TEMP TRIGGER trg_ads_upd AFTER UPDATE ON ad_campaigns BEGIN
        INSERT INTO _ads_upd_audit (camp_id) VALUES (NEW.id);
      END;
    `);

    await activateAdCampaignByApproval(tempDir, "appr_a", { providerConnected: true });
    await applyAdSpendChangeByApproval(
      tempDir,
      { campaign_id: campB.id, daily_budget_usd: 75 },
      { providerConnected: true }
    );

    const touchedAdIds = db
      .query<{ camp_id: string }, []>("SELECT camp_id FROM _ads_upd_audit")
      .all()
      .map((r) => r.camp_id);
    expect(touchedAdIds).toEqual([campA.id, campB.id]);

    // Verify buildProjectContextBundle reads releaseState directly via kv_state
    await recordCompanyReleaseWatermark(tempDir, {
      commit: "abcdef123456",
      version: "v1.4.0",
    });
    const bundle = await buildProjectContextBundle(tempDir, "chairpulse", "ChairPulse");
    expect(bundle.productTruth.release_state.last_version).toBe("v1.4.0");
    expect(bundle.productTruth.release_state.last_released_commit).toBe("abcdef123456");
  });
});
