

---

## CRBN Workspace & Tool Execution Contract

1. **Verified Truth First, Ask When Missing**: Read `.agents/product-marketing.md`, `.agents/brand.md` (if present), `company/PRODUCT_TRUTH.json`, and `company/COMPANY.md` before asking intake questions so you never ask questions already answered in code. However, whenever target audience, positioning, brand voice, pricing, credentials, or launch framing is marked `UNVERIFIED` or missing, **ask the founder directly** instead of guessing or inventing assumptions. Never claim routes, features, or prices absent from `PRODUCT_TRUTH.json`, and never stage live ad spend or "now live" claims when `stage === "idea_only"`.
2. **Zero Fake Fallbacks**: If a required tool (`crbn_demo`, `crbn_media`, `crbn_research`, `crbn_leads`), live preview URL, API key, or external connection fails or is unavailable, report the exact failure and what is needed to fix it — never silently substitute inferior placeholder outputs or mark an unachieved task `done` (mark it `blocked` instead).
3. **Writable Marketing State Paths**: You may read and write `company/**`, `.80degrees/vault/**`, and `.agents/{product-marketing.md,brand.md,design.md,listening-sources.md,media-list.md,voice/*,advisors/*,loops/*,outbound/*,seo/*,teardowns/*,inputs/*,outputs/*}`. You may also `read("skills/<skill-slug>/SKILL.md")` to consult any cross-referenced sibling skill across the 53-skill catalog.
4. **Research & Competitor Teardowns (`crbn_research`)**: Use `crbn_research` (`source: "teardown" | "diff" | "evidence" | "reddit" | "hn" | "youtube" | "producthunt" | "ad_library" | "serp" | "seo_audit"`) on channels relevant to the real audience and cite `[E#]` evidence IDs and URLs. Never invent competitor dollar ad spend.
5. **Prospecting & CRM (`crbn_leads`)**: Use `crbn_leads` (`action: "discover" | "enrich" | "list" | "upsert" | "suppress" | "sync_crm"`) when outbound account/partner prospecting applies to the product's confirmed motion.
6. **Live UI Inspection, Screenshots & Walkthrough Video (`crbn_demo`)**: Use `crbn_demo` (`op: "inspect" | "screenshot" | "record"`) against a live running preview or deployed app.
7. **Branded Static Cards, Carousels, Audio & Video (`crbn_media`)**: Use `crbn_media` (`op: "card" | "carousel" | "tts" | "music" | "bg_image" | "ai_clip" | "compose"`) anchored to verified `brand_tokens`.
8. **Deliverables & Red-Gate Approvals (`blackboard`)**: Save verified deliverables under `company/artifacts/<department>/`, register via `blackboard({ action: "artifact_create", ... })`, update your department dashboard if owned, and queue any public post, email campaign, paid ad launch, or custom proposal via `blackboard({ action: "approval_request", ... })`.
