# Agent System v2 — Production Hardening & True GooseWorks Replication Plan

> **Purpose:** Replace every shortcut, over-compressed TypeScript prompt string, unlocked JSON sidecar race, noisy heuristic, and simulated approval state from v1 with production-grade architecture.  
> **Execution Rule:** Pick **one Workstream (`WS-1` .. `WS-6`) at a time**, write a granular file-and-schema sub-plan for that single Workstream, get sign-off, implement it cleanly, verify it end-to-end, and only then move to the next Workstream.

---

## 1. Root-Cause Diagnosis of v1 Gaps

| # | v1 Gap | Exact Files Affected Today | Why It Fails Production Standards |
|---|---|---|---|
| **1** | **Unlocked JSON state sidecar + volatile in-memory locks** | `leads-service.ts`, `company-events.ts`, `governance-service.ts`, `ads-guard.ts`, `company-service.ts` | Concurrent agent turns (`@Sales`, `@Growth`, `spend_ledger`) overwrite `.80degrees_company_state.json` via unlocked read-modify-write. `taskExecutionCheckouts` lives in `new Map()` and vanishes on `bun --watch` reload or process restart. |
| **2** | **Over-compressed TypeScript string skills (`1,362` lines vs ~20,000+ upstream lines)** | `backend/src/company/skills-catalog/*.ts` | ~86 GooseWorks playbooks/atoms and 46 `marketingskills` folders were compressed into 21 short `.ts` template strings (~10% of upstream craft depth), losing GooseWorks's Playbook -> Atom composition and making maintenance error-prone. |
| **3** | **Missing Stateful Brand Brain (`claims-gate`, `voice-card`, `voc-bank`, `outcomes-ledger`)** | `artifact-validator.ts`, `company-vault.ts` | GooseWorks enforces a persistent `claims-gate` (approved claims with scope, qualifier, proof, and expiry), a quantitative `voice-card` (measured from >=8 real posts), and a cited `voc-bank`. v1 only checks buzzwords, `$X/mo` regexes, and `[E#]` IDs. |
| **4** | **Noisy ICP scoring & shallow contact discovery** | `backend/src/company/leads-service.ts` | `discoverLeads` scrapes DuckDuckGo/HN and `enrichLead` gives `icp_score >= 82` to any domain with `mailto:` + GTM, without checking industry/buyer fit against `PRODUCT_TRUTH.json` (e.g. scoring farm software `tend.com` at `ICP 82` for a dental app). |
| **5** | **Blind creative rendering (no visual critic loop & silent static fallback)** | `backend/src/company/media-engine.ts` | `recordAppDemoVideo` silently falls back to zooming a static PNG when Playwright clicks fail, and `renderBrandedCard` / `composeHybridStoryVideo` never visually inspect rendered frames for text clipping, loading spinners, or garbled layout (`make-static-ads-render-review` + `honest-review`). |
| **6** | **Simulated ad activation & non-deterministic approval publishing** | `ads-guard.ts`, `company-service.ts` | Approving `launch_ad_campaign` flips `"PAUSED"` -> `"ACTIVE"` in local JSON with zero ad-platform API calls (misleading the user). Approving `publish_post` / `send_campaign` wakes an LLM chat turn instead of executing a deterministic connector call with a verified delivery receipt. |

---

## 2. Dependency Order Across the 6 Workstreams

```mermaid
flowchart TD
  WS1["WS-1: SQLite WAL Company Store,\nPersistent Task Locks & Durable Runner Build"] --> WS2["WS-2: Disk-Backed Markdown Skill Engine +\nFull GooseWorks Playbooks/Atoms & marketingskills"]
  WS1 --> WS3["WS-3: Stateful Brand Brain\n(claims-gate, quantitative voice-card & voc-bank)"]
  WS2 --> WS3
  WS1 --> WS4["WS-4: ICP-Verified Lead Discovery,\nMulti-Page People Enrichment & Outreach QA"]
  WS3 --> WS5["WS-5: Multimodal Vision Critic Loop,\nStrict Demo Step Verification & SMS/Quote Ad Templates"]
  WS1 --> WS6["WS-6: Honest Campaign States &\nDeterministic Post-Approval Connector Execution"]
  WS4 --> WS6
  WS5 --> WS6
```

---

## 3. Detailed Specification of Each Workstream

