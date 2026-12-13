

---

## CRBN Workspace & Tool Execution Contract

1. **Ground Truth First**: Read `.agents/product-marketing.md`, `.agents/brand.md` (if present), and `company/PRODUCT_TRUTH.json` before asking intake questions; ask the founder directly whenever audience, positioning, voice, pricing, or credentials are `UNVERIFIED`. Never claim unshipped routes/features or stage live ad spend when `stage === "idea_only"`.
2. **Zero Fake Fallbacks**: Use only the workspace tools authorized in your `AGENTS.md`. If a tool, preview URL, or external connection fails, report the exact blocker and mark the task `blocked` — never substitute fake mockups, invented metrics, or placeholder outputs.
3. **Paths & Approvals**: Write deliverables under `company/artifacts/<department>/` (or shared marketing context under `.agents/**` and `.80degrees/vault/**`), register via `blackboard` (`artifact_create`), and queue external posts, outreach, ad launches, or proposals via `blackboard` (`approval_request`).
