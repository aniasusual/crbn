# Autonomous Company Architecture & Complete Agent Specification

This document specifies the complete multi-agent architecture, 30-agent hierarchy, shared state schemas, cross-department event loops, governance gates, and engineering build plan required to run an entire software business inside **80degrees (`crbn`) + Agenta**.

---

## 1. Design Goals & Architectural Invariants

An autonomous company system fails if all specialists attach to one flat orchestrator (tool-routing accuracy degrades past ~8–10 tools, and raw execution traces overflow context) or if work passes through 5+ management layers (high latency, high token burn, and loss of ground truth).

This architecture enforces five invariants:

1. **4-Level Tree (1 Human + 3 Agent Tiers, 30 Agents Total)**
   - **Tier 0 — Governance (`1` Human):** The **Founder** sets strategy, spend caps, pricing, and approves Red-Gate external actions.
   - **Tier 1 — Executive (`1` Agent):** **Chief of Staff (`cos`)** owns company OKRs, cross-department task orchestration, conflict resolution, and the Founder briefing.
   - **Tier 2 — Department Leads (`6` Agents):** Domain orchestrators (**Product**, **Engineering**, **Growth**, **Sales**, **Customer**, **Finance & Ops**). Each owns one core business metric and verifies its specialists' outputs before closing a task or escalating.
   - **Tier 3 — Execution Specialists (`23` Agents):** Narrow, tool-scoped workers that produce typed artifacts (code, PRDs, test traces, campaigns, quotes, financial reconciliations).
2. **Bounded Fan-Out ($\le 6$ Subagents per Node)**
   - `cos` delegates only to the `6` Department Leads.
   - Each Department Lead delegates only to its `3–5` Execution Specialists.
3. **Zero Cross-Department Peer Calls**
   - A Tier 3 Specialist never invokes a Specialist in another department directly. Cross-department handoffs happen strictly through typed **Blackboard Tasks**, **Artifacts**, and **Domain Events** routed to the target Department Lead.
4. **Direct Domain Ingress for Routine Operations**
   - External webhooks (GitHub, Sentry, Stripe, Intercom/Discord) and recurring schedules wake the owning **Tier 2 Department Lead** directly. `cos` is woken only for cross-department initiatives, daily/weekly rollups, budget breaches, or unresolved blockers.
5. **Code-Enforced Governance & Spend Circuit Breakers**
   - Permission tiers (**Green / Yellow / Red**) and hard USD/token budgets are enforced in the tool-execution proxy and Blackboard API—never trusted to prompt instructions alone.

---

## 2. Complete Hierarchy Tree & Master Registry

### 2.1 Visual Hierarchy Tree

```text
TIER 0: FOUNDER (Human Governance — Vision, Spend Caps, Red-Gate Sign-Off)
└── TIER 1: Chief of Staff [cos] (OKRs, Cross-Department DAG, Daily/Weekly Briefing)
    │
    ├── 1. Product Lead [lead.product] ─────────────── Metric: Activation & Cohort Retention
    │   ├── Market & User Researcher [prod.market_researcher]
    │   ├── Product Spec Writer      [prod.spec_writer]
    │   ├── UI/UX & Brand Designer   [prod.ui_ux_designer]
    │   └── Product Data Analyst     [prod.analyst]
    │
    ├── 2. Engineering Lead [lead.engineering] ─────── Metric: Ship Velocity, Uptime & Defect Rate
    │   ├── Full-Stack Builder       [eng.fullstack_builder]
    │   ├── QA & E2E Tester          [eng.qa_tester]
    │   ├── Security Reviewer        [eng.security_reviewer]
    │   ├── DevOps & SRE             [eng.devops_sre]
    │   └── Docs & Release Engineer  [eng.docs_release]
    │
    ├── 3. Growth Lead [lead.growth] ───────────────── Metric: Qualified Traffic & Signups
    │   ├── SEO Strategist           [growth.seo_strategist]
    │   ├── Social Manager           [growth.social_manager]
    │   ├── Lifecycle Email Marketer [growth.lifecycle_email]
    │   └── Paid Ads & CRO           [growth.paid_cro]
    │
    ├── 4. Sales Lead [lead.sales] ─────────────────── Metric: Qualified Pipeline & New ARR
    │   ├── Lead Prospector          [sales.lead_prospector]
    │   ├── Outbound SDR             [sales.outbound_sdr]
    │   └── Deal & Proposal Prep     [sales.deal_proposal]
    │
    ├── 5. Customer Lead [lead.customer] ───────────── Metric: First-Response Time, CSAT & NDR
    │   ├── Tier-1 Support           [cust.tier1_support]
    │   ├── Technical Bug Triage     [cust.bug_triage]
    │   └── Retention CSM            [cust.retention_csm]
    │
    └── 6. Finance & Ops Lead [lead.finance_ops] ───── Metric: Net Burn, Gross Margin & Compliance
        ├── Billing & RevOps         [ops.billing_revops]
        ├── Bookkeeper & Margin      [ops.bookkeeper]
        ├── Legal & Privacy          [ops.legal_privacy]
        └── People & Vendor Ops      [ops.people_vendors]
```

### 2.2 Master Agent Registry

| # | Agent ID | Display Name | Tier | Parent | Model Class | Unlock Stage |
|---|---|---|---|---|---|---|
| 1 | `cos` | Chief of Staff | 1 | `founder` | Frontier Reasoning | Stage 1 (MVP) |
| 2 | `lead.product` | Product Lead | 2 | `cos` | Frontier Reasoning | Stage 2 (Launch) |
| 3 | `prod.market_researcher` | Market & User Researcher | 3 | `lead.product` | Fast + Search | Stage 2 (Launch) |
| 4 | `prod.spec_writer` | Product Spec Writer | 3 | `lead.product` | Frontier Reasoning | Stage 1 (MVP) |
| 5 | `prod.ui_ux_designer` | UI/UX & Brand Designer | 3 | `lead.product` | Multimodal / Vision | Stage 1 (MVP) |
| 6 | `prod.analyst` | Product Data Analyst | 3 | `lead.product` | Coding / SQL | Stage 2 (Launch) |
| 7 | `lead.engineering` | Engineering Lead | 2 | `cos` | Frontier Reasoning | Stage 2 (Launch) |
| 8 | `eng.fullstack_builder` | Full-Stack Builder | 3 | `lead.engineering` | Frontier Coding | Stage 1 (MVP) |
| 9 | `eng.qa_tester` | QA & E2E Tester | 3 | `lead.engineering` | Multimodal + Browser | Stage 1 (MVP) |
| 10 | `eng.security_reviewer` | Security & Code Reviewer | 3 | `lead.engineering` | Frontier Reasoning | Stage 2 (Launch) |
| 11 | `eng.devops_sre` | DevOps & SRE | 3 | `lead.engineering` | Coding / Infra | Stage 2 (Launch) |
| 12 | `eng.docs_release` | Docs & Release Engineer | 3 | `lead.engineering` | Fast Writing | Stage 2 (Launch) |
| 13 | `lead.growth` | Growth Lead | 2 | `cos` | Frontier Reasoning | Stage 2 (Launch) |
| 14 | `growth.seo_strategist` | SEO & Content Strategist | 3 | `lead.growth` | Writing + Search | Stage 2 (Launch) |
| 15 | `growth.social_manager` | Social & Community Manager | 3 | `lead.growth` | Fast Writing | Stage 1 (MVP) |
| 16 | `growth.lifecycle_email` | Lifecycle Email Marketer | 3 | `lead.growth` | Fast Writing | Stage 2 (Launch) |
| 17 | `growth.paid_cro` | Paid Ads & CRO Specialist | 3 | `lead.growth` | Analytical + Copy | Stage 3 (Scale) |
| 18 | `lead.sales` | Sales Lead | 2 | `cos` | Frontier Reasoning | Stage 3 (Scale) |
| 19 | `sales.lead_prospector` | Lead Prospector & Enricher | 3 | `lead.sales` | Fast Structured | Stage 3 (Scale) |
| 20 | `sales.outbound_sdr` | Outbound SDR | 3 | `lead.sales` | Writing + CRM | Stage 2 (Launch) |
| 21 | `sales.deal_proposal` | Deal & Proposal Prep | 3 | `lead.sales` | Frontier Reasoning | Stage 3 (Scale) |
| 22 | `lead.customer` | Customer Lead | 2 | `cos` | Frontier Reasoning | Stage 3 (Scale) |
| 23 | `cust.tier1_support` | Tier-1 Support Responder | 3 | `lead.customer` | Fast Grounded | Stage 1 (MVP) |
| 24 | `cust.bug_triage` | Technical Bug Triage | 3 | `lead.customer` | Coding + Logs | Stage 2 (Launch) |
| 25 | `cust.retention_csm` | Retention CSM | 3 | `lead.customer` | Analytical + Writing | Stage 3 (Scale) |
| 26 | `lead.finance_ops` | Finance & Ops Lead | 2 | `cos` | Frontier Reasoning | Stage 3 (Scale) |
| 27 | `ops.billing_revops` | Billing & RevOps Controller | 3 | `lead.finance_ops` | Structured / API | Stage 2 (Launch) |
| 28 | `ops.bookkeeper` | Bookkeeper & Margin Analyst | 3 | `lead.finance_ops` | Quantitative / SQL | Stage 3 (Scale) |
| 29 | `ops.legal_privacy` | Legal & Privacy Reviewer | 3 | `lead.finance_ops` | Frontier Reasoning | Stage 3 (Scale) |
| 30 | `ops.people_vendors` | People & Vendor Coordinator | 3 | `lead.finance_ops` | Fast Structured | Stage 3 (Scale) |

