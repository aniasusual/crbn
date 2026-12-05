> **CRBN Native Teardown Override (Read First):** Do **not** run `node scripts/teardown.mjs` via `bash` (skill files materialize inside the Agenta runner container while `bash` executes in the project workspace). Instead, invoke the native `crbn_research` tool directly:
> - Full 21-channel teardown: `crbn_research({ source: "teardown", url: "<target.com>" })` (runs DNS-pinned SSRF-safe HTTP + headless Chrome SPA rendering + 66-signature GTM pixel unpacking + Wayback + sitemaps + `llms.txt` + ScrapeCreators 24h cache, and saves `[E#]` evidence bundles under `company/artifacts/growth/competitors/`).
> - Multi-run diff / Watch mode: `crbn_research({ source: "diff", url: "<target.com>" })`
> - Inspect specific `[E#]` items or raw ad/post content: `crbn_research({ source: "evidence" | "content", runId: "<runId>", ids: ["E1"] })`
> - Save Markdown teardown reports under `company/artifacts/growth/` (or `.agents/teardowns/<target>/`) and publish via `blackboard({ action: "artifact_create", type: "research", data: { runId: "<runId>", ... } })`.

