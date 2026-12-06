# Autonomous Company Architecture & Complete Engineering Blueprint

This document is the self-contained engineering specification for the autonomous company system inside **80degrees (`crbn`) + Agenta**. It records every architectural decision, current codebase file responsibility, JSON schema, CLI contract, media/ad pipeline, local-to-cloud synchronization rule, and ordered implementation work package so any engineer or AI session can resume work with zero lost context.

---

## 1. Core Architectural Decisions & Invariants

### 1.1 The 8 System Invariants

1. **Lean 11-Agent Topology (`1` Local IDE Builder + `10` Agenta Workflows)**
   - Every icon in `DepartmentDock.jsx` (`hq`, `engineering`, `product`, `growth`, `sales`, `support`, `finance`) maps 1-to-1 to a **working Department Lead** that produces real deliverables directly—never a pass-through "middle manager" wrapper that wastes LLM hops.
   - Separate Execution Specialists exist **only** when the toolchain, binary runtime, or trigger cadence is genuinely distinct (`qa`, `changelog`, `copywriter`, `creative`).
   - Users can still add custom specialist workflows on demand via `POST /api/projects/:name/company/agents`.
2. **Bounded Subagent Fan-Out ($\le 6$ Subagents per Node)**
   - `ops` (Chief of Staff) attaches at most `6` Agenta workflow tools (`product`, `growth`, `sales`, `support`, `finance`, `qa`) plus the `.tools/bin/crbn-engineering` bridge to local `pi-harness`.
   - `growth` (Growth Lead) attaches `3` specialist workflow tools (`copywriter`, `creative`, `changelog`).
3. **Governed Hierarchy + Blackboard (Not an Unstructured Peer-to-Peer Swarm)**
   - Specialists never invoke specialists in other departments directly. Cross-department coordination runs strictly through typed **Blackboard Tasks**, **Artifacts**, and **Domain Events**.
4. **No Vector DB — Exact Files + `PRODUCT_TRUTH.json` + Live Screenshots in S3 Mounts**
   - Agenta runs **zero** Vector DBs (`pgvector`, Qdrant, Pinecone, Chroma, or Milvus are not used). Instead, Agenta mounts a durable S3 prefix (`SeaweedFS` locally, S3/R2 in cloud) via `geesefs` at `agent-files/` inside every `pi_core` sandbox (`services/runner/src/engines/inprocess/conversation-workspace.ts`), automatically refreshing the mount view at the start of every turn (`line 16`) and exposing built-in `read`, `grep`, `find`, `ls`, `bash`, and multimodal image `read` tools.
   - Do **not** introduce RAG/vector chunking for app codebases: chunking strips imports, routes, and UI copy and causes hallucinated marketing/spec slop. Typical `80degrees` apps have 15–200 source files that fit cleanly in `agent-files/project/` alongside a deterministic `PRODUCT_TRUTH.json` manifest and live UI screenshots.
5. **Composition Over Diffusion & Zero-Slop Rule (For All Copy, Images, Videos & Ads)**
   - **Never** ask a diffusion image/video model (`gpt-image-1`, Imagen, Flux, Sora, Veo) to draw product UI screens or typography—that produces misspelled, irrelevant fake UI.
   - **100% of product UI, fonts, brand colors, pricing cards, carousels, and product demo videos** are composed from **real `PreviewPanel` captures (seeded with realistic domain data)** wrapped in deterministic HTML/CSS/SVG/FFmpeg templates inheriting the app's exact CSS tokens. Diffusion models are restricted strictly to optional text-free background photography/B-roll.
   - **No Synthetic Avatar UGC:** Fake AI talking-head avatars are banned. Video output uses real recorded product walkthroughs, kinetic typography, burned captions, and crisp TTS voiceover (plus optional human creator seeding briefs via `copywriter` once a product has traction).
6. **Outbound-Only Local $\leftrightarrow$ Cloud Bridge (NAT-Safe)**
   - Cloud Agenta servers can never dial into a user's laptop behind NAT (`127.0.0.1` / `host.docker.internal` only work in single-machine Docker).
   - Every connection originates **outbound from local `crbn` to Agenta** over HTTPS and SSE: `crbn` uploads `PRODUCT_TRUTH.json`, SHA-256 delta source files, and live `PreviewPanel` screenshots to `PUT /api/mounts/:id/files`, and subscribes outbound to `GET /api/blackboard/watch` SSE to pick up local coding or preview-capture jobs.
7. **Code-Enforced Governance, Pre-Ad Landing Verification & Spend Circuit Breakers**
   - Permission tiers (**Green / Yellow / Red**), pre-launch landing-page + conversion-pixel checks, hard daily USD caps (`spend_ledger`), and paid-ad CTR/CPA auto-pause rules are enforced in `crbn`'s backend proxies—never trusted to prompt instructions alone.
8. **Zero-Conflict Upstream Agenta Boundary**
   - `agenta` is treated as an unmodified upstream runtime engine (`workflows`, `sessions`, `mounts`, `triggers`, `tools/connections`, `gateways/mcps`, `tracing`, `blackboard`) so future `git pull` updates from upstream Agenta never cause merge conflicts.
   - Note verified container binaries already pre-installed in `agenta-runner`: `/usr/local/bin/playwright`, `/usr/local/bin/chromium`, `/usr/bin/ffmpeg`, `/usr/local/bin/node`, `/usr/bin/python3`, `/usr/bin/curl`.

---

## 2. Complete 11-Agent Topology & Consolidation Record

### 2.1 Visual Hierarchy & Delegation Tree

```text
TIER 0: FOUNDER (Human Governance — Strategy, Daily Spend Caps, 1-Click Red-Gate Sign-Off)
├── LOCAL IDE CO-BUILDER: Engineering Agent [engineering] (pi-harness, Live PreviewPanel, HMR, Git)
│   ├── Git Checkpoint Trigger ──> QA, E2E & Security Reviewer [qa]
│   └── Git Checkpoint Trigger ──> Docs & Release Manager      [changelog]
│
└── TIER 1: Chief of Staff [ops] (@HQ, OKRs, Cross-Department DAG, Executive Briefing)
    │   (Two-Way Bridge: Blackboard / dispatchTaskToEngineering <--> notify_chief_of_staff)
    │
    ├── 1. Product Lead   [product] ────── Metric: Activation, PRD Quality & Feature Adoption
    ├── 2. Growth Lead    [growth] ─────── Metric: Qualified Traffic, Ad ROAS & Signups
    │   ├── Multi-Platform Social & Email Copywriter [copywriter]
    │   ├── Demo Video, Motion & Visual Producer     [creative]
    │   └── Docs & Release Manager                   [changelog]
    ├── 3. Sales Lead     [sales] ──────── Metric: Qualified Pipeline, Reply Rate & New ARR
    ├── 4. Customer Lead  [support] ────── Metric: First-Response Time, CSAT & Bug Triage
    ├── 5. Finance Lead   [finance] ────── Metric: Net Burn, Unit Margin & Legal Compliance
    └── 6. QA & Security  [qa] ─────────── Metric: Escaped Defect Rate & Security Posture
```

### 2.2 Master 11-Agent Registry

| # | Agent ID | Display Name | Dock ID | Agenta Template / Runtime | Parent | Repo Status |
|---|---|---|---|---|---|---|
| 1 | `ops` | Chief of Staff | `hq` | `weekly-report` (Agenta) | `founder` | **Live** (`templates.ts`) |
| 2 | `engineering` | Engineering Agent | `engineering` | Local `pi-harness` (`LOCAL_ENGINEERING_UUID`) | `founder` / `ops` | **Live** (`SessionBridge`) |
| 3 | `qa` | QA, E2E & Security Reviewer | `engineering` | `pr-reviewer` (Agenta) | `ops` + Git Hook | **Live** (expand security + preview check) |
| 4 | `changelog` | Docs & Release Manager | `engineering` | `changelog-writer` (Agenta) | `growth` + Git Hook | **Live** (`templates.ts`) |
| 5 | `product` | Product, Research & PRD Lead | `product` | Agenta Workflow (`pi_core`) | `ops` | **Add in `WP1`** |
| 6 | `growth` | Growth, SEO, Social Intel & Ads Lead | `growth` | `seo-content-agent` (Agenta) | `ops` | **Live** (upgrade intel, `llms.txt`, ad launch) |
| 7 | `copywriter` | Social & Lifecycle Copywriter | `growth` | `content-repurposer` (Agenta) | `growth` | **Live** (expand to 8 channels + email + media) |
| 8 | `creative` | Demo Video, Motion & Ad Creative Producer | `growth` | Agenta Workflow (`pi_core`) | `growth` | **Add in `WP1` + `WP3`** |
| 9 | `sales` | Sales, Prospecting & Proposals Lead | `sales` | `outbound-prospecting` (Agenta) | `ops` | **Live** (add `.tools/bin/crbn-leads`) |
| 10 | `support` | Support & Bug Triage Lead | `support` | `support-reply-drafter` (Agenta) | `ops` | **Live** (`templates.ts`) |
| 11 | `finance` | Finance, Billing & Legal Ops Lead | `finance` | Agenta Workflow (`pi_core`) | `ops` | **Add in `WP1`** |

### 2.3 Why Earlier 30-Agent Roles Were Consolidated (Anti-Regression Note)

