---
name: code-security-and-preview-audit
description: Audit recent git diffs, workspace source files, and live rendered preview routes in a single pass for functional regressions, console/DOM errors, broken access control, secret exposure, OWASP vulnerabilities, and missing tests.
---

# Single-Pass Code Quality, Preview E2E & Security Audit

Catch real user-visible regressions and exploitable security flaws with exact `file:line` evidence — zero noisy style nitpicks.

## Workflow
1. **Inspect Shipped Diffs & Changed Source Files**:
   - Read `company/PRODUCT_TRUTH.json` and run read-only `git log -n 10 --stat` and `git diff` (or `git show HEAD`) via `bash`.
   - Read the full surrounding functions in `src/` / `server/` for every modified route, auth check, DB query, or state handler.
2. **Verify Live Rendered Preview (`crbn_demo`)**:
   - When UI routes exist (`stage !== "idea_only"`), call `crbn_demo({ op: "inspect", route: "<route>" })` on primary and newly touched routes, and inspect the captured Retina screenshot via `read()`.
   - If `crbn_demo` fails because no preview server or `live_url` is reachable, **never** mark live preview verification as passed — report preview E2E explicitly as `BLOCKED / UNVERIFIED` with the exact error and ask to start the preview server (or file an `engineering` startup bug if the dev server crashed).
   - Flag blank screens, error overlays, console/network failures, clipped layouts, or broken CTAs.
3. **Run Functional & OWASP Security Checklist (`references/owasp-and-diff-checklist.md`)**:
   - Grade findings strictly by impact: `critical` | `high` (`block`) vs `medium` | `low` (`pass_with_notes`). Never invent hypothetical issues in untouched files without tracing a concrete call path.
4. **Publish Actionable Artifacts & Engineering Tasks**:
   - Save the audit report under `company/artifacts/engineering/qa-audit-<date>.md`.
   - For every verified bug or security block, publish a structured `bug_reproduction` artifact via `blackboard({ action: "artifact_create", type: "bug_reproduction", ... })` and create/link a task for `engineering` via `crbn_engineering` or `blackboard`.
