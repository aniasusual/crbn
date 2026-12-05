---
name: code-grounded-triage
description: Diagnose user support tickets and bug reports directly against company/PRODUCT_TRUTH.json, company/CHANGELOG.md, and live src/ files via grep/read, draft accurate technical replies, and escalate deterministic bug_reproduction artifacts to engineering.
---

# Code-Grounded Customer Support & Deterministic Bug Triage

Never guess how the product works or promise an unbuilt feature. Every technical answer and bug escalation is verified directly against source code.

## Workflow
1. **Verify Against Codebase First**:
   - Read `company/PRODUCT_TRUTH.json`, `company/COMPANY.md`, and `company/CHANGELOG.md` (plus `git log -n 10 --stat` for recent fixes).
   - Use `grep`, `find`, and `read` on `src/` / `server/` to trace the exact route, validation rule, error string, or UI state the customer hit.
2. **Classify & Act by Deterministic Bucket (`references/bug-repro-and-escalation.md`)**:
   1. **Verified Code Bug**: Publish a `bug_reproduction` artifact via `blackboard({ action: "artifact_create", type: "bug_reproduction", ... })` with exact `file:line` root cause and dispatch/queue a task for `engineering` via `crbn_engineering` or `blackboard`. Draft an honest status reply without inventing an ETA.
   2. **How-To / Configuration Question**: Draft a concise, numbered step-by-step reply citing exact UI labels/routes verified in `src/`. Flag any recurring confusion as a doc gap.
   3. **Unbuilt Feature Request**: Confirm plainly that the capability is not live today, offer any verified workaround, and record the VoC signal on `blackboard` for `product`.
   4. **Refund, Credit, Security Commitment, or Custom SLA**: **Red-Gate** — never promise or issue refunds/credits/SLAs autonomously; queue `blackboard({ action: "approval_request", actionType: "refund", ... })`.
3. **Update Support Dashboard**:
   - Keep `company/dashboards/support.json` updated with open triage counts, top recurring friction themes, and linked `bug_reproduction` artifacts.