Do **not** re-split these merged or cut roles in future revisions:
- **Cut pure middleman Leads (`lead.engineering`, pass-through `lead.*`):** Every Department Lead (`product`, `growth`, `sales`, `support`, `finance`) executes domain work directly in 1 turn instead of bouncing prompts across 3 management layers.
- **Cut `prod.ui_ux_designer` & `prod.analyst`:** Local `engineering` (`pi-harness`) edits real CSS/JSX against `PreviewPanel`; PostHog MCP attaches directly to `product` when needed.
- **Merged `eng.security_reviewer` into `qa`; cut `eng.devops_sre`:** Checking correctness and OWASP/secrets/RBAC in one diff pass halves checkpoint token burn; deployments use Vercel/Railway/GitHub integrations.
- **Merged `seo_strategist` + `social_intel` + `paid_cro` strategy into `growth`; merged `lifecycle_email` into `copywriter`:** Keyword research, `llms.txt`, community intent mining, competitor ad teardowns, and campaign/ROAS orchestration share one research toolchain (`growth`), while social posts and launch/onboarding emails share one brand voice (`copywriter`).
- **Merged `lead_prospector` + `outbound_sdr` + `deal_proposal` into `sales`:** All share CRM + email + calendar context.
- **Merged `tier1_support` + `bug_triage` into `support`; cut `cust.retention_csm`:** `support` diagnoses code and files `bug_reproduction` artifacts in one turn.
- **Merged `billing_revops` + `bookkeeper` + `legal_privacy` into `finance`; cut `ops.people_vendors`:** One quantitative/compliance agent handles Stripe MRR, `spend_ledger` unit economics, and `package.json`-grounded ToS/Privacy checks; HR applicant screening is irrelevant to `80degrees`.

---

## 3. Local $\leftrightarrow$ Cloud Grounding & Anti-Slop Architecture

### 3.1 Solving Current Codebase Gaps in `project-context.ts`

Currently, `backend/src/company/project-context.ts` has three limitations that must be fixed in `WP2`:
1. **Minute-0 First-Prompt Race (`line 777`):** `buildProjectContextBundle` reads prompts only from `.80degrees_checkpoints.json`. When a user submits Prompt #1 on `WelcomeView.jsx`, `PreviewPanel.jsx` calls `POST /api/projects/:name/company` *before* Turn 1 finishes its first checkpoint—causing agents to see a blank Vite template instead of the user's idea.
2. **18-File Upload Cap (`line 850`):** Only 18 files ($\le 36\text{ KB}$) upload to `agent-files/project/`. Any other file falls back to `.tools/bin/crbn-project` dialing `host.docker.internal`, which fails when Agenta is hosted in the cloud.
3. **Blindness to Visual UI (`company-service.ts:4070` & `DepartmentDashboardView.jsx:651`):** Agents receive no live UI screenshots of `PreviewPanel`, and the dashboard artifact reader decodes UTF-8 text only (unable to stream `.mp4`, `.png`, `.webp`, or `.pdf` deliverables).

### 3.2 Canonical `agent-files/PRODUCT_TRUTH.json` Schema

On initial prompt submission and after every checkpoint/file edit, `crbn` deterministically extracts (from `.80degrees_meta.json`, `.80degrees_chat.json`, `.80degrees_checkpoints.json`, Git commit history, `package.json`, `index.html`, CSS/Tailwind theme files, and router/API source files) and uploads `agent-files/PRODUCT_TRUTH.json`:

```json
{
  "schema_version": 1,
  "updated_at": "2026-11-23T12:00:00.000Z",
  "stage": "idea_only | building | live",
  "product_name": "ChairPulse",
  "tagline": "Automated SMS no-show recovery for independent dental clinics",
  "founder_initial_prompt": "Build a dental clinic no-show SMS reminder tool...",
  "target_buyer": "Independent dental clinic owners and front-desk managers",
  "core_pain": "Last-minute patient no-shows leaving $1,000+/week in empty chair time",
  "brand_tokens": {
    "primary_color": "#0F766E",
    "background_color": "#0B1120",
    "accent_color": "#14B8A6",
    "font_sans": "Plus Jakarta Sans",
    "font_mono": "JetBrains Mono",
    "logo_mount_path": "agent-files/project/public/logo.svg"
  },
  "verified_routes": [
    { "path": "/", "kind": "landing", "headline": "Fill Empty Dental Chairs Automatically" },
    { "path": "/appointments", "kind": "app", "headline": "Chair Schedule & Waitlist" },
    { "path": "/campaigns/sms", "kind": "app", "headline": "2-Tap Confirmation Reminders" }
  ],
  "verified_features": [
    "2-way SMS appointment confirmation & cancellation backfill",
    "Waitlist auto-fill blast when a slot opens",
    "Per-chair recovered revenue tracker"
  ],
  "pricing_tiers": [
    { "name": "Clinic Starter", "price": "$49/chair/mo", "source_file": "src/components/Pricing.tsx" }
  ],
  "installed_sdks": {
    "analytics": null,
    "payments": "stripe",
    "error_monitoring": null,
    "has_og_tags": false,
    "has_sitemap": false,
    "has_llms_txt": false,
    "ad_pixels": []
  },
  "live_url": "https://chairpulse.vercel.app",
  "deployment": {
    "url": "https://chairpulse.vercel.app",
    "source": "manual | blackboard | github | repo_config | none",
    "status": "live | auth_protected | unreachable | none",
    "http_status": 200,
    "checked_at": "2026-11-23T12:00:00.000Z"
  },
  "recent_commits": [
    { "hash": "a1b2c3d", "date": "2026-11-23", "message": "feat: add 2-way SMS appointment confirmation" }
  ],
  "screenshots": [
    "agent-files/project/screenshots/desktop-home.png",
    "agent-files/project/screenshots/mobile-home.png",
    "agent-files/project/screenshots/feature-appointments.png"
  ]
}
```

