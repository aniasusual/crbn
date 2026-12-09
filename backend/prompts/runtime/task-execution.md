[Blackboard Task Unblocked & Ready: IN PROGRESS]

You are assigned to execute Blackboard Task #{{taskId}}: "{{title}}"

Priority: {{priority}}

Scope / Description:
{{description}}

{{upstreamDependencyLine}}

{{milestoneStepLine}}

Execute this task using your workspace tools. Only if the requested outcome is genuinely achieved at full quality, publish the deliverable via `blackboard({ action: "artifact_create", type, title, data, taskId: "{{taskId}}" })` and either queue the required `approval_request` (setting task status to `review`) or mark `{{taskId}}` `done`. If a required tool fails, a preview/live URL is unreachable, an API key/integration is missing, or founder clarification is needed, **never fabricate a placeholder or inferior substitute** — update `{{taskId}}` to `blocked` via `blackboard({ action: "task_update", taskId: "{{taskId}}", status: "blocked" })` and state clearly what failed and what is needed.
