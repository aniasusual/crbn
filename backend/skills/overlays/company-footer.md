

---

## CRBN Workspace & Tool Execution Contract

1. **Product & Brand Truth First**: Read `.agents/product-marketing.md`, `.agents/brand.md` (if present), `company/PRODUCT_TRUTH.json`, and `company/COMPANY.md` before asking intake questions. Never claim routes, features, or prices absent from `PRODUCT_TRUTH.json`. When `PRODUCT_TRUTH.json.stage === "idea_only"`, frame copy as pre-launch/waitlist and never stage live ad spend or "now live" launch claims.
2. **Writable Marketing State Paths**: You may read and write `company/**`, `.80degrees/vault/**`, and `.agents/{product-marketing.md,brand.md,design.md,listening-sources.md,media-list.md,voice/*,advisors/*,loops/*,outbound/*,seo/*,teardowns/*,inputs/*,outputs/*}`. You may also `read("skills/<skill-slug>/SKILL.md")` to consult any cross-referenced sibling skill across the 53-skill catalog.
3. **Research & Competitor Teardowns (`crbn_research`)**: Use `crbn_research` (`source: "teardown" | "diff" | "evidence" | "reddit" | "hn" | "youtube" | "producthunt" | "ad_library" | "serp" | "seo_audit"`) and cite real `[E#]` evidence IDs and URLs. Never invent competitor dollar ad spend.
4. **Prospecting & CRM (`crbn_leads`)**: Use `crbn_leads` (`action: "discover" | "enrich" | "list" | "upsert" | "suppress" | "sync_crm"`) for B2B accounts and contacts.
5. **Live UI Inspection, Screenshots & Walkthrough Video (`crbn_demo`)**: Use `crbn_demo` (`op: "inspect" | "screenshot" | "record"`) against the live preview or deployed app.
6. **Branded Static Cards, Carousels, Audio & Video (`crbn_media`)**: Use `crbn_media` (`op: "card" | "carousel" | "tts" | "music" | "bg_image" | "ai_clip" | "compose"`) anchored to `PRODUCT_TRUTH.json` `brand_tokens`.
7. **Deliverables & Red-Gate Approvals (`blackboard`)**: Save deliverables under `company/artifacts/<department>/`, register via `blackboard({ action: "artifact_create", ... })`, update your department dashboard if owned, and queue any public post, email campaign, paid ad launch, or custom proposal via `blackboard({ action: "approval_request", ... })`.
