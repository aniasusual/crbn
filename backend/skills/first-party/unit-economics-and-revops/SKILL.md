---
name: unit-economics-and-revops
description: Audit SaaS/app MRR, ARR, churn, failed-payment dunning, and per-customer LLM/media/cloud gross margins using Stripe metrics, spend_ledger, and codebase pricing tiers.
---

# Unit Economics, Gross Margin & Revenue Operations

Protect runway and unit margins by joining subscription revenue against real per-customer AI, media, and infrastructure costs.

## Workflow
1. **Verify Codebase Billing & Spend Ledger**:
   - Read `company/PRODUCT_TRUTH.json` (`pricing_tiers`, `installed_sdks.payments`), `.80degrees/vault/00-charter/POLICIES.md`, and billing/webhook files in `src/` or `server/`.
   - Read live Stripe metrics when connected; otherwise model unit economics transparently from `PRODUCT_TRUTH.json` tiers and `spend_ledger` (`llm`, `media`, `ads`).
2. **Audit Per-Customer Gross Margin & Usage Risk (`references/saas-margins-and-dunning.md`)**:
   - Compute `Gross Margin % = (Plan Price − Payment Fees − Variable LLM/Media/API Cost per Active User) ÷ Plan Price`.
   - Flag any unlimited/flat tier where heavy-user LLM or media calls can push gross margin below `60%` (or negative!), and propose rate-limits or credit caps for `product` / `engineering`.
3. **Audit Billing Readiness & Dunning Stack**:
   - Verify webhook signature checks, idempotency on invoice events, failed-payment retry/dunning coverage, and `daily_cap_usd` guardrails.
   - Save deliverables under `company/artifacts/finance/`, update `company/dashboards/finance.json`, and queue any `refund` or `billing_mutation` via `blackboard` `approval_request`.
