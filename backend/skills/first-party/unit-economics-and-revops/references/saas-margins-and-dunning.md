# Unit Margin, COGS & Payment Operations Checklist

## 1. Unit Gross Margin & Cost Guardrails
- **Payment / Platform Fees**: Match to the actual processor in code (e.g., card processing ~`2.9% + $0.30`, App Store / Google Play `15–30%`, or marketplace/payout fees).
- **Variable COGS**: Measure real model token rates, TTS/image/video renders, third-party API credits, or fulfillment costs invoked per transaction/user flow in `src/`. Do not invent hypothetical user cohorts; ask the founder if expected usage volume is needed.
- **Uncapped Usage Risk**: Flag any flat-price plan that triggers paid LLM, media, or scraper calls without a per-account rate limit or credit cap in code.

## 2. Recurring Billing & Dunning Checks (Apply Only When Subscription Billing Exists)
1. **Webhook Integrity**: Verify cryptographic signature validation and idempotent event handling on invoice/checkout webhooks.
2. **Failed-Payment Recovery**: Differentiate soft vs. hard card declines and provide a direct payment-method update link before access downgrade.