### Workstream 1 (`WS-1`): Transactional SQLite Company Store, Persistent Locks & Durable Runner Build
- **Status:** COMPLETED & VERIFIED (`company-state-db.ts` SQLite WAL store + legacy JSON migration + persistent task checkout locks).
- **Goal:** Eliminate every race condition, lost write, volatile in-memory lock, and manual `docker cp` runner patch.
- **Scope & Target Files:**
  - `backend/src/company/company-state-db.ts` (new `bun:sqlite` WAL store per project at `.80degrees/company.sqlite`)
  - `backend/src/company/{leads-service,company-events,governance-service,ads-guard,company-service}.ts`
  - `agenta/hosting/docker-compose/oss/docker-compose.dev.yml` (or runner build helper script)
- **Key Deliverables:**
  1. **ACID SQLite Schema (`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;`):**
     - Tables: `leads`, `company_events`, `dead_letter_events`, `spend_ledger`, `circuit_breakers`, `ad_campaigns`, `ad_variants`, `task_checkouts` (`project_id, task_id PRIMARY KEY, execution_run_id, agent_id, checked_out_at, expires_at`), `approved_claims`, `voc_quotes`, and `execution_receipts`.
  2. **Zero-Downtime Migration:** Automatically import existing `.80degrees_company_state.json` data on first open and keep a read-only JSON export helper if needed for debugging.
  3. **Persistent Atomic Task Checkout:** Move `acquireTaskExecutionCheckout` / `releaseTaskExecutionCheckout` from `Map` into SQLite `INSERT ... ON CONFLICT DO UPDATE WHERE expires_at <= ? OR execution_run_id = ?` so `409 Conflict` locks survive `bun --watch` reloads and process restarts.
  4. **Durable Agenta Runner Sync:** Ensure local `services/runner` changes (`agenta.ts`, `crbn-workspace-bridge.ts`, `dist/extensions/agenta.js`) are built into the local runner image / dev compose override so `docker compose` restarts never revert to stale `:gh` files.
- **Acceptance Proof:**
  - Parallel stress test firing 50 concurrent lead upserts + event emissions + spend entries + competing task checkouts across simulated server restarts with **zero** lost rows and **zero** duplicate task claims.

---

### Workstream 2 (`WS-2`): Disk-Backed Markdown Skill Engine + Full GooseWorks Playbook/Atom & `marketingskills` Catalog
- **Status:** DISK-BACKED LOADER & 63-SKILL EXTRACTION COMPLETED (`backend/skills/first-party/*`, `backend/skills/overlays/*`, `backend/skills/vendor/marketingskills/*`, and `backend/prompts/**`); GooseWorks Playbook/Atom expansion optional next.
- **Goal:** Delete hardcoded TypeScript prompt strings (`skills-catalog/*.ts`) and replace them with real, maintainable `.md` skill directories on disk that preserve full GooseWorks Playbook + Craft Atom depth and `coreyhaines31/marketingskills` depth.
- **Scope & Target Files:**
  - `backend/src/company/skills-catalog/` -> reorganized into real `.md` folders:
    - `atoms/` (`claims-gate/`, `voice-card/`, `honest-review/`, `write-report/`, `run-memory/`, `outcomes-ledger/`, `save-learning/`, `ad-policy-check/`)
    - `playbooks/` (`research-competitors/`, `research-market/`, `research-audience/`, `plan-campaign/`, `make-static-ads/`, `make-video-ads/`, `run-paid-campaigns/`, `email-lifecycle/`, `run-organic-social/`, `make-content/`, `improve-search-visibility/`, `write-outreach/`, `work-with-creators/`, `analyze-performance/`, `cro-suite/`, `pricing-and-paywalls/`, `churn-and-onboarding/`, `engineering-qa/`, `release-notes/`, `finance-and-legal/`)
  - `backend/src/company/skills-catalog/loader.ts` (disk reader, YAML frontmatter parser, `crbn` tool/path variable compiler, and Agenta `50k`/`200k` size-cap validator).
