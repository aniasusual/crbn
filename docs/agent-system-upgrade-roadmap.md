# Agent System Upgrade Roadmap (`crbn` + `Agenta`)

> **Status:** ALL 7 TASKS (Tasks 1 -> 7) COMPLETED & VERIFIED (`103/103` tests passed across both repos)  
> **Scope:** `/Users/animeshdhillon/Desktop/work/projects/crbn` + `/Users/animeshdhillon/Desktop/work/projects/agenta`  
> **Rule:** Complete and verify one task and one phase at a time. Do not skip verification gates or make unconfirmed product assumptions.

---

## 1. Executive Context & Root-Cause Summary

An audit of `crbn`, `agenta`, `gooseworks-ai`, `dansugc/reverse-engineer-marketing` (`REM`), and the open-source ecosystem (`coreyhaines31/marketingskills`, `paperclipai/paperclip`) established four facts:

1. **Keep `Agenta` + `crbn` as the runtime foundation.**
   - `crbn` provides local IDE code truth (`PRODUCT_TRUTH.json`), live `PreviewPanel` Playwright/FFmpeg capture (`crbn-demo`, `crbn-media`), and local `pi-harness` engineering execution.
   - `Agenta` provides 24/7 cloud execution, `Composio` OAuth across `1,000+` SaaS tools, encrypted Vault secrets, cron/event triggers, versioned Skill Registry + GitHub skill import, session streaming, and OpenTelemetry cost/trace attribution.
2. **Current agent randomness comes from 4 concrete defects, not from choosing Agenta:**
   - **Defect A — System-Prompt Self-Contradiction:** `AGENTA_PLATFORM_BASE` (`agenta/sdks/python/agenta/sdk/agents/platform_instructions.py:266-274`) tells every `pi_core` agent *"Subagents and background jobs. Do the work in the main turn."* `adaptPlatformInstructionsForCrbnWorkspace` (`agenta/services/runner/src/extensions/crbn-workspace-bridge.ts:158-190`) fails to strip that block, directly contradicting `templates.ts` delegation rules on `ops` and `growth`.
   - **Defect B — Template Workspace Pollution:** `agenta-provisioner.ts:1509` loads Agenta's `seo-content-agent` package (`41` files under `00-context/` and `apps/seo-workspace/` + `8` skills) and unlisted `outbound-prospecting`, then overwrites `AGENTS.md` (`line 864`) with a 3-bullet `crbn` prompt expecting `company/*`.
   - **Defect C — Relative Skill File Drop Over Bridge:** `tryExecuteLocalSkillSnapshotTool` (`crbn-workspace-bridge.ts:726`) intercepts skill reads only when `path.isAbsolute(rawPath)` is true, forwarding relative `references/*.md` reads to the laptop WebSocket where they fail with `ENOENT`.
   - **Defect D — 3-Bullet Stub Prompts + Blocked Raw-HTML Scrapers:** 9 of 10 Agenta agents have `defaultSkills: undefined` and 2–5 bullet instructions (`backend/src/company/templates.ts`), while `research-service.ts` (`searchAdLibrary`, `searchYouTube`, `searchSerp`) and `leads-service.ts` (`enrichLead`) use raw HTML regex fetches that Meta/Google block.
3. **How External Repositories Fit:**
   - **`dansugc/reverse-engineer-marketing` (`REM`, `MIT`):** Do **not** attach `rem mcp` over stdio (Agenta blocks `stdio` MCPs and enforces a `30s` HTTP MCP gateway timeout, while `REM` runs take `25–45s`, mutate global `~/.cache`, and lack SPA/SSRF guards). **Do** embed `REM`'s TypeScript collectors, 21-channel deterministic `scorecard()`, `diffRuns()`, and `[E#]` `validateReport()` directly inside `crbn/backend/src/company/` behind an async-capable `crbn_research` bridge tool.
   - **`gooseworks-ai` (`MIT` skills + closed SaaS MCP):** Do **not** adopt `gooseworks` CLI or `mcp.gooseworks.ai` (`11` of `14` playbooks hard-stop without a paid GooseWorks account/credits). **Do** cherry-pick its `100%` vendor-neutral `MIT` craft files (`references/*.md`, `ad-policy-check`, `write-report`, `run-memory`), its local Playwright/FFmpeg post-render QA checks (`check-layer`), and optionally `@goose-aeo/core`.
   - **`coreyhaines31/marketingskills` (`64k` stars, `MIT`):** **Adopt directly** as the primary vendor-neutral marketing/GTM skill library (`53` pure Markdown `SKILL.md` playbooks, zero SaaS lock-in), adapted to read `company/PRODUCT_TRUTH.json` + `company/COMPANY.md`.
   - **`paperclipai/paperclip` (`119k` stars, `MIT`):** Do **not** switch platforms; port two patterns (`409` atomic task checkout lock + reactive task-wakeup dispatch) into `Blackboard`.

---

## 2. High-Level Architecture Target

```mermaid
flowchart TB
    subgraph IDE["crbn Local App / Backend (Electron + Bun)"]
        ENG["Engineering Agent (Local pi-harness)"]
        PT["PRODUCT_TRUTH.json + Live PreviewPanel + Playwright/FFmpeg"]
        DISP["LocalWorkspaceExecutor + CompanyDomainToolDispatcher + ArtifactOutputValidator"]
        REM["Hardened REM Engine + ScrapeCreators (+ Optional goose-aeo)\nAsync crbn_research & crbn_leads"]
        DISP --> REM
        DISP --> PT
    end

    subgraph GW["crbn-gateway"]
        TUN["WebSocket Workspace Tunnel + Tenant LLM Router"]
    end

    subgraph AG["Agenta Control Plane & Runner"]
        SKILLS["Agenta Skill Registry\n• Curated coreyhaines31/marketingskills (MIT)\n• Portable goose-skills references & ad-policy-check (MIT)\n• Custom SOP Skills for ops, product, qa, changelog, support, finance"]
        BB["Blackboard + Atomic Task Lock + Reactive Wakeup"]
        RUNNER["agenta-runner (pi_core)\n• Fixed crbn-workspace-bridge.ts (prompt + skill path resolution)\n• Clean company/* workspace contract"]
        CONN["Composio OAuth + Cron/Event Triggers + OTel Tracing"]
        SKILLS --> RUNNER
        BB <--> RUNNER
        CONN --> RUNNER
    end

    RUNNER <-->|"HTTPS RPC (Async Job Polling <= 10m)"| TUN
    TUN <--> DISP
    BB -.->|"SSE /blackboard/watch"| ENG
```

---

## 3. Complete Breakdown Into High-Level Tasks

We will execute these **7 High-Level Tasks** strictly in order. Before starting any task, we will break that single task down into small, testable phases and verify every phase before advancing.

---

