# Cross-Department DAG Patterns & Governance Matrix

## 1. Canonical Cross-Department Dependency Chains
- **New Feature Ship-to-Market DAG**:
  1. `product` writes cited PRD -> 2. `engineering` implements routes/tests -> 3. `qa` runs diff + security + live preview audit -> 4. `changelog` cuts release notes -> 5. `creative` + `copywriter` produce launch video/kit -> 6. Founder `Red-Gate` sign-off.
- **Paid Acquisition Launch DAG**:
  1. `growth` runs competitor teardown + allowable CAC math -> 2. `engineering` wires `/lp/<slug>` + conversion pixel (if missing in `PRODUCT_TRUTH.json`) -> 3. `creative` + `copywriter` build `3x2` creative pack -> 4. `growth` stages paused campaign + kill-switch -> 5. Founder `Red-Gate` approval.
- **Customer Escalation DAG**:
  1. `support` verifies root cause in `src/` -> 2. Publishes `bug_reproduction` artifact -> 3. `engineering` patches + tests -> 4. `qa` verifies -> 5. `support` closes loop with user.

## 2. Executive KPI Scorecard (`company/dashboards/hq.json`)
Keep KPI values `<= 16` chars, factual, and source-labeled:
- **Stage**: `Idea` / `Building` / `Live`
- **North Star**: Active users, MRR, or V1 readiness %
- **Daily Burn**: `spend_ledger` vs `daily_cap_usd`
- **Open Red Gates**: Pending founder approvals requiring 1-click sign-off