- **Key Deliverables:**
  1. **Disk-First Markdown Loader:** Reads real `SKILL.md` + `references/*.md` files from disk, resolves shared atom references so playbooks compose cleanly with `claims-gate`, `voice-card`, `honest-review`, and `run-memory`, and caches validated `WireSkill` bundles in memory.
  2. **Full GooseWorks Local-Mode Playbooks & Atoms (Vendor-Free):** Adapt all 14 GooseWorks marketing playbooks and their step atoms using GooseWorks's own Local Mode file contracts (mapped to `.80degrees/vault/` and `company/`) + `crbn_*` tools instead of `mcp.gooseworks.ai`.
  3. **Full `coreyhaines31/marketingskills` Depth:** Vendor the complete MIT-licensed reference rubrics (`copywriting`, `page-cro`, `signup-flow-cro`, `paywall-upgrade-cro`, `form-cro`, `popup-cro`, `programmatic-seo`, `ai-seo`, `schema`, `pricing`, `onboarding`, `churn-prevention`, `cold-email`, `prospecting`, `revops`, `launch`, `free-tools`) mapped to `company/PRODUCT_TRUTH.json`.
  4. **Missing Playbooks Restored:** `work-with-creators` (creator discovery, vetting, rate/deal math, brief writing), `listen-social` / `research-market`, and `analyze-performance` (intake, Stripe/DB revenue join, funnel diagnosis).
- **Acceptance Proof:**
  - Every `SKILL.md` and `references/*.md` lives as a clean `.md` file on disk, passes `lintSkillPack`, contains zero `gooseworks:` tool leaks, and equips all 10 Agenta roles with full step-by-step craft depth.

---

### Workstream 3 (`WS-3`): Stateful Brand Brain — Code-Enforced `claims-gate`, Quantitative `voice-card` & Cited `voc-bank`
- **Goal:** Implement GooseWorks's three core anti-slop / brand-safety mechanisms as real code + persistent state, not wishful prompt instructions.
- **Scope & Target Files:**
  - `backend/src/company/brand-brain.ts` (new)
  - `backend/src/company/artifact-validator.ts`
  - `backend/src/company/company-tools-domain.ts` & `company-tools-dispatcher.ts`
  - `agenta/services/runner/src/extensions/crbn-workspace-bridge.ts` (expose `crbn_brand` or extend `blackboard` actions)
- **Key Deliverables:**
  1. **Persistent `claims-gate` Ledger (`approved_claims` in SQLite + `.80degrees/vault/01-product/CLAIMS.md`):**
     - Distinguishes **plain product facts** (verified in `PRODUCT_TRUTH.json`) from **provable/regulated/comparative/customer-logo claims** (efficacy numbers, `"used by <Company>"`, `"backed by <Investor>"`, `"#1"`, before/after outcomes).
     - Unapproved claims are either cut/rewritten or queued as a scoped 3–4-line Founder **Claim Sign-Off** approval on Blackboard; once approved by the Founder, the claim is stored with exact wording, scope, qualifier, proof link, and `review_date` (`90d` for prices/ratings, `1y` default).
     - Enforces `Never-say` (`dont`) rules from `00-charter/BRAND_NOTES.md` inside `validateCompanyDeliverable`.
  2. **Quantitative `voice-card` Analyzer (`measureVoiceCorpus`):**
     - Deterministic TypeScript analyzer that ingests >=8 real founder/brand posts (or runs the structured 9-question provisional voice intake when <8 posts exist) and computes exact numbers: median/range words per sentence and post, lowercase vs title-case ratio, em-dash / ellipsis / exclamation / question / emoji frequencies, verbatim opening moves, and stance ledger -> writes `.80degrees/vault/01-product/voices/<handle>.md`.
     - Draft validator checks outgoing copy mechanics (sentence-length bounds, banned em-dash/emoji habits, `Never-say` list) against the active `voice-card`.
  3. **Persistent Voice-of-Customer Bank (`voc_quotes` in SQLite + `company/research/voc-bank.md`):**
     - Stores verbatim cited customer pain/desire/switching quotes (`quote`, `source_url`, `platform`, `jtbd_force: push|pull|habit|anxiety`, `observed_at`) from `crbn_research` so `copywriter`, `creative`, and `product` pull real buyer words instead of inventing hooks.
- **Acceptance Proof:**
  - Unit + live agent tests proving: unapproved customer logos / efficacy numbers are caught by `claims-gate`, Founder approval persists to `CLAIMS.md` + SQLite with expiry dates, and `voice_measure` produces deterministic style metrics enforced on copy drafts.

---

### Workstream 4 (`WS-4`): ICP-Verified Lead Discovery, Multi-Page People Enrichment & Outreach QA (`leads-service.ts`)
- **Goal:** Make `@Sales` produce genuinely qualified, industry-verified accounts and real decision-maker contacts (never putting farm software in a dental prospect list again).
- **Scope & Target Files:**
  - `backend/src/company/leads-service.ts`
  - `backend/src/company/rem/html.ts` (people/role/practice extractors)
