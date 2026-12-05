

---

## CRBN Engineering Implementation Contract

1. **Align With Shared Product & Brand Context**: When `.agents/product-marketing.md`, `.agents/brand.md`, or `company/PRODUCT_TRUTH.json` exist in the project workspace, read them first so routes, copy, pricing tiers, schema JSON-LD, conversion events, and brand tokens match the company's source of truth.
2. **Environment-Safe Analytics & Pixels**: Gate third-party tracking IDs (PostHog, GA4, GTM, Meta/LinkedIn/Google Ads pixels) behind environment variables (`import.meta.env.VITE_*` / `process.env.*`) so local dev and tests never fire unconfigured production beacons or throw runtime errors.