### Task 1: Fix Agenta ↔ `crbn` Runtime, Bridge & Provisioning Defects
- **Objective:** Remove all conflicting system instructions, template file collisions, and skill file resolution bugs between `crbn` and `agenta` so agents operate on one consistent runtime contract.
- **Key Touchpoints:**
  - `agenta/services/runner/src/extensions/crbn-workspace-bridge.ts` (`adaptPlatformInstructionsForCrbnWorkspace`, `tryExecuteLocalSkillSnapshotTool`)
  - `crbn/backend/src/company/templates.ts` (`BASELINE_COMPANY_AGENTS` `templateKey` cleanup)
  - `crbn/backend/src/company/agenta-provisioner.ts` (template provisioning & cleanup of legacy orphan template files/skills)
  - `crbn/backend/src/company/company-skills.ts` (extend `InlineAgentSkill` with `files?: Array<{ path: string; content: string; executable?: boolean }>` and wire-cap validation matching Agenta's `WireSkill` limits)
- **Deliverables:**
  1. `SYSTEM.md` no longer tells `crbn` company agents that subagents fail.
  2. Both absolute and skill-relative file reads (`references/*.md`, sibling `../<slug>/SKILL.md`) resolve locally from `PI_CODING_AGENT_SKILL_DIR` inside `agenta-runner` without hitting the laptop WebSocket.
  3. Provisioned `crbn` agents use one clean `company/*` directory contract with zero leftover `00-context/` or `apps/seo-workspace/` files from Agenta's stock templates.
  4. `company-skills.ts` supports multi-file skill packages (`SKILL.md` + `references/*.md`) with compile-time/load-time validation against Agenta's exact caps (`slug <= 64`, `description <= 1024`, `body <= 50,000`, `file <= 200,000` code points).
- **Verification Gate:** Unit tests in `agenta/services/runner/tests/unit/crbn-workspace-bridge.test.ts` and `crbn/backend/test/` verifying prompt stripping, relative skill file reads, multi-file skill provisioning, and clean workspace layout.

---

### Task 2: Embed Hardened `REM` (`reverse-engineer-marketing`) Market & Lead Intelligence Engine
- **Objective:** Replace brittle raw-HTML regex scrapers in `research-service.ts` and `leads-service.ts` with `REM`'s deterministic multi-channel collector, scorecard, and diff engine (`MIT`), hardened for security, SPAs, and async multi-tenant execution.
- **Key Touchpoints:**
  - `crbn/backend/src/company/rem/*` (new modularized port of `REM` collectors, `scorecard`, `diffRuns`, `EvidenceStore`, `ScrapeCreators` client, `MIT` license notice)
  - `crbn/backend/src/company/research-service.ts` & `leads-service.ts`
  - `crbn/backend/src/company/company-tools-domain.ts`, `company-tools-dispatcher.ts`, `local-workspace-executor.ts`, and `agenta/services/runner/src/extensions/crbn-workspace-bridge.ts` (`ASYNC_JOB_TOOLS` + expanded `crbn_research` / `crbn_leads` schemas)
  - `crbn/backend/src/company/governance-service.ts` & `readiness-service.ts`
- **Deliverables:**
  1. **Zero-Key Free Collectors:** Website DOM/JSON-LD/pricing/CTA extractor, 66-signature pixel/ABM/MMP detector **including `GTM-*` container unpacking**, `robots.txt` AI-bot stance (fixing `User-agent: *` handling) + `/llms.txt` + XML/`.xml.gz` sitemap programmatic-SEO analyzer, Apple EU DSA Search Ads client, Wayback Machine positioning history, iTunes/Google Play metadata, Wikidata founder/logo lookup, and HN Algolia search.
  2. **`ScrapeCreators` Paid Collectors (When Key Present):** Meta/Google/LinkedIn ad libraries (`runningDays`, `collation_count`, active/paused winners, App Store `ppid`/`ct`/`pt` link forensics), TikTok/Instagram/YouTube/X/LinkedIn profile & post stats, founder LinkedIn/X enrichment (fixing REM's surname/snippet false-positive bug), and Reddit brand/comment-tree analysis—with atomic per-run credit reservation so parallel collectors never starve mid-flight.
  3. **Security, SPA & Storage Hardening:** DNS-pinned SSRF guard on all fetches/sitemaps/redirects; Playwright rendered-DOM fallback (`preview-capture.ts`) when static HTML returns an empty SPA shell; project-scoped storage under `company/artifacts/growth/competitors/<domain>/` (enabling reliable `diff` across runs); `<untrusted_evidence>` XML fencing on all third-party text; zero `process.env` mutation.
  4. **Async Bridge Wiring:** `crbn_research` registered in `ASYNC_JOB_TOOLS` (`<=10m` polling) so 25–45s teardowns never hit Agenta's 35s single-hop RPC timeout; `crbn_leads enrich` upgraded to attach tech-stack/pixel/founder/hiring signals.
  5. *(Conditional on Decision Q2)*: Optional `@goose-aeo/core` integration for multi-provider AI-search share-of-voice tracking.
- **Verification Gate:** Recorded-fixture unit tests + SSRF/prompt-injection security tests + SPA Playwright fallback tests + live async bridge test (>35s simulated teardown completing cleanly).

---

### Task 3: Curate & Provision Vendor-Neutral GTM / Marketing Skill Packs (`marketingskills` + `goose-skills` Craft)
- **Objective:** Equip `product`, `growth`, `copywriter`, `creative`, and `sales` with deep, step-by-step operational playbooks and domain references adapted from `coreyhaines31/marketingskills` (`MIT`) and portable `goose-skills` craft (`MIT`), grounded in `company/PRODUCT_TRUTH.json`.
- **Key Touchpoints:**
  - `crbn/backend/src/company/skills-catalog/` (vendored, attributed, adapted skill packages)
  - `crbn/backend/src/company/company-skills.ts`, `templates.ts`, `agenta-provisioner.ts`
- **Deliverables:**
  1. **Foundation Context Adaptation:** Adapt `product-marketing` skill so auto-drafting and context reads bind directly to `company/PRODUCT_TRUTH.json`, `company/COMPANY.md`, and `.80degrees/vault/01-product/{ICP,BRAND,PRICING}.md` instead of `.agents/product-marketing.md` or `gooseworks:brand_read`.
  2. **Role-Scoped Skill Assignment (Zero `gooseworks:*` Lock-In):**
     - `growth`: `reverse-engineer-marketing` (wired to `crbn_research`), `seo-audit`, `ai-seo`, `programmatic-seo`, `schema`, `ads`, `conversion-tracking`, `cro`, `ab-testing`, `marketing-loops` + portable `goose-skills` `unit-economics.md`, `channel-decision.md`, `moves.md`, `run-memory`, and `REM` `lessons.md`.
     - `copywriter`: `copywriting`, `copy-editing`, `ad-creative`, `emails`, `social`, `launch` + portable `goose-skills` `ad-policy-check` (Meta/TikTok/Google/LinkedIn/FTC rules), `flow-library.md`, and `write-report`.
     - `creative`: `STORY_VIDEO_DIRECTOR_SKILL` upgraded with `ad-creative` visual hierarchy rules and carousel/static-ad concept-board self-critique rubrics.
     - `sales`: `prospecting`, `cold-email`, `sales-enablement`, `revops`, `competitor-profiling` (battlecards) + portable `goose-skills` CAN-SPAM/GDPR/PECR/CASL `handoff-and-compliance.md`.
     - `product` (market-facing subset): `product-marketing`, `customer-research`, `competitor-profiling`, `onboarding`, `pricing`.
  3. **Clean Orchestration Prompts (`templates.ts`):** Rewrite `instructionsPrompt` for `growth`, `copywriter`, `creative`, and `sales` so each prompt acts as a concise router into its attached skills and typed `crbn_*` tools.
- **Verification Gate:** Automated skill linter checking Agenta wire caps, valid YAML frontmatter, zero broken internal `references/` links, zero external `gooseworks:`/`mcp.gooseworks.ai` references, and live provisioning verification into Agenta's Skill Registry.

---

### Task 4: Author Matching Structured Skills for Non-Marketing Departments (`ops`, `product`, `qa`, `changelog`, `support`, `finance`)
- **Objective:** Bring all remaining company departments to the exact same `Steps -> Guardrails -> Output Template -> Done-When` standard so no agent in the 11-agent company relies on a 3-bullet stub prompt.
- **Key Touchpoints:**
  - `crbn/backend/src/company/skills-catalog/{ops,product,qa,changelog,support,finance}/`
  - `crbn/backend/src/company/templates.ts` & `company-skills.ts`
- **Deliverables:**
  1. **`ops` (`chief-of-staff-orchestration` skill):** Situational briefing protocol, OKR -> cross-department DAG decomposition, parallel subagent delegation rules, budget reallocation policy checks, and executive dashboard (`hq.json`) synthesis.
  2. **`product` (`prd-and-roadmap-spec` skill):** `PRODUCT_TRUTH.json` + cited VoC synthesis into implementation-ready PRDs (problem, non-goals, data/API schema delta, empty/loading/error UI states, telemetry events, acceptance criteria) + 1-click `engineering` task creation.
  3. **`qa` (`code-security-and-preview-audit` skill):** Single-pass git diff correctness review + OWASP Top 10 / auth / secrets / SSRF checklist + live `crbn_demo inspect` DOM/console/visual check + structured `bug_reproduction` artifact template.
  4. **`changelog` (`release-notes-and-docs-sync` skill):** `crbn_release` commit-watermark diffing, customer-facing grouping (`Features`, `Improvements`, `Fixes`), `README.md`/`docs/` drift audit, and `publish_release` Red-Gate staging.
  5. **`support` (`code-grounded-triage` + `churn-prevention` skills):** Source-code-verified diagnosis (`grep`/`read` against `src/` + `PRODUCT_TRUTH.json`), reproducible bug escalation to `engineering`, doc-gap handoff to `changelog`, and save/cancel retention playbooks.
  6. **`finance` (`unit-economics-and-legal-audit` skill):** Stripe MRR/ARR/dunning analysis, `spend_ledger` per-customer LLM/media/cloud margin calculator, and `package.json`-verified `Terms of Service`, `Privacy Policy`, and subprocessor redline checklist.
- **Verification Gate:** Skill linter + per-department turn tests verifying that every agent loads its skill, follows its required output schema, and updates its department dashboard cleanly.

---

### Task 5: Enforce Deterministic Output, Citation & Anti-Slop Validation Gates
- **Objective:** Enforce quality and truthfulness in TypeScript code at artifact/approval creation time so unverified product claims, dangling citations, invented spend figures, and AI filler cannot be published.
- **Key Touchpoints:**
  - `crbn/backend/src/company/artifact-validator.ts` (new unified validator module combining `product-truth.ts`, `research-service.ts`, and `REM`'s `validateReport`)
  - `crbn/backend/src/company/company-tools-dispatcher.ts` (`blackboard` `artifact_create` & `approval_request` interceptors)
- **Deliverables:**
  1. **Unified `ArtifactOutputValidator`:**
     - **Product Truth Gate:** Blocks shipped-feature/pricing claims absent from `PRODUCT_TRUTH.json` (and enforces `idea_only` stage restrictions).
     - **Evidence & Citation Gate (`[E#]` + URLs):** Resolves `[E#]` citations against saved `crbn_research` `EvidenceBundle` runs, requires `Likely` prefix on inferences, forbids invented `$` competitor ad spend, and requires an `Unknowns` section on research teardowns.
     - **Anti-Slop & Leaks Gate:** Flags banned generic AI phrases (`BANNED_SLOP_PHRASES`) and strips internal tool/UUID jargon from customer-facing copy and founder reports (`write-report` rule).
  2. **In-Turn Self-Correction Loop:** When an agent calls `blackboard(action: "artifact_create" | "approval_request")` and fails a check, the dispatcher returns a structured error listing the exact failing lines and how to fix them within the same turn.
- **Verification Gate:** Deterministic unit and dispatcher tests proving bad artifacts fail with actionable feedback and corrected artifacts succeed.

---

### Task 6: Upgrade Reactive Task Execution, Event Routing & Creative Media QA
- **Objective:** Close orchestration gaps in Blackboard/Events and add deterministic post-render QA to media production so multi-agent pipelines run end-to-end without dropped handoffs, duplicate runs, or corrupt videos.
- **Key Touchpoints:**
  - `crbn/backend/src/company/company-service.ts` (`lines 947, 972`, `emitProjectCompanyEvent`, task wakeup dispatcher) & `governance-service.ts` (`lines 303, 339`)
  - `crbn/backend/src/company/company-tools-dispatcher.ts` & `company-service.ts` (atomic `409` task checkout lock + unblock wakeup inside `crbn/backend` per Locked Decision #3)
  - `crbn/backend/src/company/media-engine.ts` (deterministic post-render QA checks inspired by `gooseworks/src/kit` `check-layer`)
- **Deliverables:**
  1. **Fix Unwired Event Call Sites:** Route `release.shipped`, `budget.threshold_80`, and `margin.alert` through the live project event dispatcher (respecting `MAX_EVENT_HOP_COUNT = 4` and `circuit_breaker_tripped`).
  2. **Atomic Task Checkout + Optional Reactive Task Wakeup (`Paperclip` Pattern):** Prevent two triggers/turns from claiming the same `in_progress` Blackboard task (`409 Conflict` lock with stale-lease expiry), and wake the assigned agent when prerequisites complete (subject to Decision Q5).
  3. **Deterministic Video/Card Post-Render QA (`Goose-Kit` Pattern):** After `crbn-demo` / `crbn-media` produces an `.mp4` or `.png`, run automatic `ffprobe`/dimension/aspect verification, `-14 LUFS` loudness normalization (when audio is present), and `blackdetect`/`freezedetect` checks before returning success to `creative`.
- **Verification Gate:** Concurrency tests for `409` atomic task checkout, hop-limit loop-breaker tests, and media QA tests catching silent/black/frozen clips.

---

### Task 7: End-to-End Company Eval Suite & Architecture Documentation Sync
- **Objective:** Validate all 11 roles and cross-department handoffs under realistic scenarios and update `docs/autonomous-company-architecture.md` to reflect the true implemented system.
- **Key Touchpoints:**
  - `crbn/backend/test/company-evals-*.test.ts`
  - `crbn/docs/autonomous-company-architecture.md`
- **Deliverables:**
  1. End-to-end test suite covering `idea_only`, `building`, and `live` project stages across `ops`, `product`, `engineering`, `qa`, `changelog`, `growth`, `copywriter`, `creative`, `sales`, `support`, and `finance`.
  2. Full regression run across `crbn/backend/test/` and `agenta/services/runner/tests/`.
  3. Updated `docs/autonomous-company-architecture.md` documenting the exact `Agenta` fork touchpoints, `REM` intelligence engine, `marketingskills` + `goose-skills` catalog, and `ArtifactOutputValidator`.
- **Verification Gate:** Green test suite across both repositories and zero discrepancies between code and docs.

---

## 4. Locked Architectural Decisions (Confirmed)

1. **`ScrapeCreators` API Key Model (`Q1` -> Hybrid):**
   - Free zero-key collectors (`GTM` pixels, sitemaps, `llms.txt`, Wayback, Apple EU Search Ads, App Store/Play, Wikidata, HN) always run with zero setup.
   - Paid collectors resolve `founderVaultKey ?? platformGatewayKey ?? null` (capped by `maxCredits` and `daily_cap_usd` when using the platform key).
2. **`@goose-aeo/core` AI Search Visibility (`Q2` -> Deferred):**
   - Excluded from Task 2 to avoid `$5–$20`/run multi-LLM token spikes and upstream `sql.js` persistence bugs. `REM`'s free `llms.txt` + AI-crawler checks and the `ai-seo` skill ship first.
3. **Repository Edit Boundary (`Q3` -> Minimal `/projects/agenta` Footprint):**
   - Edit `/Users/animeshdhillon/Desktop/work/projects/agenta` **only** for the 2 runner bridge bug fixes in `services/runner/src/extensions/crbn-workspace-bridge.ts` (and its unit test).
   - Implement all new task-locking, reactive wakeup, validation, skill catalog, and `REM` logic inside `crbn/backend`.
4. **Skill Delivery Strategy (`Q4` -> Vendored Offline Catalog in `crbn`):**
   - Bundle adapted, `MIT`-attributed skill packages (`coreyhaines31/marketingskills` + portable `goose-skills` checklists) inside `crbn/backend/src/company/skills-catalog/` for deterministic offline/cloud provisioning, while keeping `AgentaSkillsSection.jsx`'s GitHub importer for custom user skills.
5. **Blackboard Task Auto-Wakeup (`Q5` -> Bound to Existing `autoTrigger`):**
   - Follow `shouldAutoTrigger(company)` in `company-service.ts`: when OFF, unblocked tasks wait in `Ready` for a founder click; when ON, unblocked tasks wake the assigned agent automatically under atomic lock, `MAX_EVENT_HOP_COUNT = 4`, `daily_cap_usd`, and `Red-Gate` stops.

---

## 5. Task 1 Detailed Phase Breakdown — COMPLETED & VERIFIED

All 4 phases of **Task 1** were implemented and verified (`6/6` passed in `agenta/services/runner` vitest + `agenta.js` extension bundle rebuilt; `32/32` passed with `548` assertions across `6` test suites in `crbn/backend`).

### Phase 1.1: Strip Contradictory Subagent Warning in `crbn-workspace-bridge.ts`
- **Target Files:**
  - `/Users/animeshdhillon/Desktop/work/projects/agenta/services/runner/src/extensions/crbn-workspace-bridge.ts` (`adaptPlatformInstructionsForCrbnWorkspace`)
  - `/Users/animeshdhillon/Desktop/work/projects/agenta/services/runner/tests/unit/crbn-workspace-bridge.test.ts`
- **Exact Change:**
  - Remove the `- Subagents and background jobs. Do the work in the main turn.` bullet from `AGENTA_PLATFORM_BASE` during `isCrbnWorkspaceBridgeRun` runs so `ops` and `growth` no longer receive contradictory subagent instructions in `SYSTEM.md`.
  - Keep standard non-`crbn` Agenta runs 100% unchanged.
- **Verification Gate:**
  - Run `npx vitest run tests/unit/crbn-workspace-bridge.test.ts` in `agenta/services/runner` and verify `adaptPlatformInstructionsForCrbnWorkspace` strips the subagent prohibition while preserving valid sandbox rules and user secret names.

### Phase 1.2: Resolve Relative Skill Reference Files Locally in `crbn-workspace-bridge.ts`
- **Target Files:**
  - `/Users/animeshdhillon/Desktop/work/projects/agenta/services/runner/src/extensions/crbn-workspace-bridge.ts` (`tryExecuteLocalSkillSnapshotTool`)
  - `/Users/animeshdhillon/Desktop/work/projects/agenta/services/runner/tests/unit/crbn-workspace-bridge.test.ts`
- **Exact Change:**
  - Keep workspace paths (`src/...`, `company/...`, `.80degrees/...`) returning `undefined` so they forward to the laptop workspace.
  - Resolve skill-prefixed relative paths (`<skill-slug>/SKILL.md`, `<skill-slug>/references/...`, `skills/<skill-slug>/...`) when `<skill-slug>` exists inside `PI_CODING_AGENT_SKILL_DIR`, plus unique `references/<file>` lookups when unambiguous inside `PI_CODING_AGENT_SKILL_DIR`.
  - Keep `realpathSync` symlink-escape checks fail-closed for all resolved paths.
- **Verification Gate:**
  - Run `npx vitest run tests/unit/crbn-workspace-bridge.test.ts` testing absolute paths, `<skill-slug>/references/*.md`, unique `references/*.md`, sibling `../<other-skill>/SKILL.md`, workspace fallthrough (`src/App.tsx`), and symlink-escape rejection.

### Phase 1.3: Add Multi-File `WireSkill` Support & Cap Validation in `company-skills.ts`
- **Target Files:**
  - `crbn/backend/src/company/company-skills.ts`
  - `crbn/backend/src/company/agenta-provisioner.ts` (deep-cloning `files[]` when seeding/merging skills)
  - `crbn/backend/test/company-skills-validation.test.ts` (new unit test) & `crbn/backend/test/company-media-ai-story.test.ts`
- **Exact Change:**
  - Extend `InlineAgentSkill` with `files?: readonly InlineAgentSkillFile[]` (`path`, `content`, `executable`), `disable_model_invocation?: boolean`, and `allow_executable_files?: boolean`.
  - Add `validateInlineAgentSkill(skill)` enforcing Agenta's exact `WireSkill` caps (`^[a-z0-9]+(-[a-z0-9]+)*$`, `name <= 64`, `description <= 1024` code points, `body <= 50,000` code points, safe relative POSIX `file.path <= 255` with no `..` and `!= SKILL.md`, `file.content <= 200,000` code points).
  - Update `mergeDefaultAgentSkills` to deep-clone `files[]` and refresh system-managed default skill bodies/files when upgraded, without overwriting user-created skills.
- **Verification Gate:**
  - Run `bun test test/company-skills-validation.test.ts test/company-media-ai-story.test.ts` in `crbn/backend`.

### Phase 1.4: Eliminate Stock Template Pollution While Preserving Legacy Slug Compatibility
- **Target Files:**
  - `crbn/backend/src/company/agenta-provisioner.ts`
  - `crbn/backend/src/company/templates.ts`
  - `crbn/backend/test/company-service.test.ts` & `crbn/backend/test/company-dashboards.test.ts`
- **Exact Change:**
  - Keep `templateKey` (`weekly-report`, `seo-content-agent`, `outbound-prospecting`, etc.) intact across `templates.ts`, `ROLE_ALIASES`, `DepartmentDock.jsx`, and `AgentaSubagentsSection.jsx` strictly as an **alias/matching identifier** so existing projects and workflow slugs resolve with zero breakage.
  - In `agenta-provisioner.ts`, provision new baseline company agents directly via clean `agenta:builtin:agent:v0` workflows instead of calling `POST /agent-templates/load` on stock Agenta templates (preventing `seo-content-agent` from injecting `41` `00-context/` + `apps/seo-workspace/` files and `8` conflicting skills, and avoiding `outbound-prospecting` unlisted-catalog errors).
  - In `customizeAgentWorkflow` (`agenta-provisioner.ts`), sync `mergeDefaultAgentSkills` onto existing baseline workflows and strip legacy stock `seo-content-agent` skill embeds (`learn-business-context`, `editorial-seo-review`, etc.) while keeping any custom user-added skills untouched.
- **Verification Gate:**
  - Run `bun test test/company-service.test.ts test/company-dashboards.test.ts test/company-agent-creative.test.ts test/company-agent-changelog.test.ts` in `crbn/backend`.

---

## 6. Task 2 Detailed Phase Breakdown — COMPLETED & VERIFIED

All 5 phases of **Task 2** were implemented and verified with **zero new external npm dependencies** (`6/6` passed in `agenta/services/runner` vitest + `agenta.js` rebuilt; `26/26` passed with `287` assertions across `9` test suites in `crbn/backend`).

### Phase 2.1: Core `REM` Evidence Store, DNS-Pinned Fetcher, Untrusted-Text Fencing & `GTM` Tag Detector
- **Target Files:**
  - `crbn/backend/src/company/rem/LICENSE` (`MIT` attribution notice)
  - `crbn/backend/src/company/rem/types.ts`, `http.ts`, `tracking.ts`, `html.ts`
  - `crbn/backend/test/company-rem-core.test.ts`
- **Exact Change:**
  - Implement `EvidenceStore` (`[E1]..[En]` IDs, `observation` vs `derivation`, `Unknown` items with `manualCheck` links, `ContentItem` media cards).
  - Implement `safePublicFetch` with `dns.lookup(..., { all: true })` IP validation on initial URLs, `Sitemap:` URLs, and manual redirects (`<= 6` hops) to block DNS-rebinding SSRF to loopback/private/metadata IPs, plus `.xml.gz` gunzip decompression.
  - Implement `<untrusted_evidence>` XML sanitizer/fencing so competitor `<meta property="og:site_name">`, HTML, `llms.txt`, and Reddit comments cannot inject instructions into agent prompts.
  - Implement zero-dependency HTML/JSON-LD/social/UTM/pricing/founder-hint extraction (`html.ts`) and 66-signature pixel/ABM/MMP tag detection (`tracking.ts`) including recursive `GTM-*` container unpacking.
- **Verification Gate:**
  - `bun test test/company-rem-core.test.ts`

### Phase 2.2: Keyless Free Collectors + Playwright SPA Fallback
- **Target Files:**
  - `crbn/backend/src/company/rem/collectors-free.ts`
  - `crbn/backend/test/company-rem-free-collectors.test.ts`
- **Exact Change:**
  - Implement `collectWebsite` (homepage + up to 4 `/pricing`, `/about`, `/affiliate`, `/demo` pages + up to 2 `GTM-*` containers) with an optional Playwright rendered-DOM fallback (`preview-capture.ts`) when static HTML returns an empty client-rendered SPA shell.
  - Implement `collectSeo` (`robots.txt` for 10 AI bots with fixed `User-agent: *` wildcard support, `/llms.txt`, XML/`.xml.gz` sitemaps up to 25 files / 50k URLs, and 10 programmatic-SEO URL family detectors).
  - Implement keyless `collectAppleAds` (EU DSA `adrepository.apple.com/api/v1` sequential sampler + copycat detector), `collectWayback` (CDX positioning history), `collectAppStore` (iTunes + Google Play), `collectWikidata` (with tightened founder confidence weights eliminating `"I's Teen"` false positives), and `collectHackerNews`.
- **Verification Gate:**
  - `bun test test/company-rem-free-collectors.test.ts`

### Phase 2.3: Hybrid `ScrapeCreators` Client (Atomic Budget + Spend Ledger) & Paid Collectors
- **Target Files:**
  - `crbn/backend/src/company/rem/scrapecreators.ts`, `collectors-paid.ts`
  - `crbn/backend/src/company/governance-service.ts` & `readiness-service.ts`
  - `crbn/backend/test/company-rem-paid-collectors.test.ts`
- **Exact Change:**
  - Implement Locked Decision #1 (`founderVaultKey ?? platformGatewayKey ?? null`) with zero `process.env` mutation; when using the platform key, check and record cost against project `daily_cap_usd` in `governance-service.ts`.
  - Implement atomic credit reservation (`tryReserve(n)`) + project-scoped 24h response cache so concurrent collectors never race past `maxCredits`.
  - Implement paid collectors across all 16 `api.scrapecreators.com` endpoints: Meta Ad Library (`runningDays`, `60+` day proven winners, `collation_count`, App Store `ppid`/`ct`/`pt` link forensics), Google & LinkedIn Ads, TikTok/IG/YouTube/X/LinkedIn profile & post stats, LinkedIn/X founder enrichment, and Reddit brand/comment-tree analysis.
  - Update `readiness-service.ts` (`social_research` slot) to recognize `scrapecreators`.
- **Verification Gate:**
  - `bun test test/company-rem-paid-collectors.test.ts`

### Phase 2.4: Deterministic 21-Channel `scorecard()`, Project-Scoped Run Storage, `diffRuns()`, & Lead Enrichment Upgrade
- **Target Files:**
  - `crbn/backend/src/company/rem/scorecard.ts`, `diff.ts`, `index.ts`
  - `crbn/backend/src/company/research-service.ts` & `leads-service.ts`
  - `crbn/backend/test/company-rem-scorecard-diff.test.ts`
- **Exact Change:**
  - Implement deterministic 21-channel `scorecard()` (`active | likely | dormant | none | unknown`, `strength: 0..3`, `[E#]` citations, pixel-only `"likely"` fallback) and `engines()`.
  - Persist runs per project under `<projectPath>/company/artifacts/growth/competitors/<domain>/<runId>.json` and implement `diffRuns(prev, curr)` across 14 KPIs, channel transitions, homepage positioning shifts, and added/retired creatives.
  - Wire `research-service.ts` (`teardown`, `diff`, `evidence`, `content`, plus `ScrapeCreators`-backed `ad-library` / `reddit` / `serp` / `youtube` when configured) and upgrade `leads-service.ts` (`enrichLead` extracts `GTM` pixels, tech stack, ABM visitor-ID tools, social links, and founders).
- **Verification Gate:**
  - `bun test test/company-rem-scorecard-diff.test.ts`

### Phase 2.5: Async Bridge Tool Wiring (`crbn_research` <= 10m Polling) & End-to-End Verification
- **Target Files:**
  - `agenta/services/runner/src/extensions/crbn-workspace-bridge.ts` (`ASYNC_JOB_TOOLS` + expanded `crbn_research` schema + rebuild `agenta.js`)
  - `crbn/backend/src/company/local-workspace-executor.ts`, `company-tools-domain.ts`, `company-tools-dispatcher.ts`, `project-context.ts`, `src/index.ts`
  - `crbn/backend/test/company-rem-bridge-e2e.test.ts`
- **Exact Change:**
  - Register `crbn_research` as async-job-capable (`<= 10m` polling via `__job_poll`) so 25–45s competitor teardowns never hit Agenta's 35s single-hop RPC timeout.
  - Expose `teardown`, `diff`, `evidence`, and `content` operations (with `url`, `runId`, `ids`, `areas`, `handles`, `maxCredits`) across both structured `crbn_research` and `.tools/bin/crbn-research`.
- **Verification Gate:**
  - `npx vitest run tests/unit/crbn-workspace-bridge.test.ts` in `agenta/services/runner` + `bun test test/company-rem-*.test.ts test/workspace-bridge-e2e.test.ts` in `crbn/backend`.

---

## 7. Task 3 Detailed Phase Breakdown — COMPLETED & VERIFIED

All 4 phases of **Task 3** were implemented and verified (`37/37` passed with `595` assertions across `7` test suites in `crbn/backend`, with `0` vendor lock-in strings or broken `references/*` links).

### Phase 3.1: Skill Catalog Loader, `MIT` Attribution & Shared Foundation Skills
- **Target Files:**
  - `crbn/backend/src/company/skills-catalog/LICENSE.md` (`MIT` attributions)
  - `crbn/backend/src/company/skills-catalog/loader.ts` (strict structural + link + zero-lock-in linter)
  - `crbn/backend/src/company/skills-catalog/shared.ts` (`product-marketing-context`, `write-founder-report`, `run-memory`)
  - `crbn/backend/test/company-gtm-skills-catalog.test.ts`
- **Exact Change:**
  - Build a deterministic catalog validator asserting Agenta `WireSkill` limits, verifying every `references/*` path mentioned in `body` exists in `skill.files[]`, and rejecting any `gooseworks:`, `mcp.gooseworks.ai`, or unadapted `.agents/product-marketing.md` string.
  - Author shared foundation skills grounded in `company/PRODUCT_TRUTH.json`, `company/COMPANY.md`, and `.80degrees/vault/01-product/*`.
- **Verification Gate:**
  - `bun test test/company-gtm-skills-catalog.test.ts`

### Phase 3.2: Growth Lead Skill Pack (`growth`)
- **Target Files:**
  - `crbn/backend/src/company/skills-catalog/growth.ts`
  - `crbn/backend/test/company-gtm-skills-catalog.test.ts`
- **Exact Change:**
  - Package 4 multi-file skills (with `references/*.md`) for `growth`:
    1. `competitor-marketing-teardown` (`REM` 14-section report template, `[E#]` evidence rules, 19 operator `lessons.md` rules, channel playbooks, wired to `crbn_research(source: "teardown" | "diff" | "evidence" | "content")`).
    2. `seo-geo-and-pseo` (`seo-audit`, `ai-seo` / `llms.txt`, `programmatic-seo`, `schema.org` JSON-LD).
    3. `paid-acquisition-and-roas` (`ads`, `conversion-tracking`, `goose-skills` contribution-margin CAC `unit-economics.md`, 7-lens `channel-decision.md`, 18 failure modes & `±1/√n` noise bands `moves.md`, wired to `ads-guard.ts` & `Red-Gate`).
    4. `cro-and-experimentation` (`cro`, `signup`, `onboarding`, `paywalls`, `ab-testing`).
- **Verification Gate:**
  - `bun test test/company-gtm-skills-catalog.test.ts`

### Phase 3.3: Copywriter & Creative Skill Packs (`copywriter` & `creative`)
- **Target Files:**
  - `crbn/backend/src/company/skills-catalog/copywriter.ts`
  - `crbn/backend/src/company/skills-catalog/creative.ts`
  - `crbn/backend/test/company-gtm-skills-catalog.test.ts`
- **Exact Change:**
  - Package 3 multi-file skills for `copywriter`:
    1. `conversion-and-social-copy` (`copywriting`, `copy-editing`, 8-channel `social`, Product Hunt/HN `launch` kits, zero-slop rules).
    2. `lifecycle-email-sequences` (`emails` + `goose-skills` 12-business-type `flow-library.md` & 14-point `copy-craft.md` checklist).
    3. `ad-creative-and-policy-gate` (`ad-creative` + `goose-skills` `ad-policy-check` for Meta personal attributes, TikTok AIGC/music, Google PMax caps, LinkedIn citations, and FTC `disclosure.md`).
  - Package 2 multi-file skills for `creative`:
    1. `story-video-director` (enhanced with hook-to-proof pacing & keyframe visual critique).
    2. `static-ad-and-carousel-craft` (concept-board diversity, `4:5` / `9:16` / `16:9` typography hierarchy, `PRODUCT_TRUTH` brand-token fidelity, wired to `crbn_demo` & `crbn_media`).
- **Verification Gate:**
  - `bun test test/company-gtm-skills-catalog.test.ts`

### Phase 3.4: Sales Skill Pack + Role Wiring in `templates.ts` (`growth`, `copywriter`, `creative`, `sales`, `product` GTM)
- **Target Files:**
  - `crbn/backend/src/company/skills-catalog/sales.ts`
  - `crbn/backend/src/company/company-skills.ts` & `templates.ts`
  - `crbn/backend/test/company-media-ai-story.test.ts` & `crbn/backend/test/company-gtm-skills-catalog.test.ts`
- **Exact Change:**
  - Package 2 multi-file skills for `sales`:
    1. `icp-prospecting-and-battlecards` (`prospecting`, `sales-enablement`, `competitors` battlecards, 100-point Account/Persona/Tech/Timing fit scoring, wired to `crbn_leads` & `crbn_research`).
    2. `outbound-sequences-and-compliance` (`cold-email`, `revops`, plain-text 50–90w Touch 1 rules, objection handling, and `goose-skills` CAN-SPAM / GDPR Art. 14 / PECR / CASL `handoff-and-compliance.md`).
  - Attach GTM `defaultSkills` and concise skill-routing `instructionsPrompt` definitions to `growth`, `copywriter`, `creative`, `sales`, and `product` (market-context foundation; PRD skill arrives in Task 4).
  - Update `company-media-ai-story.test.ts` to assert validated `defaultSkills` across GTM agents and verify `companyService.getAgentSpec()` resolves multi-file `files[]` end-to-end.
- **Verification Gate:**
  - `bun test test/company-gtm-skills-catalog.test.ts test/company-skills-validation.test.ts test/company-media-ai-story.test.ts test/company-service.test.ts`

---

## 8. Task 4 Detailed Phase Breakdown — COMPLETED & VERIFIED

All 4 phases of **Task 4** were implemented and verified (`37/37` passed with `656` assertions across `7` test suites in `crbn/backend`). **10 out of 10 (`100%`)** Agenta baseline agents now carry validated multi-file `SKILL.md` + `references/*.md` packages with `0` stub roles remaining.

### Phase 4.1: Chief of Staff & Product Strategy / PRD Skill Packs (`ops` & `product`)
- **Target Files:**
  - `crbn/backend/src/company/skills-catalog/ops.ts`
  - `crbn/backend/src/company/skills-catalog/product.ts`
  - `crbn/backend/test/company-dept-skills-catalog.test.ts`
- **Exact Change:**
  - Build `OPS_AGENT_SKILLS`: `chief-of-staff-orchestration` (`references/okr-and-dag-sequencing.md`: situational briefing, cross-department dependency DAGs, parallel subagent delegation, budget reallocation Yellow/Red gates, `hq.json` executive synthesis) + `write-founder-report` + `run-memory`.
  - Build `PRODUCT_AGENT_SKILLS`: `prd-and-roadmap-spec` (`references/prd-template-and-rice.md`: cited VoC synthesis, RICE/confidence-effort scoring, implementation-ready PRD schema with API/DB delta, empty/loading/error UI states, telemetry events, acceptance criteria, and 1-click `engineering` handoff) + `customer-voc-and-pricing` (adapted from `marketingskills` `customer-research`, `pricing`, and `onboarding`) + `PRODUCT_GTM_SKILLS`.
- **Verification Gate:**
  - `bun test test/company-dept-skills-catalog.test.ts`

### Phase 4.2: QA/Security & Release Manager Skill Packs (`qa` & `changelog`)
- **Target Files:**
  - `crbn/backend/src/company/skills-catalog/engineering-specialists.ts`
  - `crbn/backend/test/company-dept-skills-catalog.test.ts`
- **Exact Change:**
  - Build `QA_AGENT_SKILLS`: `code-security-and-preview-audit` (`references/owasp-and-diff-checklist.md`: single-pass git diff correctness + OWASP Top 10 / auth / RBAC / secret-leak / SQLi / XSS / SSRF audit + live `crbn_demo(op: "inspect")` DOM/console/visual check + deterministic `bug_reproduction` schema).
  - Build `CHANGELOG_AGENT_SKILLS`: `release-notes-and-docs-sync` (`references/changelog-and-semver-rubric.md`: `crbn_release` watermark diffing, SemVer classification, customer-facing `New Features` / `Improvements` / `Fixes` vs internal noise filtering, `README.md`/`docs/` drift detection, and `publish_release` Red-Gate staging).
- **Verification Gate:**
  - `bun test test/company-dept-skills-catalog.test.ts`

### Phase 4.3: Support & Finance / Legal Ops Skill Packs (`support` & `finance`)
- **Target Files:**
  - `crbn/backend/src/company/skills-catalog/support-finance.ts`
  - `crbn/backend/test/company-dept-skills-catalog.test.ts`
- **Exact Change:**
  - Build `SUPPORT_AGENT_SKILLS`: `code-grounded-triage` (`references/bug-repro-and-escalation.md`: `src/` + `PRODUCT_TRUTH.json` root-cause diagnosis, reproducible bug escalation to `engineering`, doc-gap routing to `changelog`) + `churn-and-cancellation-save` (adapted from `marketingskills` `churn-prevention`: cancel-reason routing, pause/downgrade/fix-first before discount).
  - Build `FINANCE_AGENT_SKILLS`: `unit-economics-and-revops` (`references/saas-margins-and-dunning.md`: Stripe MRR/ARR/churn, `spend_ledger` per-customer LLM/media/cloud margin calculator, failed-payment dunning) + `codebase-legal-and-privacy-audit` (`references/subprocessor-and-terms-checklist.md`: `package.json` + route-level subprocessor, `Terms of Service`, and `Privacy Policy` audit) + `write-founder-report`.
- **Verification Gate:**
  - `bun test test/company-dept-skills-catalog.test.ts`

### Phase 4.4: Wire All 6 Remaining Agents in `templates.ts` & Verify 100% Roster Coverage
- **Target Files:**
  - `crbn/backend/src/company/company-skills.ts` & `templates.ts`
  - `crbn/backend/test/company-dept-skills-catalog.test.ts`
- **Exact Change:**
  - Attach `OPS_AGENT_SKILLS`, `PRODUCT_AGENT_SKILLS`, `QA_AGENT_SKILLS`, `CHANGELOG_AGENT_SKILLS`, `SUPPORT_AGENT_SKILLS`, and `FINANCE_AGENT_SKILLS` + crisp skill-routing `instructionsPrompt` updates in `BASELINE_COMPANY_AGENTS` (preserving existing `changelog` and `creative` prompt contract invariants).
  - Assert that **every single agent (`10/10`)** in `BASELINE_COMPANY_AGENTS` has non-empty, `lintSkillPack`-validated multi-file skills.
- **Verification Gate:**
  - `bun test test/company-dept-skills-catalog.test.ts test/company-gtm-skills-catalog.test.ts test/company-agent-changelog.test.ts test/company-agent-creative.test.ts test/company-service.test.ts test/company-dashboards.test.ts`

---

## 9. Task 5 Detailed Phase Breakdown — COMPLETED & VERIFIED

All 3 phases of **Task 5** were implemented and verified (`32/32` passed with `453` assertions across `8` test suites in `crbn/backend`).

### Phase 5.1: Build Unified `ArtifactOutputValidator` & `REM` `[E#]` Teardown Validator
- **Target Files:**
  - `crbn/backend/src/company/artifact-validator.ts`
  - `crbn/backend/test/company-artifact-validator.test.ts`
- **Exact Change:**
  - Implement `validateCompetitorTeardownMarkdown(markdown, bundle)` checking: all `[E#]` citations resolve against `bundle.evidence`, required sections exist, `TL;DR` bullets and `Steal this playbook` steps cite `[E#]`, zero invented `$` ad-spend figures, and `Unknowns` reported when `bundle.unknowns.length > 0`.
  - Implement `validateCompanyDeliverable(params)` combining:
    1. **Product Truth & Stage Gate** (`validateAgainstProductTruth`: blocks shipped/live claims on `idea_only` projects and unverified subscription prices absent from `PRODUCT_TRUTH.json` on customer-facing copy/campaigns).
    2. **Anti-Slop, AI-Tells & Plumbing Leak Gate** (`BANNED_SLOP_PHRASES`, contrast-reveal AI tells `"It's not just X, it's Y"`, and leaked raw workflow UUIDs in customer/founder prose).
    3. **Evidence & Citation Gate** (resolves `[E#]` citations against saved project `EvidenceBundle` runs and rejects dangling `[E99]` IDs or invented competitor `$` ad spend).
- **Verification Gate:**
  - `bun test test/company-artifact-validator.test.ts`

### Phase 5.2: Wire In-Turn Validation Into `proxyBlackboardRequest` & `CompanyDomainToolDispatcher`
- **Target Files:**
  - `crbn/backend/src/company/company-service.ts` (`proxyBlackboardRequest` on `POST /artifacts` & `POST /approvals`)
  - `crbn/backend/src/company/company-tools-dispatcher.ts`
  - `crbn/backend/test/company-artifact-validator.test.ts`
- **Exact Change:**
  - Validate both inline payload fields (`title`, `summary`, `body`, `text`, `headlines[]`, `primary_texts[]`) and workspace files referenced via `markdown_path` / `file_path` under `company/artifacts/` on `artifact_create` and external `approval_request` actions (`publish_post`, `send_campaign`, `launch_ad_campaign`, `publish_content`).
  - Return HTTP `422` / structured tool error with exact violation messages so the calling agent fixes the draft within the same turn, while keeping structural system artifacts (`git_milestone`, `live_url`, `bug_reproduction`, `release_notes`) unobstructed.
- **Verification Gate:**
  - `bun test test/company-artifact-validator.test.ts test/company-service.test.ts`

### Phase 5.3: Full Regression Verification Across Existing Blackboard & Slice Suites
- **Target Files:**
  - `crbn/backend/test/company-*.test.ts`
- **Exact Change:**
  - Verify zero false-positive rejections on valid artifacts and approvals across all existing company work-package and slice tests.
- **Verification Gate:**
  - `bun test test/company-artifact-validator.test.ts test/company-agent-changelog.test.ts test/company-agent-creative.test.ts test/company-wp5.test.ts test/company-wp6.test.ts test/company-slice1-native-tools.test.ts`

---

## 10. Task 6 Detailed Phase Breakdown — COMPLETED & VERIFIED

All 3 phases of **Task 6** were implemented and verified (`50/50` passed across `12` test suites in `crbn/backend`).

### Phase 6.1: Media Engine Quality Gates (`loudnorm`, Black/Frozen-Frame QC & Offline Local Font Fallback)
- **Target Files:**
  - `crbn/backend/src/company/media-engine.ts`
  - `crbn/backend/test/company-media-qc-gates.test.ts`
- **Exact Change:**
  - **Audio Loudness Normalization (`-14 LUFS`, `-1 dBTP`):** Apply FFmpeg `loudnorm=I=-14:TP=-1.0:LRA=11` on mixed demo/story voiceover + music audio tracks so exported MP4s never clip or whisper.
  - **Black / Blank / Frozen Video QC Gate (`inspectRenderedVideoQuality`):** Inspect rendered MP4 outputs via FFmpeg `blackdetect=d=0.5:pic_th=0.98` + non-zero stream duration/byte validation; reject broken/blank renders with actionable diagnostics before publishing to Blackboard.
  - **Offline Bundled Font Fallback & Font-Ready Wait:** Embed local Geist `.woff2` (`frontend/public/fonts/`) fallback `@font-face` rules when offline or when Google Fonts is unreachable, and ensure HTML-to-PNG/PDF rendering waits for `document.fonts.ready` before screenshot capture.
- **Verification Gate:**
  - `bun test test/company-media-qc-gates.test.ts test/company-media-ai-story.test.ts test/company-slice2-media-jobs.test.ts`

### Phase 6.2: Wire All Unwired `emitCompanyEvent` Topics Across Blackboard & Ads Guard
- **Target Files:**
  - `crbn/backend/src/company/ads-guard.ts`
  - `crbn/backend/src/company/company-service.ts`
  - `crbn/backend/test/company-task6-events-checkout.test.ts`
- **Exact Change:**
  - Wire the 6 unwired `CompanyEventTopic` producers:
    1. `ad.kill_switch_triggered` in `evaluateAdKillSwitch()` (`ads-guard.ts`) whenever active variants are auto-paused.
    2. `spec.approved` when a `prd` / `spec` artifact is published or approved.
    3. `bug.confirmed` when a `bug_reproduction` artifact is published.
    4. `release_notes.published` when a `release_notes` artifact is published.
    5. `campaign.assets_ready` when `demo_video`, `carousel_deck`, `social_graphic`, or `ad_creative` artifacts are published.
    6. `warm_threads.detected` when a `social_intel_report` / `research` artifact records high-intent buyer threads.
- **Verification Gate:**
  - `bun test test/company-task6-events-checkout.test.ts test/company-wp5.test.ts test/company-wp8.test.ts`

### Phase 6.3: Atomic Task Execution Checkout Lock (`409 Conflict`) & Opt-In `autoTrigger` Enforcement
- **Target Files:**
  - `crbn/backend/src/company/company-service.ts`
  - `crbn/backend/test/company-task6-events-checkout.test.ts`
- **Exact Change:**
  - **Opt-In Auto-Wakeup (`Locked Architectural Decision #5`):** Enforce `autoTrigger` / `autoTriggerAgents` opt-in semantics (`OFF` by default unless explicitly enabled on the company workspace, while keeping explicit Founder approval continuations active).
  - **Atomic Execution Checkout Lock (`POST /tasks/:id/checkout` + Dispatch Guard):** Add `acquireTaskExecutionCheckout(projectId, taskId, holderRunId, ttlMs)` + `releaseTaskExecutionCheckout(...)` and expose `POST /tasks/:id/checkout` / `POST /tasks/:id/release` in `proxyBlackboardRequest`, returning HTTP `409 Conflict` (`task_already_checked_out`) when two concurrent runs try to claim the same task.
- **Verification Gate:**
  - `bun test test/company-task6-events-checkout.test.ts test/company-service.test.ts test/company-agent-changelog.test.ts test/company-agent-creative.test.ts test/company-wp2.test.ts test/company-wp5.test.ts test/company-wp6.test.ts test/company-wp8.test.ts`

---

## 11. Task 7 Detailed Phase Breakdown — COMPLETED & VERIFIED

All 3 phases of **Task 7** (and all **7 Tasks** of the Agent System Upgrade Roadmap) are implemented and verified (`6/6` passed in `agenta/services/runner` + `97/97` passed with `1,338` assertions across `26` suites in `crbn/backend`).

### Phase 7.1: Build End-to-End 11-Agent Lifecycle Eval Suite (`idea_only` -> `building` -> `live`)
- **Target Files:**
  - `crbn/backend/test/company-evals-full-system.test.ts`
- **Exact Change:**
  - Exercise realistic cross-department workflows across all **11 roles** (`ops`, `product`, `engineering`, `qa`, `changelog`, `growth`, `copywriter`, `creative`, `sales`, `support`, `finance`) and all **3 lifecycle stages** (`idea_only`, `building`, `live`):
    1. `idea_only`: `growth` runs `crbn_research(source='teardown')` -> `product` publishes `prd` (`spec.approved` -> `ops` + `engineering`) -> `copywriter` blocked from claiming `"now live"` and passes with waitlist framing.
    2. `building`: `engineering` ships milestone commit -> `support` publishes `bug_reproduction` (`bug.confirmed` -> `engineering`) -> `changelog` cuts SemVer `release_notes` (`release_notes.published` -> `copywriter` + `growth`).
    3. `live`: `creative` produces validated media (`campaign.assets_ready`) -> `sales` enriches leads & drafts compliant cold outreach -> `finance` audits AI unit economics & enforces `80%` / `100%` daily spend circuit breaker + `409 Conflict` atomic task checkout.
- **Verification Gate:**
  - `bun test test/company-evals-full-system.test.ts`

### Phase 7.2: Sync `docs/autonomous-company-architecture.md` With Implemented System
- **Target Files:**
  - `crbn/docs/autonomous-company-architecture.md`
- **Exact Change:**
  - Document the implemented `crbn-workspace-bridge` skill-scoped snapshot & async `crbn_research` job bridge, `crbn/backend/src/company/rem/*` competitor intelligence engine, `skills-catalog/*` 10-agent multi-file `WireSkill` packages, `artifact-validator.ts` (`[E#]` + anti-slop + `PRODUCT_TRUTH` stage/pricing gates), `media-engine.ts` (`-14 LUFS` `loudnorm`, `blackdetect` QC, bundled `.woff2` fallback), and atomic `409` task checkout locks.
- **Verification Gate:**
  - Verify zero drift between `docs/autonomous-company-architecture.md` and live files/exports.

### Phase 7.3: Full Dual-Repository Regression Gate (`crbn/backend` + `agenta/services/runner`)
- **Target Files:**
  - `crbn/backend/test/company-*.test.ts`
  - `agenta/services/runner/tests/unit/crbn-workspace-bridge.test.ts`
- **Exact Change:**
  - Run the complete unit and integration verification suites across both `crbn/backend` and `agenta/services/runner` and fix any remaining edge case if found.
- **Verification Gate:**
  - `npx vitest run tests/unit/crbn-workspace-bridge.test.ts` (in `agenta/services/runner`) + full `bun test` company suite (in `crbn/backend`).
