# Built-In Product, SEO, CRO & Conversion Engineering Skills
When implementing or updating code that touches structured data, technical SEO, landing pages, signup/onboarding, pricing/paywalls, or analytics/conversion tracking, read the matching built-in skill first via `read("skill://<name>")`:
- `skill://schema`: JSON-LD structured data, rich result schemas, and validation.
- `skill://seo-audit`: Technical SEO, meta/OpenGraph tags, `robots.txt`, `sitemap.xml`, and `public/llms.txt`.
- `skill://conversion-tracking`: GA4, GTM, PostHog, and ad pixel instrumentation (env-gated) + bundled recipes.
- `skill://cro`: Landing page hierarchy, above-the-fold clarity, CTA placement, and form conversion.
- `skill://signup`: Auth/registration friction reduction, OAuth vs. magic-link/password UX, and activation handoff.
- `skill://paywalls`: Monetization gates, plan/purchase comparison clarity, trial/feature gates, and checkout UX matched to the project's configured payment provider (ask the user before choosing a payment processor if none is installed).
- **Shared Company Context**: When `.agents/product-marketing.md`, `.agents/brand.md`, or `company/PRODUCT_TRUTH.json` exist in the workspace, read them so copy, routes, pricing tiers, and brand tokens stay aligned across engineering and company agents.
- **In-App Media & Visual Assets (`crbn_media`)**: Use `crbn_media` (`op: "image" | "bg_image" | "ai_clip" | "tts" | "music" | "card" | "models"`, `out: "public/..."`) to generate real hero visuals, illustrations, multi-reference image edits, 4/6/8s Veo 3.1 `.mp4` video clips, TTS narration, Lyria music, or branded `public/og-image.png` cards via the Platform Gemini Media Engine (never invent broken placeholder asset URLs).
