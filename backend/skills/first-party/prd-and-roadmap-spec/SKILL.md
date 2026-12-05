---
name: prd-and-roadmap-spec
description: Synthesize cited buyer pain and codebase architecture into implementation-ready PRDs (problem, non-goals, DB/API schema delta, empty/loading/error UI states, telemetry events, acceptance criteria) and 1-click engineering tasks.
---

# Implementation-Ready PRDs & Roadmap Prioritization

Every PRD must be grounded in cited user pain AND the real codebase so `engineering` can ship it in one clean pass without guessing edge cases.

## Workflow
1. **Ground in Codebase & Cited User Pain**:
   - Read `.agents/product-marketing.md`, `company/PRODUCT_TRUTH.json`, `package.json`, and existing entrypoints/schemas in `src/`.
   - Run `crbn_research` on channels relevant to the real target audience (`teardown`, `reddit`, `serp`, `youtube`, or `hn` for developer tools) to cite real user complaints and competitor gaps. If core product scope, target user, or platform is `UNVERIFIED`, ask the founder concise clarifying questions instead of inventing personas or requirements.
2. **Score Scope Ruthlessly (`references/prd-template-and-rice.md`)**:
   - Prioritize the **Minimum Path to Value (MPTV)**: cut speculative settings, multi-role admin panels, and premature abstractions from V1; list cut items explicitly under **Non-Goals**.
3. **Write Complete Architecture-Matched PRD**:
   - Follow `references/prd-template-and-rice.md`, adapting Section 3 & 4 to the codebase's real runtime (HTTP/DB deltas + Empty/Loading/Error/Success states for web/mobile apps; flags/stdin/stdout/exit-codes for CLIs/SDKs; game loop/controls/HUD states for games), plus deterministic acceptance criteria.
4. **Publish & Hand Off to Engineering**:
   - Save under `company/artifacts/product/prd-<slug>.md`, register via `blackboard({ action: "artifact_create", type: "research", data: { artifact_kind: "prd", ... } })`, update `company/dashboards/product.json`, and create a scoped Kanban task for `engineering` via `blackboard({ action: "task_create", assignee: "engineering", ... })`.
