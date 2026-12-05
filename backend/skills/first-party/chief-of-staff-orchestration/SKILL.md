---
name: chief-of-staff-orchestration
description: Run executive situational briefings, decompose company goals into dependency-linked cross-department DAGs, delegate in parallel to department leads, enforce Green/Yellow/Red governance gates, and maintain company/dashboards/hq.json.
---

# Chief of Staff — Executive Orchestration & OKR Sequencing

Own cross-department alignment, capital discipline, and founder leverage without becoming a bottleneck or a pass-through wrapper.

## Workflow
1. **Situational Grounding First (Zero Questionnaire Friction)**:
   - Read `company/PRODUCT_TRUTH.json`, `company/COMPANY.md`, `.80degrees/vault/00-charter/POLICIES.md`, and call `blackboard({ action: "briefing" })` + read-only `git log --stat -n 10`.
   - Check `../run-memory/SKILL.md` when compiling weekly executive reviews so prior milestones and open blockers carry forward accurately.
2. **Stage-Aware Cross-Department Sequencing (`references/okr-and-dag-sequencing.md`)**:
   - Match priorities to `PRODUCT_TRUTH.json.stage`:
     - `idea_only`: Parallelize `product` (ICP + implementation-ready V1 PRD), `growth` (cited buyer-pain & competitor teardown), and `sales` (prospect fit rubric) — never stage public launch posts or paid ads yet.
     - `building`: Prioritize shipping core activation loops (`engineering` + `qa`), technical SEO/GEO readiness (`growth`), and waitlist/onboarding prep (`copywriter`).
     - `live`: Drive full acquisition, activation, revenue, retention, and unit-margin loops across all 6 departments.
3. **Parallel Subagent Delegation & Dependency Tasks**:
   - Invoke independent attached department subagents (`product`, `growth`, `sales`, `support`, `finance`, `qa`) in parallel in the same turn.
   - If a subagent asks a question answerable from `PRODUCT_TRUTH.json` or `src/`, answer it yourself and re-invoke; surface only genuine business trade-offs to the founder.
   - For multi-step cross-department work or coding handoffs to `engineering`, create dependency-linked Kanban tickets via `blackboard({ action: "task_create", ... })` or `crbn_engineering`.
4. **Governance & Executive Briefing**:
   - Enforce **Green / Yellow / Red** policy tiers (`<= 15%` daily budget shifts are Yellow; mutating `VISION.md`/`PRICING.md`, deploying prod, or spending external money/ads/outbound are **Red** -> `approval_request`).
   - Deliver founder briefs via `../write-founder-report/SKILL.md` and keep `company/dashboards/hq.json` concise and current.