**Stage Rules Enforced from `PRODUCT_TRUTH.json`:**
- When `stage === "idea_only"` (Prompt #1 submitted, no user checkpoints or user Git commits yet): Agents are **forbidden** from claiming shipped features or staging launch ads. They immediately execute buyer-pain research (`growth`), ICP discovery (`sales`), and PRD drafting (`product`) for `founder_initial_prompt`.
- When `stage === "building" | "live"` (real user checkpoints, non-scaffold Git commits, or `live_url` present): Agents may **only** claim features, routes, and prices present in `verified_features`, `verified_routes`, `pricing_tiers`, `recent_commits`, or actual files in `agent-files/project/`.

### 3.3 Outbound S3 Sync: Full Codebase + Seeded Live Screenshots

1. **Full Non-Ignored Source Sync (`agent-files/project/`):**
   - Walk **all** non-ignored code and config files with **no file-count cap** (respecting `.gitignore` via `git ls-files --cached --others --exclude-standard` with filesystem fallback; skipping dependency/build directories like `node_modules`, `vendor`, `.venv`, `dist`, `build`, `.next`, lockfiles, `.env*` secrets, and binary blobs—while keeping `.svg` logos and dependency manifests like `package.json` so agents can install packages inside their sandbox if needed, with only a per-file size guard of `1 MB`).
   - Upload **only changed SHA-256 hashes** in bounded parallel batches (`PUT /api/mounts/:id/files`) and delete removed paths (`DELETE /api/mounts/:id/files`) so Agenta's `read` and `grep` tools see 100% of the real codebase in both local Docker and remote Cloud.
2. **Automatic Live Screenshot Sync (`agent-files/project/screenshots/*.png`):**
   - Captures `2x` desktop (`1440x900`) and mobile (`390x844`) PNG screenshots of the primary routes and uploads changed PNGs to `agent-files/project/screenshots/`.
   - **Target Selection:** Uses the local `PreviewPanel` dev server when running with uncommitted/local edits; uses `deployment.url` directly when `deployment.status === "live"` and the local tree is clean or dev server is stopped. Cloud agents can also inspect `deployment.url` directly 24/7 when `deployment.status === "live"`.
   - Multimodal agents (`product`, `growth`, `creative`, `copywriter`, `qa`) inspect these exact PNGs via `read()` vision.
3. **Outbound SSE Job Listener (`GET /api/blackboard/watch`):**
   - Local `crbn` subscribes outbound to Agenta's Blackboard SSE stream.
   - When a cloud agent assigns a task to `LOCAL_ENGINEERING_UUID` or requests an interactive `capture_preview` video recording from the user's open `PreviewPanel`, `crbn` executes it locally and uploads the resulting code diff or `.mp4`/`.png` back to Agenta's S3 mount.

### 3.4 Three-Gate Anti-Slop Enforcement

Every external-facing output (`launch_kit`, `ad_campaign`, `seo_article`, `email_sequence`, `send_campaign`) is checked against three gates:
1. **Verified Feature Gate:** Rejects claims of features, integrations, or pricing tiers absent from `PRODUCT_TRUTH.json`.
2. **Research Citation Gate:** Requires hooks, competitor comparisons, and community replies to reference real URLs/threads returned by `.tools/bin/crbn-research`—zero fabricated customer quotes or invented statistics.
3. **Banned Slop Lexicon:** Strips/flags generic AI filler (`"unlock"`, `"seamless"`, `"revolutionary"`, `"game-changing"`, `"elevate"`, `"supercharge"`, `"in today's fast-paced world"`).

---

## 4. Detailed Specifications for All 11 Agents

### 4.1 `ops` — Chief of Staff (`hq`)
- **Mission:** Own company OKRs, `agent-files/dashboards/hq.json`, cross-department sequencing, budget allocation, and Founder briefings.
- **Attached Subagents (6):** `product`, `growth`, `sales`, `support`, `finance`, `qa` (+ `.tools/bin/crbn-engineering` / Blackboard `LOCAL_ENGINEERING_UUID` for `engineering`).
- **Gates:** **Green** for planning, delegation, and briefings; **Yellow** for $\le 15\%$ daily budget reallocation; **Red** for mutating `00-charter/VISION.md` or `01-product/PRICING.md`.

### 4.2 `product` — Product, Market Research & PRD Lead (`product`)
- **Mission:** Synthesize competitor/community feature gaps, maintain `01-product/ICP.md` and `01-product/BRAND.md`, analyze product funnel metrics, and write implementation-ready PRDs for `engineering`.
- **Dashboard:** `agent-files/dashboards/product.json`.
- **Tools:** `read`/`grep` on `agent-files/`, `.tools/bin/crbn-research`, PostHog/analytics MCP (optional), `.tools/bin/blackboard`.
- **Outputs:** `research` (`competitor_matrix`, `voice_of_customer`) and `prd` (problem, non-goals, schema/API delta, empty/loading/error UI states, telemetry events, acceptance criteria).
- **Gates:** **Green** to research and draft PRDs; **Yellow** to commit signed-off PRDs to `02-specs/`; **Red** if altering pricing or auth/security posture.

### 4.3 `engineering` — Local Full-Stack Builder (`engineering`)
- **Mission:** Build and iterate on application code, UI/UX, backend routes, DB schemas, tests, ad landing pages (`/lp/*`), conversion pixels, and SDK integrations (`PostHog`, `Sentry`, `Stripe`, SEO/OG tags) in `pi-harness`.
- **Two-Way Bridge:** Receives tasks from `ops` / `growth` / `support` via `dispatchTaskToEngineering` (and outbound Blackboard SSE watch); notifies `ops` on feature/task completion via `notify_chief_of_staff` (`backend/src/company/company-extension.ts`).

### 4.4 `qa` — QA, E2E & Security Reviewer (`engineering` specialist)
- **Mission:** Audit milestone diffs, `PRODUCT_TRUTH.json`, and live preview screenshots/DOM in one combined pass for regressions, console/network errors, broken access control, hardcoded secrets, SQLi/XSS/SSRF, and missing tests.
- **Outputs:** `qa_security_report` (`pass | block`, `file:line` findings, screenshots) and `bug_reproduction` artifacts.

### 4.5 `changelog` — Docs & Release Manager (`engineering` / `growth` specialist)
- **Mission:** Convert shipped commits since `release_state.last_released_commit` into customer-facing release notes (`Features`, `Improvements`, `Fixes`) and keep `README.md`, API docs, and help guides aligned with shipped code.
- **Tools:** Native read-only `git` (`log`, `show`, `diff`, `tag -l`), `.tools/bin/crbn-release context` (watermark + GitHub releases & merged PRs), `read`/`write` (`company/CHANGELOG.md`), and `.tools/bin/blackboard`.
- **Outputs & Gates:** `company/CHANGELOG.md`, `release_notes` Blackboard artifact (advances `release_state` watermark, updates `@HQ`/`@Growth` dashboards, and emits `release_notes.published` to `copywriter`), `engineering` doc-sync tasks, and **Red** (`publish_release`) for creating GitHub Releases.
### 4.6 `growth` — Growth, SEO, Social Intel & Paid Ads Lead (`growth`)
- **Mission:** Own full-funnel acquisition across **community buyer-intent research**, **competitor organic/paid ad teardowns**, **technical + AI-search SEO (`llms.txt`)**, **organic launch campaigns**, and **paid ad campaign staging, launch, and ROAS kill-switches**.
- **Dashboard:** `agent-files/dashboards/growth.json`.
- **Attached Subagents (3):** `copywriter`, `creative`, `changelog`.
- **Tools:** `.tools/bin/crbn-research`, `read`/`grep` on `agent-files/`, `.tools/bin/blackboard`, Google Search Console, and Ad Platform connectors (**Meta Ads**, **Google Ads**, **TikTok Ads**, **LinkedIn Ads**, **X Ads**).
- **Outputs:** `social_intel_report`, `campaign_plan`, `seo_article` (including `llms.txt`, `schema.org`, `vs Competitor` pages), and `ad_campaign` (creative matrix + targeting + spend cap + kill-switch rules).
- **Gates:** **Green** for research, SEO audits, and campaign staging; **Yellow** to auto-pause underperforming ad variants breaching CPA/CTR thresholds; **Red** (`publish_content` / `launch_ad_campaign` / `ad_spend_change`) before publishing public CMS pages, launching any paid ad campaign, or increasing spend caps.

### 4.7 `copywriter` — Multi-Platform Social & Lifecycle Copywriter (`growth` specialist)
- **Mission:** Write product-specific, zero-slop copy across **X, LinkedIn, Reddit, Product Hunt, YouTube, Instagram, TikTok, Discord**, onboarding/launch **email sequences** (`Resend`, `Loops`, `Gmail`), paid **ad primary text/headlines**, and Stage-3 **human creator seeding briefs**.
- **Outputs:** `launch_kit` (paired with `.mp4`/`.png`/`.pdf` assets from `creative`), `email_sequence`, and `creator_brief`.
- **Gates:** **Green** for drafts; **Yellow** for pre-approved onboarding templates; **Red** (`publish_post` / `send_campaign`) for all public posts, replies, and broadcasts.

### 4.8 `creative` — Demo Video, Motion & Visual Asset Producer (`growth` specialist)
- **Mission:** Produce real-UI `.mp4` demo walkthroughs, kinetic launch/ad videos, multi-slide social carousels, thumbnails, `og:image` cards, and static ad creatives in `company/artifacts/growth/`.
- **Tools:** `.tools/bin/crbn-demo` (`inspect`, `screenshot`, `record`, `check-preview`), `.tools/bin/crbn-media` (`card`, `carousel`, `tts`, `bg-image`), `/api/media-proxy`, `read` (multimodal vision), and `.tools/bin/blackboard`.
- **Outputs & Gates:** `demo_video` (`16:9` & `9:16` `.mp4` + 3 self-check keyframes), `carousel_deck` (`4:5` PNGs + LinkedIn `.pdf`), and `social_graphic` / `ad_creative` (`1:1`, `4:5`, `9:16`, `16:9`, `1.91:1` PNGs) registered via Blackboard (auto-updates `company/dashboards/growth.json` and emits `campaign.assets_ready` to `copywriter` & `growth`). **Green** for Playwright/FFmpeg capture and HTML/CSS rendering; **Yellow** (bounded by `spend_ledger` `daily_media_cap_usd`) for optional TTS / text-free background API calls.
### 4.9 `sales` — Sales, Prospecting, Outreach & Proposals Lead (`sales`)
- **Mission:** Discover ICP accounts and buying signals, enrich contacts, draft 1:1 product-grounded outreach, prepare pre-call Founder briefs, and draft quotes/proposals.
- **Dashboard:** `agent-files/dashboards/sales.json`.
- **Tools:** `.tools/bin/crbn-leads` (built-in prospect discovery + project leads store), Composio `gmail`, `googlecalendar`, `hubspot` / `attio`, `stripe` (draft quotes).
- **Outputs:** `lead_batch`, `call_brief`, `proposal`, and queued `send_campaign` / `send_proposal` approvals.
- **Gates:** **Green** for research and call briefs; **Yellow** for warm inbound calendar links; **Red** (`send_campaign` / `send_proposal`) for cold outbound emails and custom quotes/discounts.

### 4.10 `support` — Customer Support & Technical Bug Triage Lead (`support`)
- **Mission:** Answer user tickets grounded strictly in `PRODUCT_TRUTH.json` and `agent-files/project/` source code, flag doc gaps for `changelog`, and escalate verified code defects as `bug_reproduction` tasks to `engineering`.
- **Dashboard:** `agent-files/dashboards/support.json`.
- **Gates:** **Green** for drafts and bug tasks; **Yellow** for high-confidence doc-backed how-to replies; **Red** for refunds, credits, or SLA/security commitments.

### 4.11 `finance` — Finance, Billing, Unit Economics & Legal Ops Lead (`finance`)
- **Mission:** Track Stripe MRR/ARR/dunning, compute LLM + media + cloud unit economics from `spend_ledger`, and audit `Terms of Service`, `Privacy Policy`, and subprocessor disclosures against `package.json` dependencies.
- **Dashboard:** `agent-files/dashboards/finance.json`.
- **Outputs:** `mrr_snapshot`, `pnl_margin_report`, and `legal_review`.
- **Gates:** **Green** for reporting and legal redlines; **Yellow** for standard failed-payment dunning; **Red** (`refund` / `billing_mutation` / `legal_commitment`) for refunds, pricing changes, or publishing legal terms.

---

## 5. Product-Specific Media, Demo Video & Paid Ad Launch Pipeline

```text
PRODUCT_TRUTH.json + App CSS Tokens + Competitor Ad Library (>30d Winners)
   │
   ▼
[Gate 1: Realistic Domain Seed] ──> Populate PreviewPanel with niche data (never empty states / "foo")
   │
   ▼
[Gate 2: Real Capture & Composition]
   ├── Images/Carousels: 2x UI Screenshot + App Font/Colors in HTML/CSS Ad Layout ──> PNG / PDF
   └── Video Ads (16:9 & 9:16): 0-3s Researched Pain Hook + 60fps App Action Zoom + TTS + Burned Captions ──> MP4
   │
   ▼
[Gate 3: Landing Page & Pixel Check] ──> Verify feature exists + /lp/<slug> HTTP 200 + Pixel/UTM wired
   │                                     (If missing: dispatch 1-click wiring task to local `engineering`)
   ▼
[Gate 4: Red-Gate Founder Approval] ──> Preview inline <video>/slides + Audience + Hard Daily Spend Cap ($/day)
   │
   ▼
[Gate 5: Ad API Push & Kill-Switch] ──> Push to Meta / Google / TikTok / LinkedIn Ads + Auto-Pause on CPA/CTR breach
```

### 5.1 Image & Carousel Creative Rules (`creative`)
1. Read `brand_tokens` (`primary_color`, `background_color`, `font_sans`, `logo_mount_path`) from `PRODUCT_TRUTH.json`.
2. Capture the target feature screen or component from `PreviewPanel` at `deviceScaleFactor: 2` with seeded domain fixtures.
3. Compose inside tested HTML/CSS templates (`Pain Headline + UI Zoom Callout`, `Before vs After Split`, `5-Slide 1080x1350 Carousel`, `1200x630 OG Card`, `1280x720 Thumbnail`) and render via Playwright to `.png` and multi-page `.pdf` (for LinkedIn document carousels).
4. Optional AI image generation (`/api/media-proxy` $\rightarrow$ `gpt-image-1` / Gemini Imagen / Flux) is permitted **only** for text-free background scenes behind real UI cards.

### 5.2 Demo & Video Ad Rules (`creative`)
1. **0–3s Hook:** Kinetic headline using a verbatim buyer pain or proven competitor ad angle from `social_intel_report`.
2. **3–20s Live Product Proof:** `60fps` Playwright video capture of the real app completing the core workflow (`1920x1080` for X/LinkedIn/YouTube/PH; `1080x1920` responsive mobile viewport for Reels/TikTok/Shorts) with smooth cursor highlight/zoom.
3. **Narration, Captions & End Card:** Optional TTS voiceover (`OpenAI TTS` / `ElevenLabs` via `/api/media-proxy`), `ffmpeg` word-synced burned captions, and a 2-second branded CTA end card.

### 5.3 Pre-Launch Landing Page & Pixel Verification (`growth` $\leftrightarrow$ `engineering`)
Before `growth` stages any `launch_ad_campaign` Red-Gate approval:
1. Confirm every promised capability in ad copy/video exists in `PRODUCT_TRUTH.json`.
2. Confirm the destination landing route exists, renders mobile-cleanly, captures `utm_source` / `utm_campaign` / `utm_content`, and fires the target conversion event (`Meta Pixel`, `Google Tag`, `TikTok Pixel`, or `PostHog`).
3. If the landing route or pixel is missing in `installed_sdks`, `growth` creates an Engineering task (`LOCAL_ENGINEERING_UUID`) to wire it before unlocking ad launch.

### 5.4 Paid Ad Staging, Red-Gate Approval & Auto-Pause Kill-Switch (`growth`)
- **Creative Matrix:** Default campaign pack stages `3` hook variants $\times$ `2` formats (`9:16` `.mp4` video + `4:5` `.png` UI callout).
- **Red-Gate Payload (`launch_ad_campaign`):** Must specify `platform` (`meta_ads | google_ads | tiktok_ads | linkedin_ads | x_ads`), `media_paths[]`, `headlines[]`, `primary_texts[]`, `destination_url`, `targeting_summary`, `daily_budget_usd` (hard-capped against `00-charter/POLICIES.md`), and `kill_switch` (`max_cpa_usd`, `min_ctr_pct_after_1000_impressions`).
- **Execution:** Created in `PAUSED` state via provider API/MCP and flipped to `ACTIVE` **only** when the Founder resolves the approval as `approved`. Scheduled `growth` check auto-pauses any ad variant breaching `kill_switch` thresholds (Yellow-Gate protective action).

---

## 6. Shared Stores & `.tools/bin/*` CLI Contracts

### 6.1 Mount Directory Layout (`agent-files/`)

```text
agent-files/
├── PRODUCT_TRUTH.json             # Deterministic app/brand/route/feature/SDK ground truth
├── COMPANY.md                     # Human-readable executive overview + 11-agent roster
├── dashboards/                    # hq.json, product.json, growth.json, sales.json, support.json, finance.json
├── artifacts/<dept>/              # Markdown, HTML, PNG, WebP, PDF carousels, MP4 demo/ad videos
├── project/
│   ├── CODEBASE_MAP.md            # Complete file tree + entrypoint previews
│   ├── GIT_HISTORY.md             # Checkpoints + recent commits + latest diff
│   ├── screenshots/               # Auto-synced 2x desktop & mobile PreviewPanel PNGs
│   └── <full-source-tree>         # SHA-256 delta-synced non-ignored project files
├── .tools/bin/                    # Executable CLI bridges (copied to <cwd>/.tools/bin/ by Agenta runner)
├── 00-charter/                    # VISION.md (Founder/Red-Gate), POLICIES.md (Founder write-only)
├── 01-product/                    # ICP.md, BRAND.md (product write), PRICING.md (Founder write-only)
├── 02-specs/                      # Approved PRDs (product write)
├── 03-architecture/               # System & security invariants (qa / engineering write)
├── 04-playbooks/                  # Department SOPs (outreach, ad kill-switches, support macros)
└── 05-legal/                      # ToS, Privacy Policy, DPA templates, subprocessor list (finance write)
```

### 6.2 Executable `.tools/bin/*` CLI Bridges

1. **`.tools/bin/blackboard`**: Tasks (`tasks`, `task-create`, `task-update`), typed artifacts (`artifacts`, `artifact-create`), Founder approvals (`approval-request`), events (`event-emit`), and situational `briefing`.
2. **`.tools/bin/crbn-project <truth|summary|tree|log|diff|read> [path]`**: Reads directly from synced `agent-files/PRODUCT_TRUTH.json` and `agent-files/project/*` (works 100% offline/cloud without `host.docker.internal`), with live host read when local.
3. **`.tools/bin/crbn-engineering "<coding task>" [task_uuid]`**: Creates/dispatches a task to `LOCAL_ENGINEERING_UUID` (delivered locally via HTTP in single-machine mode and via outbound `/api/blackboard/watch` SSE in cloud mode).
4. **`.tools/bin/crbn-demo <inspect|screenshot|record|check-preview> --route <path> --aspect <16:9|9:16> [--hook "<text>"] [--cta "<text>"] [--steps '<json>'] [--captions '<json>'] [--voiceover <mp3>] --out <company/artifacts/growth/...>`**: Inspects live interactive DOM, captures `2x` route screenshots, or records `16:9`/`9:16` Playwright/CDP walkthrough `.mp4`s with burned captions and 3 self-check keyframes into `company/artifacts/growth/`.
5. **`.tools/bin/crbn-media <card|carousel|tts|bg-image> --spec '<json>' --out <company/artifacts/growth/...>`**: Renders branded HTML/CSS/SVG cards and `4:5` PNG/PDF carousels using `company/PRODUCT_TRUTH.json` `brand_tokens` + real UI screenshots; routes optional TTS (`OpenAI`/`ElevenLabs`) and strictly text-free background generation through `crbn`'s Yellow-Gate `/api/media-proxy` (`spend_ledger`).
6. **`.tools/bin/crbn-research <reddit|hn|youtube|producthunt|ad-library|serp> "<query>" [--limit N]`**: Queries Reddit JSON (threads + comments), HN Algolia, YouTube search/transcripts, Product Hunt, and Playwright-extracted Meta Ad Library / TikTok Creative Center listings (upgrading automatically to Bright Data / Apify MCP when connected).
7. **`.tools/bin/crbn-leads <discover|enrich|list|upsert> ...`**: Discovers ICP domains/contacts, deduplicates against `.80degrees_company_state.json` `leads[]`, and syncs two-way with HubSpot/Attio when connected.


### 6.3 Store 2: Live Department Dashboards (`agent-files/dashboards/<dept>.json`)

Implemented in `backend/src/company/dashboard-schema.ts` and rendered by `DepartmentDashboardView.jsx`:
- **Departments:** `hq`, `product`, `growth`, `sales`, `support`, `finance` (`engineering` uses the live HMR `PreviewPanel` + `CodeExplorerView`).
- **Provisioning Invariant:** Seeded once via `seedDepartmentDashboardsInMounts` using `If-None-Match: *` so re-provisioning never overwrites live agent updates.
- **Schema:** `department`, `title`, `subtitle`, `updatedAt`, `summary`, `kpis[]` (`on_track | warning | at_risk | neutral`), and `sections[]` (`checklist`, `table`, `artifact_list` supporting `.md`, `.html`, `.mp4`, `.webm`, `.png`, `.webp`, and `.pdf` paths under `agent-files/artifacts/<dept>/`).
- **Live Broadcast:** Whenever an Agenta turn completes (`agenta-company-routes.ts`) or a checklist toggles, `companyService.refreshAndBroadcastDashboard` emits `company_dashboard_updated` over WebSocket.

### 6.4 Store 3: Hierarchical Task DAG & Project Leads Store (`.80degrees_company_state.json` + `blackboard_tasks`)

Uses Agenta's existing `blackboard_tasks` table (`id`, `project_id`, `title`, `description`, `status`, `priority`, `dependencies`, `assignee_agent_id`, `step_id`, `commit_hash`) unchanged, while `crbn` merges extended fields from `.80degrees_company_state.json` inside `companyService.proxyBlackboardRequest`:

| Field / Collection | Storage | Purpose |
|---|---|---|
| `id`, `title`, `description`, `status`, `priority`, `dependencies[]` | Agenta `blackboard_tasks` | Core Kanban state; `dispatchNewlyUnblockedTasks` auto-wakes assignees when dependencies hit `done` |
| `assignee_agent_id`, `step_id`, `commit_hash` | Agenta `blackboard_tasks` | Assigned Agenta workflow UUID (or `LOCAL_ENGINEERING_UUID`) and Git commit link |
| `tasksMeta[taskId].parent_task_id` | `crbn` State Sidecar | Links specialist subtasks to a parent `ops` or `growth` campaign epic |
| `tasksMeta[taskId].department` | `crbn` State Sidecar | `hq \| product \| engineering \| growth \| sales \| support \| finance` |
| `tasksMeta[taskId].acceptance_criteria` | `crbn` State Sidecar | Structured checklist verified before closing (`review -> done`) |
| `tasksMeta[taskId].media_paths[]` | `crbn` State Sidecar | Attached `.mp4`, `.png`, or `.pdf` deliverables for inline preview |
| `tasksMeta[taskId].budget_limit_usd`, `spent_usd` | `crbn` State Sidecar | Per-task LLM + media spend ceiling (default `$2.00`) |
| `leads[]` | `crbn` State Sidecar | Deduplicated ICP company/contact records managed by `.tools/bin/crbn-leads` |

### 6.5 Store 4: Typed Artifact & Media Registry (`blackboard_artifacts`)

Validated by JSON Schema in `crbn`'s `proxyBlackboardRequest`. Native Agenta `ArtifactType` enum values (`bug_reproduction`, `launch_kit`, `research`, `git_milestone`, `live_url`, `generic`) persist directly; extended types persist as `type: "generic"` in Agenta with `data.artifact_kind` and optional `data.media_files[]` (requiring zero Agenta DB migrations):

| Department | `artifact_kind` Values |
|---|---|
| **Product (`product`)** | `research`, `prd` |
| **Engineering (`engineering`, `qa`, `changelog`)** | `git_milestone`, `qa_security_report`, `release_notes` |
| **Growth & Creative (`growth`, `copywriter`, `creative`)** | `social_intel_report`, `campaign_plan`, `seo_article`, `launch_kit`, `email_sequence`, `demo_video`, `carousel_deck`, `social_graphic`, `ad_creative`, `ad_campaign`, `creator_brief` |
| **Sales (`sales`)** | `lead_batch`, `call_brief`, `proposal` |
| **Support (`support`)** | `bug_reproduction` |
| **Finance & Ops (`finance`)** | `mrr_snapshot`, `pnl_margin_report`, `legal_review` |

### 6.6 Store 5: Company Event Bus (`company_events` in `crbn`)

Append-only per-project event router in `crbn/backend/src/company/` that decouples departments without polling. **Loop-Breaker Invariant:** Any event with `hop_count > 4` is dead-lettered and alerts `ops` so two agents can never enter an infinite ping-pong loop.

| Topic | Producer | Subscribed Agent(s) |
|---|---|---|
| `spec.approved` | `product` | `ops` / `engineering` (creates Kanban build task) |
| `bug.confirmed` | `support` / `qa` | `engineering` (1-click or auto-dispatched fix task) |
| `release.shipped` | `engineering` checkpoint (15m coalesced or explicit) | `qa`, `changelog`, `growth` (`creative` + `copywriter`) |
| `campaign.assets_ready` | `creative` | `copywriter` / `growth` |
| `warm_threads.detected` | `growth` | `copywriter` (community replies), `sales` (outbound) |
| `ad.kill_switch_triggered` | `growth` monitor | `ops`, `finance` |
| `margin.alert` / `budget.threshold_80` | `finance` / `spend_ledger` | `ops`, `finance` |

### 6.7 Store 6: Policy Engine, Approvals & Spend Circuit Breaker (`action_approvals` + `spend_ledger`)

Enforced inside `crbn`'s `/company/invoke`, `/company/tools`, `/company/mcp`, `/company/blackboard`, `/api/llm-proxy/v1`, and `/api/media-proxy`:
1. **Green:** Read-only research, codebase reads, and local Playwright/FFmpeg capture execute immediately.
2. **Yellow:** Pre-approved onboarding/dunning templates, bounded `/api/media-proxy` calls, and protective ad auto-pause (`kill_switch`) execute and log while within daily caps; otherwise upgrade to **Red**.
3. **Red:** Public posts (`publish_post`), outbound email (`send_campaign`), custom quotes (`send_proposal`), paid ad launches (`launch_ad_campaign`), budget increases (`ad_spend_change`), production deploys (`deploy_prod`), refunds (`refund`), and legal publications (`legal_commitment`) create a `pending` row in Agenta's `blackboard_approvals` with inline media/copy preview. Resolving via `POST /company/blackboard/approvals/:id/resolve` resumes the agent (`buildApprovalContinuationPrompt` + `dispatchAgentTurn`).
4. **Spend Circuit Breaker (`spend_ledger`):** Meters LLM tokens, `/api/media-proxy` calls, and active ad budgets per `(project, agent, day)`. Breaching `daily_cap_usd` (default `$20/day` in `00-charter/POLICIES.md`) pauses non-critical Agenta cron schedules via `/api/triggers/schedules` and wakes `ops`.

---

## 7. Company Lifecycle, Readiness Machine & Hybrid Git Sync

### 7.1 Complete Provisioning, Runtime & Zero-Orphan Deletion Lifecycle (Live Today)

1. **When the Company Is Created (`PreviewPanel.jsx:107-163`):**
   - `ProjectManager.createProject` scaffolds only the app code. On first workspace open, `PreviewPanel.jsx` calls `GET /api/projects/:name/company`; when `{ exists: false }`, it immediately posts `POST /api/projects/:name/company` (`companyService.initializeCompany`).
   - If Agenta is offline or unauthenticated, local files (`company/COMPANY.md`, `company/agents/*`, `.80degrees_company.json` with `status: "provisioning"`) still write immediately, and `ensureCompanyProvisioned` completes Agenta setup automatically on the next authenticated request.
   - Once `seeded: true` is written, user-deleted workflows are respected and never recreated unless 0 workflows remain.
2. **Day-to-Day Operational Loops:**
   - **Minute 0 (Idea Stage):** Prompt #1 writes `PRODUCT_TRUTH.json` (`stage: "idea_only"`), letting `@Product` write the PRD and `@Growth` / `@Sales` run live niche research while `engineering` generates Turn 1.
   - **Feature Ship $\rightarrow$ Launch:** `engineering` checkpoint updates `PRODUCT_TRUTH.json` + screenshots $\rightarrow$ `qa` & `changelog` run $\rightarrow$ `growth` orchestrates `creative` (`16:9` & `9:16` demo `.mp4` + carousels) + `copywriter` (8-channel posts + email + ad copy) $\rightarrow$ Founder reviews inline media on `BlackboardPanel` and clicks **Approve** / **Connect & Launch**.
3. **Zero-Orphan App & Company Deletion (`ProjectManager.deleteProject` $\rightarrow$ `companyService.deleteCompany`):**
   - Reference-counted `prepareProjectForDeletion` cancels `syncTimers` and `milestoneTriggerTimers`, awaits any `inFlightProvisioning`, and blocks concurrent re-initialization.
   - Imported symlink projects (`isImportedSymlink`) unlink the `~/.80degrees/projects/<name>` symlink and remove `.80degrees_company.json` (plus untracked generated `company/` files), while preserving all user source files and any Git-tracked files inside `company/`.
   - Agenta data is purged via unmodified Agenta REST endpoints in strict **child-first order** before dropping the project row: (1) `POST /api/sessions/query` + `SELECT DISTINCT session_id FROM mounts` $\rightarrow$ `DELETE /api/sessions/?session_id=...` (wiping session `cwd`, transcript, and `session_attachment_originals` S3 prefixes), (2) `POST /api/mounts/query` $\rightarrow$ `DELETE /api/mounts/:id/files` (wiping `agent-files/` S3 objects), (3) `POST /api/tracing/spans/query` $\rightarrow$ `DELETE /api/traces/:id` (+ local `agenta_oss_tracing` SQL cleanup), and (4) `DELETE /api/projects/:id` (fallback: `/api/admin/simple/accounts/projects/:id` with `DEFAULT_AGENTA_AUTH_KEY`), cascading workflows, Blackboard tables, mounts rows, and API keys.
   - If Agenta is unreachable (`5xx` / timeout), `agentaProjectId` queues in `~/.80degrees/pending_company_deletes.json` and flushes automatically when `isAgentaAvailable()` succeeds or on backend startup.

### 7.2 Capability Readiness Machine (`DORMANT` $\rightarrow$ `DRAFT_ONLY` $\rightarrow$ `READY`)

Agents never block on an upfront OAuth wall. Readiness is computed per agent from `/company/tools/connections/query` and `PRODUCT_TRUTH.json`:

| Capability Slot | Consuming Agent(s) | External Providers (`any_of`) | Day-1 Zero-Account Mode (`DRAFT_ONLY` / Local) |
|---|---|---|---|
| `llm_inference` | All 10 Agenta agents | Synced from `crbn` `ModelsService` | `/api/llm-proxy/v1` + `CRBN Model Gateway` (**Live**) |
| `demo_and_graphics` | `creative`, `qa` | Optional `OpenAI` / `Gemini` / `Fal` / `ElevenLabs` | Local Playwright + Chromium + FFmpeg `.mp4` & PNG/PDF carousels |
| `social_research` | `growth`, `product` | `brightdata`, `apify`, `composio_search` | `.tools/bin/crbn-research` (Reddit JSON, HN Algolia, YouTube, Playwright) |
| `lead_prospecting` | `sales` | `hubspot`, `attio`, `apollo` | `.tools/bin/crbn-leads` + `.80degrees_company_state.json` `leads[]` |
| `social_publishing` | `copywriter` | `twitter`, `linkedin`, `reddit`, `youtube`, `instagram`, `tiktok`, `discord` | Stage text + `.mp4`/`.png` `launch_kit` on Blackboard + **Connect & Publish** |
| `paid_ads` | `growth` | `meta_ads`, `google_ads`, `tiktok_ads`, `linkedin_ads`, `x_ads` | Stage creative matrix + targeting on Blackboard + **Connect & Launch** |
| `email_outreach` | `copywriter`, `sales` | `gmail`, `resend`, `loops` | Stage sequences on Blackboard + **Connect & Send** |
| `support_inbox` | `support` | `discord`, `slack`, `zendesk`, `intercom`, `gmail` | Chat/manual triage + FAQ & `bug_reproduction` packs |
| `billing_metrics` | `finance` | `stripe` | Local `spend_ledger` + `package.json` legal/subprocessor audit |

- **`DORMANT`:** Pauses scheduled crons via `/api/triggers/schedules` when a purely feed-driven trigger has no connected source (zero wasted tokens).
- **`DRAFT_ONLY`:** Produces full research, `.mp4` demos, carousels, and copy drafts into Blackboard approvals with 1-click **Connect & Publish / Send / Launch** buttons.
- **`READY`:** Active OAuth connection + auto-registered inbound webhooks (`TriggersService`) operating inside `Green / Yellow / Red` gates.
- **1-Click App SDK Wiring:** When `PRODUCT_TRUTH.json` `installed_sdks` shows missing `PostHog`, `Sentry`, `Stripe`, `og:image`, `llms.txt`, or ad pixels, the UI and `growth`/`finance` agents offer a 1-click task to wire them via local `engineering`.

### 7.3 Hybrid Local `CRBN` & Cloud Git Sync Protocol (`WP7`)

1. **Canonical Git Remote:** Uses connected `GithubService` (`backend/src/github-service.ts`) or a private managed remote so cloud sandboxes clone without laptop dependency.
2. **Active Presence Lease (`workspace.active_lease`):** While the project tab is active in `WorkspaceView.jsx`, `crbn` maintains a 30s lease; autonomous cloud coding runs stay strictly on `company/<dept>/<task-slug>` branches with Git trailers (`Blackboard-Task`, `Agent-Id`).
3. **3-State Morning Wake-Up Sync:**
   - **State A (Unmerged `company/*` branches, `main` unchanged):** Shows an **Overnight Updates** banner with 1-click **Preview**, **Diff**, **Merge**, or **Reject**.
   - **State B (`origin/main` ahead, local tree clean):** Runs `git merge --ff-only` and imports cloud commits into `.80degrees_checkpoints.json` badged `[Cloud ENG]` for 1-click rewind.
   - **State C (`origin/main` ahead, local tree dirty/ahead):** Blocks overwrite and shows a **Reconcile Card** (**Rebase Local onto Cloud**, **Save Local as Branch**, or **Keep Local**).
---

## 8. Current Codebase File Map & What Is Already Live

Use this map when navigating the repo in a fresh session:

### 8.1 `crbn` Backend (`backend/src/`)
- `backend/src/index.ts`:
  - `/api/companies`, `/api/projects/:name/company` (`GET`, `POST`, `DELETE`)
  - `/api/projects/:name/company/dashboards[/:dept]` & `/dashboard-artifact` (UTF-8 text + binary MIME + HTTP `206` byte-range streaming)
  - `/api/projects/:name/company/{dispatch-engineering,live-context,live-url,readiness}`
  - `/api/projects/:name/company/media/{demo,render}` & `/api/media-proxy` (TTS & text-free background proxy with Zero-Slop guard)
  - `/api/projects/:name/company/{research,leads}` & `/api/projects/:name/company/ads/{preflight,campaigns,kill-switch}`
  - `/api/projects/:name/company/{tools,mcp,skills,triggers,mounts,blackboard}/*` proxies
  - `/api/llm-proxy/v1/*` OAuth-to-Agenta LLM gateway router (`AuthGatewayRouter`)
  - `DELETE /api/projects/:name` wired with `prepareProjectForDeletion` $\rightarrow$ `deleteProject` $\rightarrow$ `finishProjectDeletion` + startup `flushPendingCompanyDeletes()`.
- `backend/src/project-manager.ts`:
  - `isImportedSymlink(name)`, `recordInitialPrompt`, `setLiveUrl`, `deleteProject(name)` (calls `companyService.deleteCompany` before removing files; preserves user source code and Git-tracked `company/` files on symlinks), `importLocalProject` (adds `.80degrees_company.json` and `.80degrees_company_state.json` to `.git/info/exclude`).
- `backend/src/prompts/loader.ts` & `backend/prompts/{agents,engineering,runtime,seeds,cli-docs}/*`:
  - Disk-backed Markdown prompt, setup guide, seed (`product-marketing.md`, `brand.md`, `.80degrees/vault/*`), and CLI manual store (`54` `.md` files) with dev/test/packaged-Electron `extraResources` path resolution.
- `backend/src/company/templates.ts`, `company-skills.ts`, `skills-catalog/loader.ts` & `backend/skills/{first-party,overlays,vendor/marketingskills}/*`:
  - Defines all 10 Agenta baseline workflows (`ops`, `product`, `changelog`, `qa`, `growth`, `copywriter`, `creative`, `sales`, `support`, `finance`) + `ENGINEERING_AGENT_META` (`LOCAL_ENGINEERING_UUID`), 2-tier subagent hierarchy (`ops` $\rightarrow$ 6 leads, `growth` $\rightarrow$ 3 specialists), and unified disk-backed multi-file `WireSkill` packages (`10` first-party skills + `53` vendored `marketingskills` packages + `MIT` attributions in `backend/skills/LICENSE.md`).
- `backend/src/company/agenta-provisioner.ts`:
  - Provisions Agenta project, API keys (`extractAdminMintedApiKey`), clean `agenta:builtin:agent:v0` workflows (zero stock template skill/file pollution, preserving legacy `template_origin` slug matching), multi-file `WireSkill` seeding (`cloneInlineAgentSkills` + `stripConflictingStockTemplateSkills`), seeded dashboards (`If-None-Match: *`), and generalized multi-tier subagent `type: "reference"` tools (`buildSubagentReferenceTools`).
- `backend/src/company/company-service.ts`, `company-blackboard-{enrichment,proxy,watch}.ts`, `company-runtime-config.ts`, `company-state-db.ts`, `company-{mounts-service,deletion-service,media-ops,artifact-publishers}.ts` & `artifact-validator.ts`:
  - Lifecycle (`initializeCompany`, `ensureCompanyProvisioned`), transactional `bun:sqlite` WAL company store (`.80degrees/company.sqlite`), Blackboard proxy/enrichment/SSE watch (`company-blackboard-{enrichment,proxy,watch}.ts`), zero-orphan child-first `deleteCompany` (`company-deletion-service.ts`), live workspace Drive/Mounts explorer (`company-mounts-service.ts`), media asset ops (`company-media-ops.ts`), release & creative dashboard publishers (`company-artifact-publishers.ts`), atomic `409 Conflict` task execution checkout locks, in-turn `ArtifactOutputValidator`, all 9 `CompanyEventTopic` producers, and pre-ad preflight gates.
- `backend/src/company/product-truth.ts` & `preview-capture.ts`:
  - Deterministic `PRODUCT_TRUTH.json` extractor (stage, live deployment HTTP reachability/auth-wall probe, `brand_tokens`, routes, features, pricing, SDKs/pixels, `recent_commits`, screenshots), anti-slop validator (`validateAgainstProductTruth`), and `2x` live/local screenshot capture.
- `backend/src/company/media-engine.ts`, `media-cards-renderer.ts` & `media-story-studio.ts`:
  - 3-phase Video & Creative Director engine: Phase 1 live DOM/screenshot inspector (`inspectLiveAppRoute`), Phase 2 branded HTML/CSS/SVG cards (`media-cards-renderer.ts`, with bundled local Geist `.woff2` fallback & `document.fonts.ready` wait), `4:5` PNG/PDF carousels, hybrid multi-scene AI/walkthrough story video studio (`media-story-studio.ts`), and `16:9` / `9:16` Hook $\rightarrow$ Playwright interactive walkthrough $\rightarrow$ CTA stitched FFmpeg `.mp4` recorder with `-14 LUFS` EBU `loudnorm` audio normalization, Phase 3 `inspectRenderedVideoQuality` (`blackdetect` empty/black-frame QC gate) + 3-keyframe visual self-check PNGs.
- `backend/src/company/research-service.ts`, `rem/*` & `leads-service.ts`:
  - Embedded `REM` competitor teardown & 21-channel marketing scorecard engine (`rem/{types,http,tracking,html,collectors-free,scrapecreators,collectors-paid,scorecard,diff,index}.ts` with DNS-pinned SSRF protection, 66-signature GTM/ABM pixel detector, keyless free collectors + hybrid `ScrapeCreators` 24h cache & spend-ledger metering, multi-run diffs, and `[E#]` evidence bundles) wired across async `crbn_research` (`<= 10m` polling bridge) and `leads-service.ts` (`enrichLead` GTM + JSON-LD founder extraction).
- `backend/src/company/readiness-service.ts` & `ads-guard.ts`:
  - 9-slot `DORMANT / DRAFT_ONLY / READY` capability readiness machine + 1-click missing SDK wiring tasks, Pre-Ad landing/pixel/cap preflight engine, staged `PAUSED`/`ACTIVE` ad campaigns, and CTR/CPA auto-pause kill-switch.
- `backend/src/company/company-vault.ts`, `company-events.ts` & `governance-service.ts`:
  - Canonical `00-charter/`..`05-legal/` vault seeders (`If-None-Match: *`) + path write-ACLs (`403` on agent edits to `POLICIES.md`/`PRICING.md`), append-only `company_events` bus (`hop_count <= 4` loop breaker + 15m checkpoint debounce), `POLICIES.md` Green/Yellow/Red evaluator, and `spend_ledger` circuit breaker auto-pausing Agenta trigger schedules via `/api/triggers/schedules/:id/stop`.
- `backend/src/company/git-sync-service.ts` & `backend/src/checkpoint-manager.ts`:
  - Background checkpoint push to connected `origin`, 30s `workspace.active_lease` heartbeat, `company/<dept>/<task-slug>` branch & trailer helpers, 3-state Morning Wake-Up Sync (`state_a_company_branches`, `state_b_fast_forward`, `state_c_reconcile`), and `[Cloud ENG]` checkpoint import for 1-click rewind.
- `backend/src/company/dashboard-schema.ts`:
  - Schema, normalization, seed builders, and 1-to-1 `resolveDepartmentOwnerAgent` for `hq`, `product`, `growth`, `sales`, `support`, `finance`.
- `backend/src/company/project-context.ts` & `backend/src/company/cli-bin/*.mjs`:
  - Uncapped `.gitignore`-aware source + `.svg` + screenshot context bundle, `PRODUCT_TRUTH.json`, `COMPANY.md`, and 7 standalone syntax-checked ESM CLI scripts (`cli-bin/{blackboard,crbn-release,crbn-engineering,crbn-demo,crbn-media,crbn-research,crbn-leads}.mjs`) wrapped into `.tools/bin/*`.
- `backend/src/company/crbn-gateway-sync.ts` & `agenta-company-routes.ts`:
  - Automatic `CRBN Model Gateway` secret sync, SSE `/company/invoke` proxy (broadcasts `company_dashboard_updated` on turn completion), custom agent CRUD, and `/company/sessions/*` proxy.
- `backend/src/company/company-extension.ts`:
  - Registers `notify_chief_of_staff` tool inside `pi-harness`.

### 8.2 `crbn` Frontend (`frontend/src/`)
- `frontend/src/components/WorkspaceView.jsx` & `PreviewPanel.jsx`:
  - Auto-initializes company on workspace mount (`PreviewPanel.jsx:107-163`), renders vertical `DepartmentDock.jsx`, and swaps `ChatPanel.jsx` / live preview (`engineering`) with `CompanyChatPanel.jsx` / `DepartmentDashboardView.jsx` (`hq`, `product`, `growth`, `sales`, `support`, `finance`).
- `frontend/src/components/company/WakeupSyncBanner.jsx` (mounted in `WorkspaceView.jsx`):
  - Maintains the 30s `workspace.active_lease` heartbeat and renders the 3-state Morning Wake-Up Sync UI (**Overnight Updates** Diff/Merge/Reject, clean **Fast-Forward & Import `[Cloud ENG]`**, and dirty-tree **Reconcile Card**).
- `frontend/src/components/company/CompanyChatPanel.jsx` & `lib/company-mention-router.js`:
  - Executive `@HQ` stream + `@Engineering`, `@Product`, `@Growth`, `@Sales`, `@Support`, `@Finance` channel/parallel router.
- `frontend/src/components/company/DepartmentDashboardView.jsx`, `MediaArtifactPreview.jsx` & `DepartmentOpsPanels.jsx`:
  - Renders KPIs, checklists, tables, deliverable reader drawer (text + inline `<video>`, `<img>`/carousel, `<iframe` PDF, `<audio>`), Founder live-URL control, Governance & Daily Spend meter, Sales Leads table, Growth Ad Campaigns/Kill-Switch view, embedded `BlackboardPanel.jsx` (with `DORMANT / DRAFT_ONLY / READY` readiness bar, 1-click SDK wiring, and **Connect & Publish / Send / Launch** Action-Time Connect), and slide-over `AgentSpecPanel.jsx`.
---

## 9. Ordered Implementation Work Packages (100% Inside `crbn`)

Execute and verify these work packages one by one. Every package keeps `agenta` untouched.

### WP1 — Complete 11-Agent Roster, 2-Tier Subagent Wiring & Dead-UI Cleanup
- **Files:** `backend/src/company/templates.ts`, `agenta-provisioner.ts`, `dashboard-schema.ts`, `project-context.ts`, `frontend/src/components/company/DepartmentDock.jsx`, `frontend/src/components/AgentaEmbeddedView.jsx`.
- **Deliverables:**
  1. Add `product`, `finance`, and `creative` baseline templates to `BASELINE_COMPANY_AGENTS` (bringing Agenta workflows from 7 $\rightarrow$ 10 + local `engineering` = 11 total), and upgrade `qa`, `growth`, and `copywriter` prompts/metadata to match Section 4.
  2. Update `resolveDepartmentOwnerAgent` and `DepartmentDock.jsx` so all 6 non-engineering departments (`hq` $\rightarrow$ `ops`, `product` $\rightarrow$ `product`, `growth` $\rightarrow$ `growth`, `sales` $\rightarrow$ `sales`, `support` $\rightarrow$ `support`, `finance` $\rightarrow$ `finance`) own dedicated workflows from Day 1.
  3. Generalize `buildSubagentReferenceTools` so `ops` attaches (`product`, `growth`, `sales`, `support`, `finance`, `qa`) and `growth` attaches (`copywriter`, `creative`, `changelog`).
  4. Delete dead `AgentaEmbeddedView.jsx` and `AgentaEmbeddedView.css`, keeping shared styles in `BlackboardPanel.css`.
- **Verification:** Unit + live `agenta-oss-gh` provisioning & deletion test verifying all 10 workflows, exact subagent reference tools on `ops` (6) and `growth` (3), and dedicated mount dashboards across all 6 departments.

### WP2 — `PRODUCT_TRUTH.json`, Minute-0 Prompt Capture, Full Uncapped S3 Source Sync & Outbound SSE Bridge
- **Files:** `backend/src/project-manager.ts`, `backend/src/index.ts`, `backend/src/company/product-truth.ts` (new), `backend/src/company/preview-capture.ts` (new), `backend/src/company/project-context.ts`, `backend/src/company/company-service.ts`, `backend/src/company/agenta-provisioner.ts`.
- **Deliverables:**
  1. Persist `initial_prompt` and `live_url` in `.80degrees_meta.json` (`PATCH /api/projects/:name/company/live-url`) and fall back to `.80degrees_chat.json` → `.80degrees_checkpoints.json` in `buildProjectContextBundle` so Minute-0 (`stage: "idea_only"`) companies know the user's exact idea before Turn 1 finishes.
  2. Build the deterministic `PRODUCT_TRUTH.json` extractor (`product-truth.ts`: stage from checkpoints + Git commits + live deployment probe, `deployment` reachability/auth-wall check across manual/Blackboard/GitHub/repo-config sources, routes, features, pricing, CSS/SVG `brand_tokens`, installed SDKs/pixels, `recent_commits`, screenshots) + anti-slop lexicon validator (`validateAgainstProductTruth`), include commit bodies in `GIT_HISTORY.md`, and make `.tools/bin/crbn-project` read from `agent-files/` first (adding `crbn-project truth`).
  3. Replace the 18-file and 250-file walker caps with uncapped `.gitignore`-aware SHA-256 delta sync of all code/config/SVG files (skipping dependencies, builds, lockfiles, `.env*`, and binaries; pruning deleted files via `DELETE /api/mounts/:id/files`) + automatic `2x` desktop/mobile PNG screenshot sync (`preview-capture.ts` targeting local preview or `live_url` → `agent-files/project/screenshots/`).
  4. Add the outbound `GET /api/blackboard/watch` SSE listener in `CompanyService` (and Blackboard fallback in `.tools/bin/crbn-engineering`) so cloud assignments to `LOCAL_ENGINEERING_UUID` and `capture_preview` jobs work behind NAT without `host.docker.internal`.
- **Verification:** Test Minute-0 `idea_only` extraction, post-checkpoint & Git-commit `PRODUCT_TRUTH.json` route/token/commit + live deployment probe (`live`/`auth_protected`/`unreachable`), anti-slop validation, uncapped ($>60$-file) `.gitignore`-aware SHA-256 delta upload/delete, live screenshot upload, and SSE-driven local task pickup.

### WP3 — Binary Media Streaming, Live-App Demo Video Recorder & Branded Creative Engine (`creative`)
- **Files:** `backend/src/company/company-service.ts`, `backend/src/company/media-engine.ts` (new), `backend/src/index.ts`, `frontend/src/components/company/DepartmentDashboardView.jsx`, `frontend/src/components/BlackboardPanel.jsx`.
- **Deliverables:**
  1. Add binary mount upload/download streaming (`.mp4`, `.webm`, `.png`, `.webp`, `.pdf` with HTTP byte-range support for `<video>`) in `company-service.ts` and `/company/dashboard-artifact`, and render inline video players, image galleries, and carousel viewers in `DepartmentDashboardView.jsx` and `BlackboardPanel.jsx`.
  2. Implement host Playwright + `ffmpeg` capture + `.tools/bin/crbn-demo` (realistic domain fixture seeding, `60fps` `16:9` & `9:16` app walkthrough `.mp4` recording, cursor zoom, burned captions).
  3. Implement `.tools/bin/crbn-media` (HTML/CSS/SVG branded ad cards, `4:5` carousels, LinkedIn PDF decks, thumbnails, `og:image`, motion launch clips) + `/api/media-proxy` (`OpenAI TTS` / `ElevenLabs` voiceover and optional text-free background generation).
- **Verification:** Run `creative` against a live preview app; verify real `16:9` `.mp4`, `9:16` `.mp4`, and multi-slide carousel `.png`/`.pdf` files are generated using the app's exact colors/fonts, uploaded to `agent-files/artifacts/growth/`, and played inline in the UI.

### WP4 — Social, Competitor Ad Library & Prospecting Intelligence CLIs (`growth` & `sales`)
- **Files:** `backend/src/company/research-service.ts` (new), `backend/src/company/leads-service.ts` (new), `backend/src/company/project-context.ts`, `backend/src/index.ts`.
- **Deliverables:**
  1. Build `.tools/bin/crbn-research` + backend proxy querying Reddit JSON (threads & pain comments), HN Algolia, YouTube search/transcripts, Product Hunt, and Playwright-extracted **Meta Ad Library** / **TikTok Creative Center** competitor ads ($>30$-day active filter), plus codebase `llms.txt` / `schema.org` / `og:image` auditing.
  2. Build `.tools/bin/crbn-leads` + deduplicated `.80degrees_company_state.json` `leads[]` store for ICP discovery, domain enrichment, and HubSpot/Attio two-way sync.
- **Verification:** Execute live niche research and ICP prospecting with zero paid SaaS keys; verify cited URLs, ad hook teardowns, and deduplicated leads populate `dashboards/growth.json` and `dashboards/sales.json`.

### WP5 — Multi-Platform Publishing, Paid Ad Launch Pipeline & Action-Time Connect
- **Files:** `backend/src/company/templates.ts`, `backend/src/company/readiness-service.ts` (new), `backend/src/company/ads-guard.ts` (new), `backend/src/company/company-service.ts`, `backend/src/index.ts`, `frontend/src/components/BlackboardPanel.jsx`, `frontend/src/components/company/AgentaIntegrationsSection.jsx`.
- **Deliverables:**
  1. Wire publishing/outreach/ad slots (`twitter`, `linkedin`, `reddit`, `youtube`, `instagram`, `tiktok`, `discord`, `gmail`, `resend`, `loops`, `hubspot`, `attio`, `meta_ads`, `google_ads`, `tiktok_ads`, `linkedin_ads`, `x_ads`).
  2. Implement the Pre-Ad Landing Page & Pixel Check (`ads-guard.ts` verifies `PRODUCT_TRUTH.json` stage/copy + destination route + conversion pixel + daily budget cap + kill-switch thresholds, blocking `POST /approvals` with HTTP `422` and returning a 1-click `engineeringWiringTask` when missing).
  3. Add media-attached `publish_post`, `send_campaign`, and `launch_ad_campaign` Red-Gate cards in `BlackboardPanel.jsx` with 1-click **Connect & Publish / Send / Launch** (`ConnectIntegrationModal`), `DORMANT / DRAFT_ONLY / READY` readiness badges (`readiness-service.ts`), `PAUSED` $\rightarrow$ `ACTIVE` approval activation, and CTR/CPA ad kill-switch auto-pause evaluation.
- **Verification:** End-to-end test of ad preflight block when pixel is missing $\rightarrow$ engineering task $\rightarrow$ `PAUSED` campaign staging with video/image matrix $\rightarrow$ Founder Red-Gate approve (`ACTIVE`) $\rightarrow$ kill-switch auto-pause simulation.

### WP6 — Canonical `company-vault/`, Event Bus, Policy Engine & Spend Circuit Breaker
- **Files:** `backend/src/company/company-vault.ts` (new), `backend/src/company/company-events.ts` (new), `backend/src/company/governance-service.ts` (new), `backend/src/company/agenta-provisioner.ts`, `backend/src/company/company-service.ts`, `backend/src/company/agenta-company-routes.ts`, `backend/src/index.ts`.
- **Deliverables:**
  1. Seed `00-charter/` (`VISION.md`, `POLICIES.md`), `01-product/` (`ICP.md`, `PRICING.md`, `BRAND.md`), `02-specs/`, `03-architecture/`, `04-playbooks/`, and `05-legal/` (`If-None-Match: *`) and enforce path write-ACLs in `proxyMountsRequest`.
  2. Add `company_events` router (`hop_count <= 4` loop breaker) + 15-minute checkpoint milestone debounce (`CRBN_MILESTONE_DEBOUNCE_MS`).
  3. Enforce `Green / Yellow / Red` policy predicates against `POLICIES.md` and meter LLM + `/api/media-proxy` + ad budgets in `spend_ledger`, auto-pausing non-critical Agenta trigger schedules (`POST /api/triggers/schedules/:id/stop`) and blocking automated `/company/invoke` turns (`429`) when `daily_cap_usd` is reached.
- **Verification:** Test unauthorized write rejection on `PRICING.md`/`POLICIES.md`, event loop halt at `hop_count = 5`, and automatic schedule pause on `daily_cap_usd` breach.

### WP7 — Hybrid Local `CRBN` & Cloud Git Sync Protocol
- **Files:** `backend/src/checkpoint-manager.ts`, `backend/src/github-service.ts`, `backend/src/company/company-service.ts`, `frontend/src/components/WorkspaceView.jsx`.
- **Deliverables:**
  1. Background checkpoint push to connected `GithubService` remote + 30s `workspace.active_lease` heartbeat + `company/<dept>/<task-slug>` branch isolation for cloud runs.
  2. 3-state **Morning Wake-Up Sync** (`company/*` branch preview/merge banner, clean `git merge --ff-only` importing `[Cloud ENG]` steps into `.80degrees_checkpoints.json`, and dirty-tree Reconcile Card).
- **Verification:** Integration test across clean `main`, dirty `main`, and unmerged `company/eng/*` branches proving zero lost local work and working 1-click checkpoint rewind.

### WP9 — Agent System Upgrade (`Agenta` Bridge Fixes, Embedded `REM` Engine, 10-Role Skill Catalog & Output/Media QA Gates)
- **Files:** `agenta/services/runner/src/extensions/crbn-workspace-bridge.ts`, `backend/prompts/**`, `backend/skills/**`, `backend/src/company/cli-bin/*`, `backend/src/company/rem/*`, `backend/src/company/skills-catalog/loader.ts`, `backend/src/company/artifact-validator.ts`, `backend/src/company/media-engine.ts`, `backend/src/company/company-service.ts`, `backend/test/company-evals-full-system.test.ts`.
- **Deliverables:**
  1. Fixed misleading subagent warning in `agenta.ts`/`crbn-workspace-bridge.ts`, resolved skill-scoped `references/*.md` paths inside `PI_CODING_AGENT_SKILL_DIR` snapshot, eliminated stock `seo-content-agent` template skill/file pollution, and wired async `<= 10m` `crbn_research` bridge polling.
  2. Embedded hardened `REM` 21-channel competitor teardown & multi-run diff engine (`rem/*`) + upgraded `enrichLead`.
  3. Authored `lintSkillPack`-validated multi-file `SKILL.md` + `references/*.md` packages across all 10 Agenta baseline agents (`0` stub roles).
  4. Enforced in-turn `ArtifactOutputValidator` (`[E#]` resolution, stage/pricing truth, anti-slop), `-14 LUFS` `loudnorm` + `blackdetect` video QC gates, all 9 `CompanyEventTopic` producers, and atomic `409 Conflict` task execution checkout locks.