- **Key Deliverables:**
  1. **Multi-Source Discovery & Directory Unpacking:**
     - Upgrade `discoverLeads` to combine targeted SERP queries, `ScrapeCreators` Google/LinkedIn company discovery (when key configured), and local/vertical business signals while stripping aggregator listicles (`top 10`, `best software`, SaaS vendor blogs when the buyer is a brick-and-mortar clinic/SMB).
  2. **4-Axis ICP Fit Gate (`evaluateLeadIcpFit`):**
     - Score every candidate against `PRODUCT_TRUTH.json` (`target_buyer`, `ICP.md` industry/anti-persona rules) across 4 explicit axes:
       1. `category_match` (`0–40` pts — **hard disqualify / stage = `disqualified` if the site is an unrelated SaaS/vendor rather than the target buyer category!**)
       2. `tech_or_workflow_signal` (`0–25` pts — booking widget, PMS/EHR/e-commerce stack, ad pixels, hiring/growth signal)
       3. `decision_maker_reachability` (`0–20` pts — named owner/founder/doctor/VP + verified domain email/MX)
       4. `pain_or_timing_trigger` (`0–15` pts)
     - Persist the structured breakdown (`score_breakdown`) on each lead so the Founder sees *why* an account scored `88`.
  3. **Multi-Page People & Contact Enrichment:**
     - Crawl homepage + up to 3 high-yield internal pages (`/about`, `/team`, `/our-team`, `/doctors`, `/leadership`, `/contact`) under `safePublicFetchText` SSRF guard.
     - Extract `JSON-LD` (`Person`, `Dentist`, `Physician`, `Organization.founder/employee`), named leadership bios, role-specific vs generic inbox classification (`dr.smith@` > `frontdesk@` > `info@`), and DNS MX check (`dns.resolveMx`) so dead domains are never queued for outreach.
  4. **Code-Enforced Outreach QA (`write-outreach-outreach-qa`):**
     - Before `send_campaign` enters Blackboard approvals, verify: <=90 words on Touch 1, zero banned AI openers (`"I hope this finds you well"`), verified lead domain (`stage !== "disqualified"`), non-empty personalization proof tied to `lead.signal`, and opt-out/compliance footer where required.
- **Acceptance Proof:**
  - Live benchmark on `DentFlow` (brick-and-mortar clinics) and a B2B SaaS project proving `0` off-industry SaaS false positives in `Qualified` leads, multi-page doctor/founder extraction, MX verification, and Outreach QA enforcement.

---

### Workstream 5 (`WS-5`): Multimodal Vision Critic Loop, Strict Demo Step Verification & Ad Archetypes (`media-engine.ts`)
- **Goal:** Give `creative` real visual taste, self-critique, and honest reporting (`make-static-ads-render-review` + `honest-review` + `goose-video` archetypes).
- **Scope & Target Files:**
  - `backend/src/company/media-engine.ts`
  - `backend/src/company/company-tools-dispatcher.ts`
- **Key Deliverables:**
  1. **Strict Playwright Step Verification (Kill Silent Static Fallbacks):**
     - Track every `steps[]` action in `recordAppDemoVideo` (`selector_found`, `dom_mutated`, `console_errors`, `vite_error_overlay_detected`).
     - If the live app shows a Vite compile error overlay, blank root, or spinner, or if a required step selector fails to match, **fail fast with exact DOM diagnostics** (`available interactive selectors: [...]`) instead of silently rendering a static screenshot zoom video.
  2. **Multimodal Vision Critic & Auto-Remake Loop (`critiqueRenderedMedia`):**
     - Pass rendered PNG cards, carousel slides, and MP4 keyframes (`start`, `mid`, `end`) to the active multimodal model in `modelsService` with a strict structured JSON rubric:
       - `legibility_ok` (no clipped/overlapping text, readable contrast)
       - `copy_exact_match` (all visible words match approved spec; zero garbled characters)
       - `ui_state_valid` (real app UI visible; no error overlay or empty loading spinner)
       - `brand_tokens_applied`
     - Automatically adjust layout density / font scale and re-render up to **2 tries** on failure (`make-static-ads-fix-rejected`), and attach an `honest-review` audit summary (`checked_by: "vision_model"`, `human_watch_checklist: [...]`) to the Blackboard artifact!
  3. **High-Converting Ad & Video Templates (`make-static-ads` + `goose-video`):**
     - Add 4 battle-tested templates alongside `ui_callout` and `before_after`:
       - `voc_quote_card` (verbatim customer quote + source context + product UI relief)
       - `us_vs_them_grid` (3-row factual comparison table)
       - `metric_proof_card` (hero number + mechanism + verified qualifier)
       - `sms_thread_video` (animated 2-way iMessage/SMS conversation clip inspired by `goose-video/imessage-video-ad` with crisp message bubble timing and sound effects!).
