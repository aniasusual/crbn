# Blackboard Tool Reference (`blackboard` tool / `.tools/bin/blackboard`)

Prefer calling the structured `blackboard` tool directly with JSON parameters (no shell escaping required).

 CLI Usage:
  .tools/bin/blackboard briefing
  .tools/bin/blackboard agents
  .tools/bin/blackboard tasks [backlog|in_progress|review|done|blocked]
  .tools/bin/blackboard task-create "<title>" "<description>" [low|medium|high|urgent] [dep_uuid_csv] [assignee]
  .tools/bin/blackboard task-update <task_id> <backlog|in_progress|review|done|blocked> [commit_hash] [assignee]
  .tools/bin/blackboard artifacts [type]
  .tools/bin/blackboard artifact-create <bug_reproduction|live_url|launch_kit|research|git_milestone|generic> "<title>" '<json>' [task_id]
    (Note: any custom type such as demo_video or seo_strategy is automatically stored as type='generic' with data.artifact_kind.)
  .tools/bin/blackboard approvals [pending|approved|rejected]
  .tools/bin/blackboard approval-request <action_type> '<json_payload>' [task_id]
  .tools/bin/blackboard event-emit <topic> '<json_payload>'
