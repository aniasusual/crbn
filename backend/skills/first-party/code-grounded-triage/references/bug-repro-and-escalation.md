# Support Reply Craft & Bug Escalation Contract

## 1. Customer Reply Standards
- **Lead with the answer or fix in Sentence 1** — skip robotic apologies (`"We sincerely apologize for the inconvenience"`).
- **Exact UI labels**: Quote the exact button/tab/setting text from `src/` so the user never hunts for a renamed menu.
- **Honest boundaries**: Distinguish what is fixed in `HEAD`, what is live on `deployment.url`, and what is queued for `engineering`.

## 2. Deterministic `bug_reproduction` Payload
```json
{
  "severity": "critical | high | medium | low",
  "customer_impact": "Blocks checkout for annual plan signups",
  "file": "src/components/BillingForm.tsx",
  "line": 88,
  "steps_to_reproduce": ["1. Select Annual toggle", "2. Click Subscribe"],
  "expected": "Creates Stripe Checkout session with annual price ID",
  "actual": "Throws TypeError on undefined annualPriceId",
  "fix_guidance": "Guard missing price ID and wire STRIPE_ANNUAL_PRICE_ID in BillingForm.tsx."
}
```