- **Acceptance Proof:**
  - Tests proving: broken/clipped HTML cards and Vite-error-screen demos are caught and rejected/re-rendered by the critic, Playwright step misses return actionable selector lists, and `sms_thread_video` + new static archetypes pass visual & FFmpeg QC.

---

### Workstream 6 (`WS-6`): Honest Campaign States & Deterministic Post-Approval Execution (Composio + Export Bundles)
- **Goal:** Never lie to the Founder that an ad or post is `"ACTIVE"` / `"PUBLISHED"` when it only exists in local JSON, and execute connected approvals deterministically with real receipts.
- **Scope & Target Files:**
  - `backend/src/company/ads-guard.ts`
  - `backend/src/company/approval-executor.ts` (new)
  - `backend/src/company/company-service.ts`
  - `frontend/src/components/BlackboardPanel.jsx` & `DepartmentOpsPanels.jsx`
- **Key Deliverables:**
  1. **Honest Ad Lifecycle States (`ads-guard.ts` + UI):**
     - Replace misleading `"ACTIVE"` on unconnected campaigns with explicit states:
       - `STAGED_DRAFT` (awaiting Founder approval)
       - `APPROVED_READY_TO_EXPORT` (Founder approved in `DRAFT_ONLY` mode — generates a 1-click downloadable **Launch Pack** with UTMs, copy CSV, and `.mp4`/`.png` assets, and accepts CSV/paste metrics import for kill-switch evaluation per GooseWorks `marketing-data-access` §3!)
       - `LIVE_ON_PLATFORM` (only set when a connected Meta/Google Ads integration returns a real `external_campaign_id`!).
  2. **Deterministic Post-Approval Executor (`approval-executor.ts`):**
     - On `POST /approvals/:id/resolve` (`status: "approved"`):
       - Inspect live connection readiness (`computeCompanyReadiness` + Agenta/Composio connected tools).
       - **Connected (`READY`):** Execute the deterministic provider/Composio action, verify HTTP success, store `{ approval_id, provider, external_id, external_url, executed_at }` in SQLite `execution_receipts`, and display the clickable live URL badge on the Blackboard card.
       - **Unconnected (`DRAFT_ONLY`):** Mark `"approved_draft"` with 1-click **Connect Account to Publish** or **Download Launch Pack** — never fire a blind LLM continuation turn that burns tokens without a connected publishing tool.
- **Acceptance Proof:**
  - End-to-end verification of both `DRAFT_ONLY` (honest `APPROVED_READY_TO_EXPORT` + downloadable Launch Pack, zero fake `"ACTIVE"` badge) and `READY` (connected provider execution recording verified `external_id` / `external_url` receipt in SQLite).

---

## 4. Recommended Execution Order

1. **`WS-1` (SQLite Company Store, Persistent Locks & Durable Runner Build)** — *Foundation first: takes ~1 session, fixes data-loss races and persistent locks that `WS-3`, `WS-4`, and `WS-6` build upon.*
2. **`WS-2` (Disk-Backed Markdown Skill Engine + Full GooseWorks Playbooks/Atoms & `marketingskills`)** — *Replaces compressed `.ts` strings with real, full-depth `.md` playbooks & atoms.*
3. **`WS-3` (Stateful Brand Brain: `claims-gate`, Quantitative `voice-card`, `voc-bank`)** — *Wires GooseWorks's core brand/claims/voice contracts into SQLite + `ArtifactOutputValidator`.*
4. **`WS-4` (ICP-Verified Lead Discovery, Multi-Page People Enrichment & Outreach QA)** — *Fixes `@Sales` lead quality and outreach gates.*
5. **`WS-5` (Multimodal Vision Critic Loop, Strict Demo Step Verification & Ad Archetypes)** — *Upgrades `@Creative` media quality and self-critique.*
6. **`WS-6` (Honest Campaign States & Deterministic Post-Approval Execution)** — *Closes the last mile of real vs draft execution.*