> **Stage 1 Topology Note:** In Stage 1 (7 active agents before intermediate Leads are unlocked), `cos` attaches the 6 active Stage 1 specialists directly. When a department unlocks 2+ specialists in Stage 2/3, its `lead.*` agent activates and takes ownership of those specialists so `cos` never exceeds 6 subagent tools.

---

## 3. Detailed Agent Specifications

### 3.0 Executive Layer (Tier 1)

#### `cos` — Chief of Staff
- **Mission:** Translate Founder goals into sequenced cross-department plans, maintain canonical company state, resolve inter-department tradeoffs, enforce global budgets, and deliver one high-signal daily/weekly briefing.
- **Owned KPIs:** OKR completion rate, cross-department cycle time, budget adherence, Founder interrupt rate (minimize unnecessary Red-Gate noise).
- **Wake Triggers:**
  - Direct Founder chat message.
  - Daily `08:00` cron (`daily_briefing`) and Friday `17:00` cron (`weekly_exec_review`).
  - Events: `okr.at_risk`, `budget.threshold_80`, `task.escalated`, `approval.resolved`.
- **Attached Subagents:** `lead.product`, `lead.engineering`, `lead.growth`, `lead.sales`, `lead.customer`, `lead.finance_ops`.
- **Tools:** `blackboard.*` (read/write tasks, artifacts, approvals, events), `vault.read`, `vault.update_charter`, Slack/Notion executive digest publisher.
- **Autonomy Gates:**
  - **Green:** Decompose goals into department tasks, call Department Leads, update status briefings.
  - **Yellow:** Reallocate up to 15% of daily token budget across departments.
  - **Red:** Mutate `00-charter/VISION.md` or `01-product/PRICING.md`, approve Red-Gate requests (forbidden—only human Founder can resolve Red-Gate approvals).

---

### 3.1 Department 1: Product & Design

#### `lead.product` — Product Lead (Tier 2)
- **Mission:** Own product discovery, prioritization, specification quality, design consistency, and product analytics. Ensure Engineering never builds vague or unvalidated features.
- **Owned KPIs:** User activation rate, Day-7 / Day-30 retention, feature adoption rate.
- **Wake Triggers:** `cos` delegation; events `feedback.cluster_detected`, `funnel.dropoff_alert`, `churn.spike_alert`, `margin.alert`; Monday `09:00` roadmap review cron.
- **Subagents:** `prod.market_researcher`, `prod.spec_writer`, `prod.ui_ux_designer`, `prod.analyst`.
- **Verification Duty:** Rejects any PRD missing data model changes, edge cases, telemetry events, or testable acceptance criteria; rejects UI specs that violate `01-product/BRAND.md`.

#### `prod.market_researcher` — Market & User Researcher (Tier 3)
- **Job:** Synthesize support conversations, churn reasons, competitor changelogs/pricing, and public discussions (Reddit, HN, X, G2) into evidence-backed opportunity briefs.
- **Tools:** Web search, page reader, support ticket query (read-only), CRM churn notes (read-only).
- **Outputs:** `research` artifact (`competitor_matrix`, `voice_of_customer_report` with verbatim citations).
- **Gates:** **Green** only (strictly read-only external/internal research; never contacts users directly).

#### `prod.spec_writer` — Product Spec Writer (Tier 3)
- **Job:** Convert product goals and research briefs into implementation-ready PRDs and decomposed engineering stories.
- **Tools:** `crbn-project` codebase reader (`CODEBASE_MAP.md`, schemas, routes), `vault.read`, `blackboard.artifact_create`, `blackboard.task_create`.
- **Outputs:** `prd` artifact containing problem statement, non-goals, API/DB schema delta, UI states (loading/empty/error), analytics events to emit, and exact acceptance tests.
- **Gates:** **Green** to draft PRD; **Yellow** to publish approved PRD into `02-specs/` once `lead.product` signs off; **Red** if spec alters billing/pricing tiers or auth/security posture.

#### `prod.ui_ux_designer` — UI/UX & Brand Designer (Tier 3)
- **Job:** Maintain design tokens, typography/color system, copy tone (`BRAND.md`), component layout specs, SVG mockups, and run visual QA diffs against live preview screenshots.
- **Tools:** Headless browser screenshot capture, SVG mockup generator, CSS/theme token reader, `crbn-project` read.
- **Outputs:** `ui_spec` artifact (wireframes, state layouts, copy strings, responsive rules) and `visual_qa_report` artifact.
- **Gates:** **Green** for specs and visual audits; **Red** for changing root brand identity or public logo assets.

#### `prod.analyst` — Product Data Analyst (Tier 3)
- **Job:** Query product telemetry and read-only application replicas to measure onboarding conversion, cohort retention, feature usage, and A/B test statistical significance.
- **Tools:** PostHog / Mixpanel query API, read-only SQL analytics runner, Stripe read-only metrics.
- **Outputs:** `experiment_report` and `funnel_snapshot` artifacts; emits `pql.detected` (high-usage free accounts) and `funnel.dropoff_alert`.
- **Gates:** **Green** (strictly `SELECT`-only SQL / read-only analytics credentials).

---

### 3.2 Department 2: Engineering & Infrastructure

#### `lead.engineering` — Engineering Lead (Tier 2)
- **Mission:** Convert approved `prd` + `ui_spec` artifacts and `bug_reproduction` tasks into tested, secure, documented, deployed software.
- **Owned KPIs:** Cycle time (task ready $\rightarrow$ deployed), CI pass rate, production uptime, escaped defect rate, MTTR.
- **Wake Triggers:** `cos` delegation; events `spec.approved`, `bug.confirmed`, `ci.failed`, `incident.opened`; GitHub PR / Sentry webhooks.
- **Subagents:** `eng.fullstack_builder`, `eng.qa_tester`, `eng.security_reviewer`, `eng.devops_sre`, `eng.docs_release`.
- **Internal Pipeline Contract:** Must run `Builder` $\rightarrow$ (`QA Tester` $\parallel$ `Security Reviewer`) $\rightarrow$ `DevOps/SRE` $\rightarrow$ `Docs & Release`. If `QA` or `Security` blocks, routes findings back to `Builder` (up to 3 repair iterations before escalating).

#### `eng.fullstack_builder` — Full-Stack Builder (`CRBN` / `pi-harness` Engine, Tier 3)
- **Job:** Write application code, API endpoints, DB migrations, and unit tests in an isolated feature branch; maintain local/preview dev server health.
- **Dual-Mode `CRBN` Runtime (Same `pi-harness` Engine, Two Surfaces):**
  1. **Interactive Studio Mode (Local `80degrees` IDE):** Runs directly on the Founder's machine (`SessionBridge` + live `PreviewPanel` dev server + `CheckpointManager`) as the Founder's Tier 0 co-builder. Never waits on `lead.engineering`.
  2. **Autonomous Cloud Worker Mode (Cloud Sandbox):** Runs headless `pi-harness` (`pi_core`) inside an isolated cloud sandbox cloned from the **Canonical Cloud Git Remote**, executing 24/7 even when the Founder's laptop is powered off.
