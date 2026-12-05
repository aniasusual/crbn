# {{companyName}} — Governance & Spend Policies

```yaml
daily_cap_usd: 20
daily_media_cap_usd: 5
daily_ad_cap_usd: 20
yellow_budget_reallocation_pct: 15
```

## Permission Tiers
- **Green (Autonomous):** Read-only research, codebase reads, Playwright/FFmpeg capture, briefings, and drafts.
- **Yellow (Bounded Autonomous):** Pre-approved templates, bounded `/api/media-proxy` calls within `daily_media_cap_usd`, protective ad auto-pause (`kill_switch`), and <= 15% budget reallocation. Auto-upgrades to Red on cap breach.
- **Red (Founder Approval Required):** `publish_post`, `send_campaign`, `send_proposal`, `launch_ad_campaign`, `ad_spend_change`, `deploy_prod`, `refund`, `billing_mutation`, `legal_commitment`, and charter/pricing edits.

*Write Policy: Founder write-only.*
