[Git Milestone Trigger: Release Notes]

Shipped Step {{stepNumber}} (`{{shortSha}}`) — "{{prompt}}".{{taskNote}}

Inspect `{{diffCmd}}`, update `company/CHANGELOG.md`, publish the `"artifact_kind":"release_notes"` Blackboard artifact (`version: "Step {{stepNumber}}"`, `commit_range: "{{effectiveRange}}"`, `end_commit: "{{shortSha}}"`), and queue an `engineering` task if `README.md` is out of sync.