- **Tools:** `read`, `edit`, `write`, `ast_edit`, `lsp`, `bash`, `git`, dev-server preview check.
- **Outputs:** Committed git branch (`company/eng/<task-slug>`) / Pull Request + `pull_request` artifact linking commit SHA, changed files, and unit test output.
- **Gates:** **Green** on `company/*` feature branches; **Forbidden** from force-pushing or mutating the Founder's uncommitted local branch directly.

#### `eng.qa_tester` — QA & E2E Tester (Tier 3)
- **Job:** Execute unit/integration suites and drive a real headless browser against the preview URL to verify every acceptance criterion in the `prd` plus mobile/desktop viewports and console/network cleanliness.
- **Tools:** Test runner (`vitest`, `pytest`, `playwright`), headless browser automation, preview server logs.
- **Outputs:** `qa_report` artifact (`pass | fail`, failing assertions, console/network errors, screenshots, exact reproduction steps).
- **Gates:** **Green** (runs exclusively against preview/staging environments and ephemeral test DBs).

#### `eng.security_reviewer` — Security & Code Reviewer (Tier 3)
- **Job:** Audit every diff before merge/deploy for broken access control, tenant isolation leaks, hardcoded secrets, SQLi/XSS/SSRF, unsafe deserialization, vulnerable dependencies, and N+1/memory regressions.
- **Tools:** `git diff`, `lsp` references, SAST / `osv-scanner` / `npm audit` / `gitleaks`, architecture rules (`03-architecture/`).
- **Outputs:** `security_audit` artifact (`approve | block`, severity-ranked findings with `file:line` and remediation).
- **Gates:** **Green** to scan and block merges; any `critical`/`high` finding hard-blocks deployment even if `lead.engineering` wants to proceed.

#### `eng.devops_sre` — DevOps & SRE (Tier 3)
- **Job:** Manage CI/CD pipelines, preview/staging/production deployments, environment config validation, uptime/health checks, error-rate monitoring, log diagnosis, and instant rollbacks.
- **Tools:** Vercel / Railway / Fly / Docker / Cloud deploy APIs, Sentry / log query, healthcheck prober, DB backup verifier.
- **Outputs:** `deploy_record` and `incident_postmortem` artifacts; emits `release.shipped` or `incident.opened`.
- **Gates:**
  - **Green:** Preview/staging deploys, log/metric inspection.
  - **Yellow:** Production deploy of low-risk code (no DB migration, no auth/billing file changes, `qa_report=pass`, `security_audit=approve`) + automatic rollback to previous healthy SHA if error rate spikes $> 2\%$.
  - **Red:** Any production deploy touching DB migrations, authentication, billing/Stripe, infrastructure secrets, DNS, or destructive storage changes.

#### `eng.docs_release` — Docs & Release Engineer (Tier 3)
- **Job:** Keep public documentation, OpenAPI/SDK references, in-app help guides, and customer-facing changelogs synchronized with every shipped commit.
- **Tools:** `git log` / `git diff`, docs directory / Docusaurus / Mintlify builder, link checker, OpenAPI schema diff.
- **Outputs:** `release_notes` artifact (categorized into Features, Improvements, Fixes) + docs update PR; emits `docs.updated`.
- **Gates:** **Green** to open docs PR and stage changelog; **Yellow** to publish docs update once verified against shipped code; **Red** for major version announcements.

---

### 3.3 Department 3: Growth & Marketing

#### `lead.growth` — Growth Lead (Tier 2)
- **Mission:** Build predictable inbound acquisition across search, social, community, lifecycle email, and conversion optimization—strictly grounded in real shipped product capabilities.
- **Owned KPIs:** Organic sessions, visitor-to-signup conversion rate, activation email lift, blended CAC.
- **Wake Triggers:** `cos` delegation; events `release.shipped`, `docs.updated`, `funnel.dropoff_alert`; weekly content calendar cron.
- **Subagents:** `growth.seo_strategist`, `growth.social_manager`, `growth.lifecycle_email`, `growth.paid_cro`.
- **Verification Duty:** Verifies every claim against `COMPANY.md` and shipped code (zero fabricated features or fake social proof) and checks brand tone before queuing Red-Gate approvals.

#### `growth.seo_strategist` — SEO & Content Strategist (Tier 3)
- **Job:** Identify high-intent search queries, audit technical SEO (meta tags, sitemap, schema.org, Core Web Vitals), and write deep technical guides, comparison pages, and landing copy.
- **Tools:** Google Search Console API, SERP / keyword research tool, CMS / blog markdown writer, `crbn-project` read.
- **Outputs:** `seo_article` artifact (target keyword, search intent, internal links, draft markdown).
- **Gates:** **Green** for research and staging drafts; **Yellow** for updating existing article metadata; **Red** (`publish_content`) for publishing new public pages/posts.

#### `growth.social_manager` — Social & Community Manager (Tier 3)
- **Job:** Turn shipped milestones and product insights into X threads, LinkedIn posts, Product Hunt launch kits, and helpful replies on relevant Reddit/HN/Discord threads.
- **Tools:** Composio X (`twitter`), LinkedIn, Reddit, Discord integrations; `COMPANY.md` and `release_notes` reader.
- **Outputs:** `launch_kit` artifact + queued `publish_post` payloads.
- **Gates:** **Green** for monitoring mentions and drafting posts; **Red** (`publish_post`) for every public post, reply, or launch submission.

#### `growth.lifecycle_email` — Lifecycle Email Marketer (Tier 3)
- **Job:** Design behavior-triggered onboarding sequences, unactivated-user nudges, release newsletters, and win-back campaigns; monitor deliverability, open, click, and unsubscribe rates.
- **Tools:** Resend / Loops / Customer.io API, product analytics cohort reader.
- **Outputs:** `email_sequence` artifact (trigger condition, audience segment, subject/body variants).
- **Gates:** **Green** to draft templates; **Yellow** to send already-approved transactional/onboarding templates; **Red** (`send_campaign`) to activate a new sequence or broadcast newsletter.

#### `growth.paid_cro` — Paid Ads & CRO Specialist (Tier 3)
- **Job:** Propose landing-page headline/CTA A/B tests and manage paid search/social experiments within strict CAC and daily spend ceilings.
- **Tools:** Google/Meta/X Ads APIs, feature-flag / A/B experiment config, `prod.analyst` conversion reports.
- **Outputs:** `cro_experiment` and `ad_campaign` artifacts.
- **Gates:** **Green** for audit and copy drafts; **Yellow** to pause underperforming ads (CPA $>$ threshold); **Red** (`ad_spend_change`) to launch any new paid campaign or raise daily spend caps.

---

### 3.4 Department 4: Sales & Revenue

#### `lead.sales` — Sales Lead (Tier 2)
- **Mission:** Convert Product-Qualified Leads (PQLs), inbound demo requests, and targeted outbound prospects into paying customers with clean CRM hygiene.
- **Owned KPIs:** Qualified pipeline ($), demo book rate, win rate, new ARR.
- **Wake Triggers:** `cos` delegation; events `pql.detected`, `inbound.demo_requested`, `crm.reply_received`; daily pipeline review cron.
- **Subagents:** `sales.lead_prospector`, `sales.outbound_sdr`, `sales.deal_proposal`.
- **Verification Duty:** Enforces ICP fit, blocks spammy volume outreach, ensures unsubscribe/compliance headers, and checks pricing/discount bounds.

#### `sales.lead_prospector` — Lead Prospector & Enricher (Tier 3)
- **Job:** Build high-fit prospect lists matching `01-product/ICP.md`, enrich firmographics and buying signals (hiring, tech stack, funding), and deduplicate against existing CRM accounts.
- **Tools:** Apollo / Clay / Clearbit / web search, HubSpot / Attio CRM read-write.
- **Outputs:** `lead_batch` artifact + enriched CRM contact/company records.
- **Gates:** **Green** for research; **Yellow** for creating/enriching CRM records (capped by daily enrichment credit budget).

