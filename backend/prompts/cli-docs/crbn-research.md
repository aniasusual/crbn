# Competitor Teardown, Ad Library & Buyer-Intent Research Reference (`crbn_research` tool / `.tools/bin/crbn-research`)

Prefer calling the structured `crbn_research` tool directly with JSON parameters.

CLI Usage:
  .tools/bin/crbn-research teardown <domain_or_url> [--max-credits 50]
  .tools/bin/crbn-research diff <domain>
  .tools/bin/crbn-research evidence <runId_or_domain> [--ids E1,E4]
  .tools/bin/crbn-research content <runId_or_domain> [--platform meta_ads|tiktok|reddit] [--sort longest_running|top|newest]
  .tools/bin/crbn-research <reddit|hn|youtube|producthunt|ad-library|serp|seo-audit> "<query>" [--limit 10] [--min-days 30]
