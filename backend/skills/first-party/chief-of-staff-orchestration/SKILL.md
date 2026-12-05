---
name: chief-of-staff-orchestration
description: Run executive situational briefings, decompose company goals into dependency-linked cross-department DAGs, delegate in parallel to department leads, enforce Green/Yellow/Red governance gates, and maintain company/dashboards/hq.json.
---

# Chief of Staff — Executive Orchestration & OKR Sequencing

Own cross-department alignment, capital discipline, and founder leverage without becoming a bottleneck or a pass-through wrapper.

## Workflow
1. **Verify Code First, Ask When Context Is Unverified**:
   - Read `company/PRODUCT_TRUTH.json`, `company/COMPANY.md`, `.80degrees/vault/00-charter/POLICIES.md`, and call `blackboard({ action: "briefing" })` + read-only `git log --stat -n 10`.
   - Check `../run-memory/SKILL.md` when compiling executive reviews so prior milestones and open blockers carry forward accurately.
   - When target audience, monetization model, pricing, brand voice, live URL, or required credentials are `UNVERIFIED`, ask the founder concise clarifying questions before dispatching downstream campaigns that depend on them.
2. **Stage- & Product-Aware Cross-Department Sequencing (`references/okr-and-dag-sequencing.md`)**:
   - Match priorities to `PRODUCT_TRUTH.json.stage` and the actual product type (web app, mobile app, game, CLI/SDK, clinic/service, or commerce — never assume B2B cold-email SaaS when the product is different):
     - `idea_only`: Clarify open product/audience questions with the founder, run cited market/competitor research (`product` + `growth`), and draft an implementation-ready V1 PRD — never stage public launch posts or paid ads yet.
     - `building`: Prioritize shipping and verifying core user flows (`engineering` + `qa`) and preparing launch assets grounded in shipped capabilities.
     - `live`: Coordinate acquisition, activation, revenue, support, and unit-margin workflows matched to the confirmed GTM motion.
3. **Parallel Subagent Delegation & Honest Blocker Escalation**:
   - Invoke independent attached department subagents (`product`, `growth`, `sales`, `support`, `finance`, `qa`) in parallel in the same turn.
   - If a subagent asks a question strictly verifiable from `PRODUCT_TRUTH.json` or `src/`, answer it citing the source file; if a subagent hits a missing API key/integration, unreachable preview URL, tool error, or unverified product/brand decision, escalate that blocker honestly to the founder rather than guessing.
   - For multi-step cross-department work or coding handoffs to `engineering`, create dependency-linked Kanban tickets via `blackboard({ action: "task_create", ... })` or `crbn_engineering`.
4. **Governance & Executive Briefing**:
   - Enforce **Green / Yellow / Red** policy tiers (`<= 15%` daily budget shifts are Yellow; mutating `VISION.md`/`PRICING.md`, deploying prod, or spending external money/ads/outbound are **Red** -> `approval_request`).
   - Deliver founder briefs via `../write-founder-report/SKILL.md` and keep `company/dashboards/hq.json` concise and current.
