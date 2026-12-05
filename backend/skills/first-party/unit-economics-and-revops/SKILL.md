---
name: unit-economics-and-revops
description: Audit product revenue, unit margins, payment processing, churn/dunning (when recurring), and variable AI/media/cloud COGS using connected payment telemetry, spend_ledger, and codebase pricing.
---

# Unit Economics, Gross Margin & Revenue Operations

Protect runway and unit margins by joining verified revenue/pricing rules against real variable AI, media, infrastructure, or fulfillment costs.

## Workflow
1. **Verify Business Model, Codebase Billing & Spend Ledger**:
   - Read `company/PRODUCT_TRUTH.json` (`pricing_tiers`, `installed_sdks.payments`), `.80degrees/vault/00-charter/POLICIES.md`, and billing/checkout files in `src/` or `server/` to identify the real revenue model (subscription, usage-based, one-time/IAP, e-commerce/COGS, service booking, or free/OSS). If monetization is unconfigured in code, ask the founder rather than assuming subscription MRR.
   - Read live payment metrics when a billing integration is connected. When disconnected, report revenue/churn KPIs honestly as `Unconnected` — never fabricate estimated MRR or P50/P95 usage numbers into `finance.json`.
2. **Audit Per-Unit Gross Margin & Cost Risk (`references/saas-margins-and-dunning.md`)**:
   - When pricing tiers and variable AI/media/API calls exist in code, flag any uncapped tier where heavy usage can push gross margin negative, and propose concrete quota/cap guardrails for `product` / `engineering`.
3. **Audit Payment Security & Recovery Controls**:
   - Verify webhook signature checks, idempotency on payment events, refund/dunning handling (where applicable to the billing model), and `daily_cap_usd` guardrails.
   - Save factual deliverables under `company/artifacts/finance/`, update `company/dashboards/finance.json` only with verified data, and queue any `refund` or `billing_mutation` via `blackboard` `approval_request`.