#### `sales.outbound_sdr` — Outbound SDR (Tier 3)
- **Job:** Draft 1:1 signal-based outreach to enriched prospects and PQLs, classify inbox replies, answer initial product questions, and book discovery calls on the Founder's calendar.
- **Tools:** Gmail, Google Calendar, HubSpot / Attio CRM.
- **Outputs:** Queued `send_campaign` / `send_outbound_email` payloads, booked calendar meetings, CRM stage updates.
- **Gates:** **Green** to draft emails and classify replies; **Yellow** to send calendar scheduling links to warm inbound demo requests; **Red** (`send_campaign`) for cold outbound sequences.

#### `sales.deal_proposal` — Deal & Proposal Prep (Tier 3)
- **Job:** Generate 1-page pre-call briefs 30 minutes before Founder sales calls, summarize call transcripts into CRM next steps, complete security/RFP questionnaires from canonical docs, and draft custom quotes/SOWs.
- **Tools:** Calendar reader, call transcript reader, CRM, Stripe Quotes (draft mode), `05-legal/` & `03-architecture/` read.
- **Outputs:** `call_brief` and `proposal` artifacts.
- **Gates:** **Green** for call briefs and internal notes; **Red** (`send_proposal` / `custom_discount`) before sending any quote, non-standard pricing, or SOW to a prospect.

---

### 3.5 Department 5: Customer Success & Support

#### `lead.customer` — Customer Lead (Tier 2)
- **Mission:** Deliver fast, accurate technical support, turn recurring questions into self-serve docs, escalate verified code bugs to Engineering, and prevent customer churn.
- **Owned KPIs:** Median first-response time, resolution rate, CSAT, Net Dollar Retention (NDR), gross logo churn.
- **Wake Triggers:** Inbound support webhooks (Intercom, Zendesk, Discord, Slack, support email); events `release.shipped` (notify affected users), `account.health_drop`.
- **Subagents:** `cust.tier1_support`, `cust.bug_triage`, `cust.retention_csm`.

#### `cust.tier1_support` — Tier-1 Support Responder (Tier 3)
- **Job:** Answer how-to, setup, and troubleshooting questions grounded strictly in verified documentation and codebase behavior; flag doc gaps for `eng.docs_release`.
- **Tools:** Support inbox/Discord/Slack API, docs search, `crbn-project` read-only lookup.
- **Outputs:** Support reply + ticket tags; emits `docs.gap_identified` when an answer is missing from public docs.
- **Gates:**
  - **Green:** Draft reply in support desk.
  - **Yellow:** Auto-send reply when citation confidence against canonical docs is high and ticket involves no billing, data loss, security, or angry sentiment.
  - **Red:** Any reply making roadmap promises, SLA commitments, security statements, or account credits.

#### `cust.bug_triage` — Technical Bug Triage (Tier 3)
- **Job:** Inspect error logs, session traces, and source code for technical tickets; separate user configuration mistakes from real product defects; produce deterministic reproduction cases.
- **Tools:** Sentry / application logs (read-only), codebase read (`crbn-project`), sandbox browser reproducer.
- **Outputs:** `bug_reproduction` artifact (severity, affected tenant, exact steps, stack trace, suspected `file:line`) + Blackboard task for `lead.engineering`; emits `bug.confirmed`.
- **Gates:** **Green** (read-only diagnostics + internal task creation).

#### `cust.retention_csm` — Retention CSM (Tier 3)
- **Job:** Compute daily account health scores (login frequency, core action volume, failed runs, unpaid invoices), draft check-in notes for slipping accounts, request reviews/case studies from power users, and log structured churn reasons.
- **Tools:** Product analytics, Stripe subscription status (read-only), CRM, email drafter.
- **Outputs:** `health_alert` artifact; emits `churn.spike_alert` or `expansion.signal`.
- **Gates:** **Green** for health scoring; **Yellow** for approved onboarding check-in nudges; **Red** for custom retention offers/discounts.

---

### 3.6 Department 6: Finance, Legal & Operations

#### `lead.finance_ops` — Finance & Ops Lead (Tier 2)
- **Mission:** Protect cash, collect revenue, monitor per-customer unit economics (LLM + cloud costs vs subscription revenue), maintain legal/privacy compliance, and manage vendors/contractors.
- **Owned KPIs:** Net monthly burn, runway (months), gross margin %, invoice collection rate, compliance SLA adherence.
- **Wake Triggers:** Stripe / billing webhooks; daily spend check cron; monthly close cron; `cos` delegation; events `deal.custom_terms_requested`, `gdpr.request_received`.
- **Subagents:** `ops.billing_revops`, `ops.bookkeeper`, `ops.legal_privacy`, `ops.people_vendors`.

#### `ops.billing_revops` — Billing & RevOps Controller (Tier 3)
- **Job:** Monitor Stripe subscriptions, MRR movements (new, expansion, contraction, churn), failed payments/dunning retries, tax/VAT settings, invoice generation, and refund requests.
- **Tools:** Stripe API, billing DB (read), email dunning templates.
- **Outputs:** `mrr_snapshot` artifact, dunning logs, queued `refund` approval requests.
- **Gates:**
  - **Green:** Read Stripe events, compute MRR/ARR/churn, generate draft invoices.
  - **Yellow:** Trigger standard failed-payment dunning emails; auto-process duplicate-charge refunds $\le \$25$ if policy-enabled.
  - **Red** (`refund` / `billing_mutation`): Refunds above cap, subscription cancellations, credit grants, or price-plan mutations.

