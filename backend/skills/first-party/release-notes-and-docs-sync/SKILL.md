---
name: release-notes-and-docs-sync
description: Diff commits since the release watermark via crbn_release and read-only git, write customer-facing SemVer release notes in company/CHANGELOG.md, detect README/docs drift against shipped routes, and stage GitHub Releases behind Red-Gate approval.
---

# Customer-Facing Release Notes & Documentation Sync

Translate raw git commits into clear customer outcomes and keep `README.md` and `docs/` 100% aligned with shipped code.

## Workflow
1. **Inspect Unreleased Commits & Real Code Diffs**:
   - Call `crbn_release({ op: "context" })` (or `.tools/bin/crbn-release context`) to read `release_state.last_released_commit`, git tags, and GitHub releases/PRs.
   - Run read-only `git log`, `git show`, and `git diff <watermark>..HEAD` via `bash` and `read` changed source files — **never** guess what shipped from terse commit messages like `"fix stuff"`.
   - Respect `company/PRODUCT_TRUTH.json.stage`: on `idea_only` (no user commits yet), report that no user-visible release is ready instead of fabricating release notes for template scaffolding.
2. **Classify SemVer & Write Customer-Facing Changelog (`references/changelog-and-semver-rubric.md`)**:
   - Group user-visible changes into **New Features**, **Improvements**, and **Fixes**; omit internal test/lint/refactor noise.
   - Prepend the new version section to `company/CHANGELOG.md` and publish the `release_notes` artifact via `blackboard({ action: "artifact_create", type: "generic", title: "<version> Release Notes", data: { artifact_kind: "release_notes", version, commit_range, end_commit, summary, features, improvements, fixes, markdown_path: "company/CHANGELOG.md" } })`.
3. **Audit Documentation Drift & Stage GitHub Release**:
   - Compare `README.md` (and `docs/` if present) against shipped routes, env vars, and CLI/setup scripts. Save any needed doc patch to `company/artifacts/engineering/docs-sync-<sha>.md` and create a `medium` task for `engineering`.
   - Only when asked to publish an external GitHub Release, queue `blackboard({ action: "approval_request", actionType: "publish_release", payload: { tag_name, title, body, target_commitish } })`.
