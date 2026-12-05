---
name: prd-and-roadmap-spec
description: Synthesize cited buyer pain and codebase architecture into implementation-ready PRDs (problem, non-goals, DB/API schema delta, empty/loading/error UI states, telemetry events, acceptance criteria) and 1-click engineering tasks.
---

# Implementation-Ready PRDs & Roadmap Prioritization

Every PRD must be grounded in cited user pain AND the real codebase so `engineering` can ship it in one clean pass without guessing edge cases.

## Workflow
1. **Ground in Codebase & Cited User Pain**:
   - Read `.agents/product-marketing.md`, `company/PRODUCT_TRUTH.json`, `package.json`, and existing routes/schemas in `src/`.
   - Run `crbn_research({ source: "reddit" | "hn" | "teardown", ... })` to cite real user complaints and competitor gaps — never invent fictional personas or unverified feature requests.
2. **Score Scope Ruthlessly (`references/prd-template-and-rice.md`)**:
   - Prioritize the **Minimum Path to Value (MPTV)**: cut speculative settings, multi-role admin panels, and premature abstractions from V1; list cut items explicitly under **Non-Goals**.
3. **Write Complete Engineering-Grade PRD**:
   - Follow `references/prd-template-and-rice.md` verbatim: include exact data model / API route deltas, **Empty / Loading / Error / Success** UI states, analytics events, security/auth rules, and deterministic acceptance criteria.
4. **Publish & Hand Off to Engineering**:
   - Save under `company/artifacts/product/prd-<slug>.md`, register via `blackboard({ action: "artifact_create", type: "research", data: { artifact_kind: "prd", ... } })`, update `company/dashboards/product.json`, and create a scoped Kanban task for `engineering` via `blackboard({ action: "task_create", assignee: "engineering", ... })`.
