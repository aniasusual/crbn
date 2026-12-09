# Cross-Department DAG Patterns & Governance Matrix

## 1. Canonical Cross-Department Dependency Chains
- **New Feature Ship-to-Market DAG**:
  1. `product` writes cited PRD -> 2. `engineering` implements routes/tests -> 3. `qa` runs diff + security + live preview audit -> 4. `changelog` cuts release notes -> 5. `creative` + `copywriter` produce launch video/kit -> 6. Founder `Red-Gate` sign-off.
- **Paid Acquisition Launch DAG**:
  1. `growth` runs competitor teardown + allowable CAC math -> 2. `engineering` wires conversion destination & pixel/attribution (matched to web, mobile, or storefront funnel) -> 3. `creative` + `copywriter` build verified creative pack -> 4. `growth` stages draft campaign + kill-switch -> 5. Founder `Red-Gate` approval.
- **Customer Escalation DAG**:
  1. `support` verifies root cause in `src/` -> 2. Publishes `bug_reproduction` artifact -> 3. `engineering` patches + tests -> 4. `qa` verifies -> 5. `support` closes loop with user.

## 2. Executive KPI Scorecard (`company/dashboards/hq.json`)
Keep KPI values `<= 16` chars, strictly factual (never invented estimates), and source-labeled:
- **Stage**: `Idea` / `Building` / `Live`
- **North Star**: Verified primary metric matched to product model (or `Unconnected` until telemetry is wired)
- **Daily Burn**: Verified `spend_ledger` total (`AI`, `Media`, `Ads`)
- **Open Red Gates**: Pending founder approvals requiring 1-click sign-off
