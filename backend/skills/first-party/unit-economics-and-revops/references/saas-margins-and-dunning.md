# AI SaaS Unit Margin & Dunning Checklist

## 1. AI-Native Gross Margin Model
- **Payment Processing**: Stripe ~`2.9% + $0.30` per charge (+0.5–0.8% for Billing/Invoicing/international cards; App Store 15–30%).
- **Variable AI & Media COGS**: Sum expected monthly model tokens, TTS/image/video renders, and scraper calls per P50 and **P95 ("whale")** active user.
- **Target Thresholds**:
  - Healthy AI SaaS Gross Margin: `>= 70–80%` at P50 usage, `>= 40%` at P95 usage (never negative at P95 — enforce hard monthly quota/cap in code if uncapped).
  - LTV : CAC >= `3:1`; CAC Payback <= `6–12` months.

## 2. Dunning & Involuntary Churn Recovery Stack
1. **Pre-Dunning**: Expiring-card notice 15–30 days ahead + network card-updater enabled.
2. **Smart Retries**: Differentiate soft declines (insufficient funds / velocity -> retry Day +1, +3, +5, +7) vs hard declines (stolen/closed card -> immediate card-update link, do not spam retries).
3. **Plain-Text Dunning Emails**: Day 0, Day +3, Day +7, Day +12 with direct Stripe Customer Portal update link before access downgrade.
