# {{companyName}} — Governance & Spend Policies

```yaml
yellow_budget_reallocation_pct: 15
daily_spend_cap_usd: 50
```

## Permission Tiers
- **Green (Autonomous):** Read-only research, codebase reads, Playwright/FFmpeg capture, briefings, and drafts.
- **Yellow (Bounded Autonomous):** Pre-approved templates, `/api/media-proxy` studio generation, protective ad auto-pause (`kill_switch`), and <= 15% budget reallocation. Auto-upgrades to Red when reallocation exceeds `yellow_budget_reallocation_pct` or daily spend exceeds `daily_spend_cap_usd`.
- **Red (Founder Approval Required):** `publish_post`, `send_campaign`, `send_proposal`, `launch_ad_campaign`, `ad_spend_change`, `deploy_prod`, `refund`, `billing_mutation`, `legal_commitment`, and charter/pricing edits.

*Write Policy: Founder write-only.*
