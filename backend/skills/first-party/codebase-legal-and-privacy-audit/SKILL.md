---
name: codebase-legal-and-privacy-audit
description: Scan package.json, .env.example, and API routes to build an accurate third-party subprocessor inventory and draft codebase-grounded Terms of Service, Privacy Policy, and data-handling redlines.
---

# Codebase-Grounded Privacy, Subprocessor & Terms Audit

Legal and privacy drafts must match what the application's code **actually collects, stores, and sends to third parties** — never generic copy-pasted boilerplate that omits real SDKs.

## Workflow
1. **Scan Dependencies, Env Vars & Data Flows**:
   - Read `package.json`, `.env.example`, database schemas, auth/cookie handlers, and outbound `fetch`/SDK calls in `src/` and `server/`.
   - Build a verified **Subprocessor & Data-Flow Inventory** (`references/subprocessor-and-terms-checklist.md`): every LLM provider, analytics SDK, payment processor, email sender, auth provider, and storage bucket actually present in code.
2. **Confirm Missing Business Facts & Audit Code-vs-Policy Gaps**:
   - Label all outputs clearly as **operational compliance drafts for founder/counsel review** (not formal legal representation).
   - Ask the founder for legal entity name, governing jurisdiction, contact email/address, refund/return terms, and any domain-specific regulations (e.g., HIPAA/clinical, COPPA, physical goods) if absent from the workspace — never insert fake company addresses or invented refund policies.
   - Flag concrete code-vs-policy mismatches (e.g. analytics firing before consent, missing account/data deletion route, undisclosed third-party AI/API subprocessor, or recurring billing without clear cancellation disclosure).
3. **Save & Red-Gate Public Legal Changes**:
   - Save drafts/audits under `company/artifacts/finance/`, publish via `blackboard`, file `engineering` tasks for missing technical privacy controls (e.g. delete-account route), and queue `approval_request(actionType: "legal_commitment")` before publishing legal pages live.