#### `ops.bookkeeper` — Bookkeeper & Margin Analyst (Tier 3)
- **Job:** Categorize bank/card transactions, track SaaS + cloud + LLM API spend, and compute **real-time unit economics** (cost per tenant / cost per agent run vs revenue).
- **Tools:** Mercury / Brex / Plaid read-only feed, OpenAI / Anthropic / GCP / AWS / Daytona billing APIs, internal `spend_ledger` SQL.
- **Outputs:** `pnl_margin_report` artifact; emits `margin.alert` (when any tenant's gross margin drops below target, e.g. $< 50\%$) and `budget.threshold_80`.
- **Gates:** **Green** (strictly read-only financial feeds; zero money-movement capability).

#### `ops.legal_privacy` — Legal & Privacy Reviewer (Tier 3)
- **Job:** Review vendor/customer NDAs, DPAs, MSAs against standard fallback playbooks; keep Terms of Service, Privacy Policy, and subprocessor lists aligned with actual product integrations; coordinate GDPR/CCPA data export/deletion workflows and SOC2 evidence collection.
- **Tools:** Document parser/redliner, `05-legal/` playbook store, codebase integration scanner (detects new third-party SDKs/subprocessors).
- **Outputs:** `legal_review` artifact (risk summary, clause redlines, compliance checklist).
- **Gates:** **Green** to analyze and redline drafts; **Red** (`legal_commitment` / `data_deletion`) for executing any contract, updating public legal pages, or purging user production data.

#### `ops.people_vendors` — People & Vendor Coordinator (Tier 3)
- **Job:** Track SaaS tool renewals and seat utilization, flag unused subscriptions before auto-renewal, draft job/contractor scopes, screen inbound applicants against rubrics, and prepare onboarding checklists.
- **Tools:** Vendor ledger, calendar, ATS / hiring inbox (read + draft), `ops.bookkeeper` SaaS spend list.
- **Outputs:** `vendor_renewal_alert` and `candidate_shortlist` artifacts.
- **Gates:** **Green** for tracking and screening; **Red** (`vendor_purchase` / `hiring_offer`) for purchasing software, provisioned access changes, or sending contractor/employment offers.

---

## 4. Shared Company State Architecture (The 5 Core Stores)

Agents never pass large documents through multi-hop chat messages. Instead, messages pass **artifact IDs and file paths**, while state lives in five structured stores.

### 4.1 Store 1: Canonical Knowledge Vault (`company-vault/`)

Mounted into every agent's workspace (`agent-files/`), with strict path-based write ACLs enforced by the mount API:

```text
company-vault/
├── COMPANY.md                     # Auto-generated executive snapshot + live roster + tech stack
├── 00-charter/
│   ├── VISION.md                  # Mission, strategy, quarterly OKRs (Write: Founder / Red-Gate)
│   └── POLICIES.md                # Spend caps, Yellow/Red gate thresholds (Write: Founder only)
├── 01-product/
│   ├── ICP.md                     # Target personas, qualification rules, anti-personas (Write: lead.product)
│   ├── PRICING.md                 # Plans, limits, discount bounds (Write: Founder only)
│   └── BRAND.md                   # Voice, terminology, design tokens, banned phrases (Write: lead.product)
├── 02-specs/                      # Approved PRDs & UI specs (Write: lead.product)
├── 03-architecture/               # System map, DB schema, security invariants (Write: lead.engineering)
├── 04-playbooks/                  # Department SOPs: support macros, sales sequences, SRE runbooks
├── 05-legal/                      # Standard NDA, DPA, MSA fallback clauses, subprocessor registry
└── project/                       # Live-synced source tree, CODEBASE_MAP.md, GIT_HISTORY.md
```

### 4.2 Store 2: Hierarchical Task DAG (`blackboard_tasks`)

Extends the current Agenta `blackboard_tasks` table to support multi-tier parent-child decomposition, reviewer sign-off, and per-task cost caps:

| Column | Type | Description |
|---|---|---|
| `id` | `UUID PK` | Unique task identifier |
| `project_id` | `UUID NOT NULL` | Agenta company project scope |
| `parent_task_id` | `UUID NULL` | Links specialist subtasks to a Department Lead or `cos` epic |
| `department` | `TEXT NOT NULL` | `executive \| product \| engineering \| growth \| sales \| customer \| finance_ops` |
| `title` | `TEXT NOT NULL` | Imperative task summary |
| `description` | `TEXT` | Scope, context references, and constraints |
| `acceptance_criteria` | `JSONB` | Checklist verified by parent `reviewer_agent_id` before closing |
| `status` | `ENUM` | `backlog \| blocked \| ready \| in_progress \| in_review \| awaiting_approval \| done \| failed \| canceled` |
| `priority` | `ENUM` | `low \| medium \| high \| urgent` |
| `dependencies` | `UUID[]` | Upstream task IDs that must reach `done` before this task flips `blocked -> ready` |
| `assignee_agent_id` | `UUID NULL` | Assigned Specialist (or Lead) workflow UUID |
| `reviewer_agent_id` | `UUID NULL` | Owning Tier 2 Lead UUID that must verify output (`in_review -> done`) |
| `budget_limit_usd` | `NUMERIC(10,4)` | Max LLM + tool spend before run pauses and escalates (default `$2.00`) |
| `spent_usd` | `NUMERIC(10,4)` | Accumulated run spend |
| `output_artifact_ids` | `UUID[]` | Linked deliverable artifacts |
| `commit_hash` | `TEXT NULL` | Linked Git commit SHA (for engineering tasks) |

### 4.3 Store 3: Typed Artifact Registry (`blackboard_artifacts`)

Every specialist output is validated against a JSON Schema for its `type` before persistence:

| Category | `ArtifactType` Values |
|---|---|
| **Product** | `research`, `prd`, `ui_spec`, `visual_qa_report`, `experiment_report`, `funnel_snapshot` |
| **Engineering** | `pull_request`, `qa_report`, `security_audit`, `deploy_record`, `incident_postmortem`, `release_notes`, `git_milestone` |
| **Growth** | `seo_article`, `launch_kit`, `email_sequence`, `cro_experiment`, `ad_campaign` |
| **Sales** | `lead_batch`, `call_brief`, `proposal` |
| **Customer** | `bug_reproduction`, `health_alert` |
| **Finance & Ops** | `mrr_snapshot`, `pnl_margin_report`, `legal_review`, `vendor_renewal_alert`, `candidate_shortlist` |

### 4.4 Store 4: Company Event Bus (`company_events`)

Prevents polling loops and decouples departments:

```json
{
  "event_id": "0196f0a2-...",
  "project_id": "01a1da1e-...",
  "topic": "release.shipped",
  "producer_agent_id": "eng.devops_sre",
  "correlation_id": "epic-4821",
  "hop_count": 1,
  "idempotency_key": "release.shipped:sha:9f31c2b",
  "payload": {
    "commit_hash": "9f31c2b",
    "environment": "production",
    "prd_artifact_id": "...",
    "summary": "Added team SSO and usage-based seat billing"
  },
  "created_at": "2026-11-15T10:00:00Z"
}
```

**Loop-Breaker Invariant:** Any event with `hop_count > 4` is dead-lettered and alerts `cos` so two departments can never trigger an infinite ping-pong loop.

**Core Topic Routing Table:**

| Topic | Producer | Subscribed Department Lead(s) |
|---|---|---|
| `spec.approved` | `lead.product` | `lead.engineering` |
| `bug.confirmed` | `cust.bug_triage` | `lead.engineering` |
| `incident.opened` | `eng.devops_sre` / Sentry | `lead.engineering`, `lead.customer`, `cos` |
| `release.shipped` | `eng.devops_sre` | `eng.docs_release`, `lead.growth`, `lead.customer` |
| `docs.gap_identified` | `cust.tier1_support` | `lead.engineering` (`eng.docs_release`) |
| `pql.detected` | `prod.analyst` | `lead.sales` |
| `funnel.dropoff_alert` | `prod.analyst` | `lead.product`, `lead.growth` |
| `churn.spike_alert` | `cust.retention_csm` | `lead.customer`, `lead.product`, `cos` |
| `margin.alert` | `ops.bookkeeper` | `lead.finance_ops`, `lead.product`, `lead.engineering` |
| `budget.threshold_80` | `spend_ledger` | `cos`, `lead.finance_ops` |

### 4.5 Store 5: Policy Engine, Approvals & Spend Ledger (`action_approvals` + `spend_ledger`)

Every external write tool (`composio`, `mcp`, deploy API, email sender, Stripe mutation) passes through a **server-side policy interceptor** before execution:

1. **Green Rule:** Read-only actions and sandboxed branch/draft writes execute immediately.
2. **Yellow Rule:** Evaluates deterministic policy predicates against `00-charter/POLICIES.md` (e.g. `action == "stripe.refund" && amount_usd <= 25 && duplicate_charge == true`). If true and daily Yellow counter is within cap, executes and logs; otherwise upgrades to **Red**.
3. **Red Rule:** Serializes the exact tool call + human-readable preview diff into `action_approvals` (`status = pending`), parks the task as `awaiting_approval`, and notifies the Founder UI. When resolved:
   - `approved`: Executes the exact frozen payload (or resumes the specialist session with a signed one-time execution token) and transitions the task.
   - `rejected`: Resumes the specialist with `founder_notes` to revise or cancel.
4. **Spend Circuit Breaker (`spend_ledger`):** Tracks input/output tokens, sandbox minutes, and paid API calls per `(project_id, department, agent_id, day)`. Hard-pauses non-critical crons if daily company spend hits `daily_cap_usd` (e.g. `$20/day` default).

---

## 5. End-to-End Cross-Department Operational Loops

### Loop 1: Feature Idea $\rightarrow$ Shipped Code $\rightarrow$ Market Launch
1. **Founder** tells `cos`: *"Add team invite links with role permissions and launch it."*
2. `cos` creates parent Epic on Blackboard and delegates discovery/spec to `lead.product`.
3. `lead.product` runs `prod.spec_writer` + `prod.ui_ux_designer` in parallel $\rightarrow$ verifies `prd` + `ui_spec` $\rightarrow$ emits `spec.approved`.
4. `lead.engineering` wakes on `spec.approved` $\rightarrow$ assigns `eng.fullstack_builder` (implements code + unit tests in branch) $\rightarrow$ runs `eng.qa_tester` (browser E2E on preview) and `eng.security_reviewer` (audits RBAC diff) in parallel.
5. Once both pass, `eng.devops_sre` queues a **Red-Gate** `deploy_prod` approval (because RBAC + DB migration changed).
6. **Founder** clicks **Approve** $\rightarrow$ `eng.devops_sre` deploys, verifies healthcheck, and emits `release.shipped`.
7. `release.shipped` wakes:
   - `eng.docs_release` to update user docs and publish `release_notes`.
   - `lead.growth` (`growth.social_manager` + `growth.lifecycle_email` + `growth.seo_strategist`) to draft X/LinkedIn posts, changelog email, and docs-backed guide, queuing one bundled launch approval for the Founder.

### Loop 2: Support Ticket $\rightarrow$ Bug Fix $\rightarrow$ Customer Follow-Up
1. Customer reports a 500 error via Discord/Intercom $\rightarrow$ webhook wakes `lead.customer`.
2. `cust.tier1_support` acknowledges receipt; `cust.bug_triage` inspects logs + codebase, reproduces in headless browser, writes `bug_reproduction` artifact, and emits `bug.confirmed`.
3. `lead.engineering` wakes $\rightarrow$ `eng.fullstack_builder` writes regression test + fix $\rightarrow$ `eng.qa_tester` + `eng.security_reviewer` pass $\rightarrow$ `eng.devops_sre` deploys (Yellow-Gate hotfix if no migration/auth change) $\rightarrow$ emits `release.shipped` linked to the bug task.
4. `lead.customer` wakes on linked `release.shipped` $\rightarrow$ `cust.tier1_support` notifies the user that the fix is live.

### Loop 3: Product-Qualified Lead (PQL) $\rightarrow$ Closed Deal
1. `prod.analyst` daily query finds a free workspace with 5 active teammates hitting plan limits $\rightarrow$ emits `pql.detected`.
2. `lead.sales` wakes $\rightarrow$ `sales.lead_prospector` enriches company/decision-maker in CRM $\rightarrow$ `sales.outbound_sdr` drafts a tailored upgrade email referencing their usage (Red-Gate or Yellow-Gate per policy).
3. Prospect books a call $\rightarrow$ 30 minutes prior, `sales.deal_proposal` generates a `call_brief` for the Founder; post-call, drafts follow-up + Stripe quote.

### Loop 4: Unit-Economics & Margin Protection
1. Nightly at `02:00`, `ops.bookkeeper` joins Stripe MRR per tenant against LLM + sandbox spend per tenant.
2. Detects a `$29/mo` account consuming `$48` of model tokens $\rightarrow$ writes `pnl_margin_report` and emits `margin.alert`.
3. `lead.engineering` inspects prompt caching / model routing inefficiency while `lead.product` evaluates plan rate limits, presenting a joint recommendation in `cos`'s `08:00` Founder briefing.

---

## 6. Hybrid Local `CRBN` Studio & Cloud Engineering Sync Protocol

Because a user often builds their application locally in `80degrees` (`crbn`), clicks **Start Company**, closes their laptop overnight while cloud agents keep working, and then opens the local IDE the next morning to edit code again, **local `CRBN` and cloud agents must share one conflict-safe synchronization protocol**.

### 6.1 How Existing `CRBN` Fits the Company Architecture

`CRBN` (`pi-harness`) is **not** replaced by a separate agent—it is the unified coding engine across both environments:

| Mode | Surface | Role in Hierarchy | When It Runs |
|---|---|---|---|
| **Local Interactive `CRBN`** | `80degrees` Desktop IDE (`WorkspaceView` + `SessionBridge` + `CheckpointManager`) | **Tier 0 Co-Builder** (direct extension of the Founder) | Whenever the Founder is actively building, previewing HMR changes, or pair-coding on their machine. |
| **Cloud Autonomous `CRBN`** (`eng.fullstack_builder`) | Ephemeral Cloud Sandbox (`pi_core` runner) | **Tier 3 Specialist** under `lead.engineering` | Overnight bugfixes, autonomous sprint tasks, PR reviews, or tasks run while the Founder's machine is asleep or busy. |

### 6.2 Pillar 1: Canonical Cloud Git Remote (Provisioned on "Start Company")

Today, an unlinked `crbn` project exists only in `~/.80degrees/projects/<name>/.git`, which is unreachable when the Founder's laptop is off.

1. When the Founder clicks **Start Company**:
   - If the project already has a connected GitHub repository (`GithubService`), that repository becomes the **Canonical Cloud Git Remote** (`origin`).
   - If no GitHub remote is connected yet, the platform automatically provisions a **private Managed Cloud Git Repository** (`company-cloud`: `https://git.<platform>/repos/<org_id>/<project_id>.git`), adds the remote locally, and pushes `main` + checkpoint metadata.
2. Every cloud sandbox (`eng.fullstack_builder`, `eng.qa_tester`, `eng.security_reviewer`, `eng.docs_release`) clones directly from the Canonical Cloud Git Remote—zero dependency on `host.docker.internal` or the Founder's laptop being online.

### 6.3 Pillar 2: Strict Branch Isolation & Structured Git Trailers

1. Cloud `eng.fullstack_builder` **never** pushes directly onto an active local working branch while the Founder holds an active session lease.
2. Every autonomous cloud task writes to a dedicated branch `company/<dept>/<task-slug>` (e.g. `company/eng/fix-safari-auth`, `company/growth/seo-sitemap`) and stamps Git trailers on every commit:
   ```text
   fix(auth): handle Safari SameSite cookie refresh

   Blackboard-Task: 0196f0a2-...
   Agent-Id: eng.fullstack_builder
   QA-Report-Artifact: 0196f0b9-...
   ```
3. Only after `eng.qa_tester` (`pass`) + `eng.security_reviewer` (`approve`) + Policy Gate (`Yellow` hotfix rule or `Red` Founder approval) can a `company/*` branch merge into `origin/main`.

### 6.4 Pillar 3: Morning Wake-Up Sync (Cloud $\rightarrow$ Local `CRBN` IDE)

When the Founder opens `80degrees` the next morning (or focuses a project tab), `crbn` runs `git fetch --prune` + queries `/company/overnight-activity?since=<last_synced_sha>` **before** allowing the next local coding turn, handling three exact states:

1. **State A — Cloud Created Unmerged `company/*` Branch(es) (`main` unchanged):**
   - `WorkspaceView` shows an **Overnight Company Updates** banner above the chat/preview: *"Overnight: Engineering prepared 2 verified branches (`fix-safari-auth`, `seo-sitemap`)."*
   - 1-click actions in `crbn`: **Preview Live** (checkout in background preview worktree), **Inspect Diff** (`CodeExplorerView`), **Merge into Local `main`**, or **Reject**.
2. **State B — Cloud Merged to `origin/main` AND Local Working Tree is Clean (`behind > 0, ahead == 0, dirty == 0`):**
   - `crbn` executes `git merge --ff-only`, imports each cloud commit into `.80degrees_checkpoints.json` with `author_type: "cloud_agent"` (badged `☁️ ENG` in the Checkpoint Timeline so the Founder can **1-click Rewind** any cloud change just like a local turn), reloads `PreviewPanel`, and posts a summary card in `ChatPanel`.
3. **State C — Cloud Updated `origin/main` AND Founder Has Unpushed Local Edits (`behind > 0` AND (`ahead > 0` OR `dirty > 0`):**
   - `crbn` **blocks silent overwrite** and presents a **Reconcile Card**:
     - **[Rebase My Local Edits Onto Cloud Updates]** (runs `git stash -> git rebase -> git stash pop`; if lines conflict, local `CRBN` opens an assisted merge preview).
     - **[Save My Local Edits as a Separate Branch]** (creates an entry in `.80degrees_branches.json` via `BranchSelector` so zero work is lost).
     - **[Keep Local & Revert Cloud Merge]**.

### 6.5 Pillar 4: Daytime Local Coding Sync (Local `CRBN` IDE $\rightarrow$ Cloud Agents)

When the Founder alters code locally in `80degrees` (via interactive `CRBN` turns or manual file edits):

1. **Active Presence Lease (`workspace.active_lease`):** While the Founder has the project open and active in `80degrees`, `SessionBridge` sends a 30-second lease heartbeat (`branch`, `head_sha`, `dirty_files[]`) to the cloud. While leased, cloud `lead.engineering` never auto-merges into `main`—all cloud work stays on `company/*` PR branches.
2. **Automatic Push & Vault Delta Sync on Checkpoint:** Every `CheckpointManager.createCheckpoint()`, `rewindToStep()`, or `switchBranch()`:
   - Pushes the commit to the Canonical Cloud Git Remote in the background.
   - Uploads SHA-256 delta files (`COMPANY.md`, `CODEBASE_MAP.md`, `GIT_HISTORY.md`, and changed source files) to `company-vault/`.
   - Emits `code.local_checkpoint_pushed` (`from_sha`, `to_sha`, `changed_files[]`, `prompt`) on `company_events`.
3. **Zero-Token Context Freshness + Coalesced Milestone Wake-Ups:**
   - All cloud agents (`cos`, `lead.product`, `cust.tier1_support`, `lead.growth`) immediately read the updated `company-vault/` and Git `HEAD` on their next run at **zero extra LLM cost**.
   - Downstream cloud checks (`eng.qa_tester`, `eng.security_reviewer`, `eng.docs_release`, `lead.growth`) use a **15-minute quiet-window / explicit "Ship" debounce** so rapid local vibe-coding turns (`Step 1..10`) are evaluated once as a single coalesced milestone rather than 10 noisy runs.

---

## 7. Agent Dependencies, Account Integrations & Automated Webhook Lifecycle

A 30-agent company fails UX immediately if clicking **Start Company** blocks on a 20-account setup wizard, or if unconnected agents wake on crons and error out. Dependencies are managed through a **Capability-Driven Readiness Engine**.

### 7.1 The 6 Dependency Classes

| Class | Examples | How It Is Provisioned |
|---|---|---|
| **1. Inference Credentials (`llm_provider`)** | Anthropic, OpenAI, Gemini, Hosted Gateway | Inherited automatically on Day 1 from the Founder's authenticated `80degrees` model config (`/api/llm-proxy/v1` or synced Agenta secret). |
| **2. Workspace-Shared Integrations (`gateway_connection`)** | GitHub, Gmail, Slack, Discord, HubSpot, Stripe, PostHog, Linear, X, LinkedIn | Connected **once per company project** (`gateway_connections`); shared across agents with **per-agent action allowlists** (least privilege). |
| **3. Inbound Webhooks (`webhook_trigger`)** | Stripe billing events, GitHub PR/push, Intercom/Discord messages, Sentry alerts | **Auto-registered via provider API** the instant the parent connection activates (`TriggersService`); signed inbound webhook URL fallback for custom sources. |
| **4. App SDKs & Domain Assets (`infra_asset`)** | PostHog snippet, Sentry SDK, Stripe Checkout, Email SPF/DKIM DNS records | Installed into the user's app repo via 1-click **`CRBN` SDK Wiring Tasks** (`eng.fullstack_builder` opens a verified branch); DNS guided via copyable record checks. |
| **5. Business Charter Inputs (`vault_config`)** | ICP, Pricing tiers, Refund ceiling, Daily spend cap | Auto-inferred on init from `package.json`, `index.html`, README, and routes; refined via 2–3 multiple-choice questions only when needed. |
| **6. Stage / Upstream Prerequisites (`capability_prereq`)** | Live production URL (needed before SEO/CRO/Uptime checks) | Automatically unlocked when `eng.devops_sre` records the first production `deploy_record`. |

### 7.2 Capability Slots & Built-In Fallbacks (Connect Any One, Not Every Tool)

Agents declare **abstract capability slots** (`any_of` provider options + optional internal fallback) rather than hardcoding a single SaaS vendor:

| Capability Slot | Consuming Agents | Accepted Providers (`any_of`) | Built-In Zero-Account Fallback |
|---|---|---|---|
| `code_hosting` | `eng.*` | `github`, `gitlab` | Managed `company-cloud` Git remote |
| `deploy_target` | `eng.devops_sre` | `vercel`, `railway`, `fly`, `custom_docker` | Preview build check only (`DRAFT_ONLY`) |
| `product_analytics` | `prod.analyst`, `growth.paid_cro` | `posthog`, `mixpanel`, `google_analytics` | App DB read-only signup/activity counts |
| `error_monitoring` | `eng.devops_sre`, `cust.bug_triage` | `sentry`, `datadog`, `highlight` | Platform container/runtime stderr logs |
| `support_channel` | `cust.*` | `intercom`, `zendesk`, `discord`, `slack`, `gmail` | Hosted company support form / FAQ draft mode |
| `crm` | `sales.*`, `cust.retention_csm` | `hubspot`, `attio`, `pipedrive` | Built-in `blackboard_leads` table |
| `email_delivery` | `growth.lifecycle_email`, `sales.outbound_sdr` | `resend`, `loops`, `sendgrid`, `gmail` | Draft sequences onto Blackboard (`DRAFT_ONLY`) |
| `social_publishing` | `growth.social_manager` | `twitter` (X), `linkedin`, `reddit` | Draft launch kits onto Blackboard (`DRAFT_ONLY`) |
| `billing_provider` | `ops.billing_revops`, `ops.bookkeeper` | `stripe`, `lemonsqueezy`, `paddle` | `DORMANT` until billing is connected |

### 7.3 The 3-State Agent Readiness Machine (`DORMANT` $\rightarrow$ `DRAFT_ONLY` $\rightarrow$ `READY`)

Every agent computes its live readiness state from the project's active `gateway_connections`, `triggers`, and `vault_config`:

1. **`DORMANT` (Zero Token Burn):**
   - Assigned to purely feed-driven agents whose required external source has no fallback (e.g., `ops.billing_revops` before Stripe is connected, `growth.paid_cro` before an ad account or live URL exists).
   - All cron schedules and event subscriptions for a `DORMANT` agent are **paused at the scheduler level**—zero wasted LLM calls and zero error logs.
2. **`DRAFT_ONLY` (Value Before Credentials):**
   - Assigned to creative/analytical agents whose external write channel is not connected yet (e.g., `growth.social_manager` without X/LinkedIn, `sales.outbound_sdr` without Gmail, `eng.docs_release` without public CMS).
   - The agent **runs normally** using `company-vault/`, codebase context, and web search, publishing finished drafts (`launch_kit`, `email_sequence`, `lead_batch`) to the Blackboard.
3. **`READY` (Full Closed-Loop Execution):**
   - All required capability slots and webhook subscriptions are active and healthy. The agent executes autonomously within its **Green / Yellow / Red** policy gates.

### 7.4 Three Progressive Connection Surfaces (Never an Upfront Wall)

1. **Action-Time Connect on Red-Gate Approval Cards:** When `growth.social_manager` (in `DRAFT_ONLY` mode) queues a launch thread on the Blackboard, the primary CTA reads **Connect X & Publish**. The Founder sees the exact value first, clicks once to OAuth, and the approved post publishes immediately.
2. **In-Chat Just-In-Time (JIT) Connect (`request_connection`):** When the Founder asks an agent in chat to perform a live external action (e.g., *"Send this follow-up via Gmail"*), the agent emits Agenta's `request_connection` client tool card inline, opens the OAuth popup, and resumes the parked turn upon completion.
3. **Company Integrations Matrix (Grouped by Capability):** A single project-level settings view showing each Capability Slot, its active connection health, auto-registered webhooks, and which `DORMANT` / `DRAFT_ONLY` agents unlock when connected.

### 7.5 Zero-Copy-Paste Webhook Auto-Provisioning & `CRBN` SDK Installer

1. **Automatic Webhook Registration (`connection.activated` Hook):**
   - As soon as an OAuth/API connection succeeds (e.g., `github`, `stripe`, `slack`, `hubspot`, `intercom`), the backend calls `TriggersService` / provider APIs to register the exact webhook events (`invoice.payment_failed`, `customer.subscription.deleted`, `pull_request`, `conversation.user.created`) pointing to `/api/triggers/...` with automatic HMAC secret verification.
   - Revoking or deleting a connection automatically unregisters its remote webhooks and transitions dependent agents back to `DRAFT_ONLY` or `DORMANT`.
   - For custom/generic webhook sources without registration APIs, the UI mints a one-click signed ingress URL (`/api/triggers/custom/<subscription_id>`) with a live **"Listen for Test Event"** verifier.
2. **Hosted OAuth Broker vs Self-Hosted BYO-OAuth:**
   - **Cloud SaaS:** Platform-owned, pre-verified OAuth apps (including X/Twitter, Google, LinkedIn, GitHub, Slack, HubSpot, Stripe Connect) provide 1-click OAuth for every user with zero developer-portal setup.
   - **Self-Hosted:** When `composio_managed_auth_schemes` is empty (e.g., `twitter` on a self-hosted key), `ConnectDrawer` renders an inline **Custom OAuth Credentials** step (`client_id`, `client_secret`, copyable Redirect URI) and persists/reuses the Composio `auth_config` automatically.
3. **`CRBN`-Assisted App SDK Wiring:**
   - If the Founder connects **PostHog**, **Sentry**, or **Stripe**, and `crbn` detects the SDK is not yet installed in the user's app repository (`package.json`), the Integrations Hub offers a 1-click **"Wire into My App"** button that dispatches `eng.fullstack_builder` to install the SDK, inject public env keys safely, verify telemetry in preview, and open a PR branch.

---

## 8. Mapping onto `80degrees` (`crbn`) + `Agenta`

| Layer | Existing Component in Repo | Required Upgrade for Full 30-Agent Hierarchy |
|---|---|---|
| **Agent Templates** | `backend/src/company/templates.ts` (7 flat templates) | Replace/expand with hierarchical registry (`tier`, `parentId`, `department`, `stageUnlock`, `capabilitySlots`, `gateRules`) for all 30 agents. |
| **Subagent Wiring** | `buildSubagentReferenceTools` in `agenta-provisioner.ts` (1-hop `ops`-only star) | Generalize to **N-tier tree wiring**: `cos` attaches `lead.*` variants; each `lead.*` attaches its own `3–5` specialist variants via `type: "reference", ref_by: "variant"`. |
| **Canonical Git & Sync** | Local-only `.git` + optional `GithubService` + `host.docker.internal` bridge | Auto-provision Managed Cloud Git Remote (or bind GitHub repo) on Company init; implement `workspace.active_lease`, background push on checkpoint, and Morning Wake-Up 3-state sync in `CheckpointManager` + `WorkspaceView`. |
| **Dependencies & Webhooks** | `gateway_connections` + `AgentSetupCard` + `request_connection` + `TriggersService` | Add `CapabilitySlot` resolver (`DORMANT / DRAFT_ONLY / READY` state machine), `connection.activated` auto-webhook installer, self-hosted BYO-OAuth form, and `CRBN` 1-click SDK wiring tasks. |
| **Codebase & Vault Sync** | `project-context.ts` (`COMPANY.md`, `CODEBASE_MAP.md`, `GIT_HISTORY.md`) | Add `company-vault/` canonical folders (`00-charter/` through `05-legal/`) + path-level write ACLs so only authorized Leads/Founder mutate canonical docs. |
| **Blackboard Domain** | `agenta/api/oss/src/core/blackboard/` (`tasks`, `artifacts`, `approvals`) | Add `parent_task_id`, `department`, `reviewer_agent_id`, `acceptance_criteria`, `budget_limit_usd`, `spent_usd`, `blackboard_leads` fallback CRM, artifact JSON-schema validation, and `company_events` bus. |
| **Governance & Spend** | Advisory `.tools/bin/blackboard approval-request` CLI | Enforce Yellow/Red gates inside Agenta's `/api/tools/call` + `/api/gateways/mcps` execution path + add `spend_ledger` middleware on runner/LLM calls. |
| **Founder UI** | `WorkspaceView.jsx` + `AgentaEmbeddedView.jsx` + `BlackboardPanel.jsx` | Add **Overnight Updates Banner**, `☁️` Cloud Steps in Checkpoint Timeline, **Org Tree with Readiness Badges**, **Action-Time Connect & Approve Cards**, and **Spend Bar**. |

---

## 9. Phased Engineering Build Plan (Work Packages)

### WP1 — Multi-Tier Tree Provisioning & Stage Activation
- **Scope:** Refactor `backend/src/company/templates.ts` and `agenta-provisioner.ts` to support `parentId` tree edges, `stage` (`1 | 2 | 3`) progressive provisioning, automatic `80degrees` LLM credential inheritance, and generalized `buildSubagentReferenceTools(agentId, roster)`.
- **Verification:** Unit + integration test proving Stage 1 (7 agents), Stage 2 (16 agents), and Stage 3 (30 agents) provision cleanly with $\le 6$ tools per node and zero required third-party accounts at boot.

### WP2 — Blackboard v2: Hierarchical DAG, Typed Artifacts, Fallback CRM & Event Bus
- **Scope:** Add Alembic migration in `agenta/api` for `blackboard_tasks` (`parent_task_id`, `department`, `reviewer_agent_id`, `acceptance_criteria`, `budget_limit_usd`, `spent_usd`), `blackboard_leads` fallback CRM table, JSON-schema validator for the 21 `ArtifactType`s, and `company_events` pub/sub router with `hop_count <= 4` loop protection.
- **Verification:** End-to-end test of `spec.approved` $\rightarrow$ `lead.engineering` wake $\rightarrow$ `release.shipped` fan-out $\rightarrow$ loop-breaker halt at `hop_count = 5`.

### WP3 — Runtime Policy Interceptor & Spend Circuit Breakers
- **Scope:** Implement `PolicyEngine` in Agenta API (`Green | Yellow | Red` classification per `(agent_id, integration, action)` + `00-charter/POLICIES.md` thresholds) and `spend_ledger` accounting per agent turn. Bind Red-Gate tool calls so they atomically create an `ActionApproval` row and park the run until approved.
- **Verification:** Attempt an unapproved `twitter` post or `$500` Stripe refund from a specialist prompt; verify the API blocks execution, creates a `pending` `ActionApproval`, and executes only after `POST /approvals/{id}/resolve` (`approved`).

### WP4 — Canonical Cloud Git Sync, Overnight Reconciliation & `company-vault/`
- **Scope:** Auto-bind GitHub or provision a Managed Cloud Git Remote on **Start Company**; scaffold `company-vault/` (`00-charter/`..`05-legal/`) with write-ACLs; add `workspace.active_lease` heartbeats, background `CheckpointManager` cloud push + coalesced `code.local_checkpoint_pushed` events, and the 3-state **Morning Wake-Up Sync** (`company/*` branch preview, clean fast-forward into `.80degrees_checkpoints.json`, and dirty-tree Reconcile Card).
- **Verification:** Simulate an overnight cloud `eng.fullstack_builder` commit while local `crbn` is stopped; reopen local `crbn` under all 3 states (PR branch, clean `main`, dirty `main`) and verify zero lost local edits, `☁️` checkpoint rewind, and reverse local-to-cloud vault sync.

### WP5 — Capability Readiness Engine, Auto-Webhooks & `CRBN` SDK Installer
- **Scope:** Implement `CapabilitySlot` evaluation (`DORMANT | DRAFT_ONLY | READY`) that auto-pauses crons for `DORMANT` agents; wire `connection.activated` / `connection.revoked` hooks to auto-register/unregister remote webhooks via `TriggersService`; add self-hosted BYO-OAuth credential UI in `ConnectDrawer`; add 1-click `CRBN` SDK wiring task templates for PostHog, Sentry, and Stripe.
- **Verification:** Verify a keyless company runs `DRAFT_ONLY` agents with zero failed cron runs; connect Stripe/GitHub and verify webhooks auto-register, agent flips `DORMANT -> READY`, and **Connect & Publish** on an approval card completes OAuth and executes the action in one flow.

### WP6 — Department Playbooks & Prompt/Schema Suite (All 30 Agents)
- **Scope:** Author production `AGENTS.md` playbooks, input/output schemas, least-privilege Composio action allowlists, and default cron/webhook subscriptions for all 6 Departments.
- **Verification:** Replay synthetic webhook fixtures (Sentry error, Intercom bug report, Stripe failed payment, PQL analytics event) and verify each loop reaches its expected terminal artifact/approval state.

### WP7 — Founder Command Center & Hybrid Studio UI
- **Scope:** Upgrade `WorkspaceView.jsx`, `AgentaEmbeddedView.jsx`, and `BlackboardPanel.jsx` with:
  1. **Overnight Company Updates Banner & Diff/Merge Drawer** inside `WorkspaceView` + `☁️` Cloud Step badges in the Checkpoint Timeline.
  2. Interactive **Company Org Tree** showing live running status, readiness state (`READY / DRAFT / DORMANT`), and **Capability Integrations Hub**.
  3. **Executive Briefing & Spend Meter** and rich **Action-Time Connect + Red-Gate Approval Cards**.
- **Verification:** Visual and E2E browser walkthrough covering zero-account company start $\rightarrow$ `DRAFT_ONLY` launch kit $\rightarrow$ 1-click Connect & Approve $\rightarrow$ overnight cloud branch $\rightarrow$ morning reconciliation.
