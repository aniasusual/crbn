import { renderPromptTemplate } from "../prompts/loader";
import { dbGetExecutionReceipt } from "./company-state-db";
import { resolveAgentMetadata, type ResolvedAgentMeta } from "./templates";
import type { CompanyBlackboardMetrics } from "./company-service";

export function buildTaskExecutionPromptImpl(
  task: Record<string, unknown>,
  options?: {
    completedTask?: Record<string, unknown> | null;
    milestoneStep?: {
      step_number: number;
      commit_hash: string;
      prompt: string;
    } | null;
  }
): string {
  const taskId = String(task.id || "");
  const title = String(task.title || "Execute assigned task");
  const description =
    typeof task.description === "string" && task.description.trim()
      ? task.description.trim()
      : "(Execute based on task title and company context)";
  const priority = String(task.priority || "medium");

  const upstreamDependencyLine = options?.completedTask?.title
    ? `Upstream Dependency Completed: "${String(options.completedTask.title)}"${
        typeof options.completedTask.commit_hash === "string"
          ? ` (commit ${options.completedTask.commit_hash.slice(0, 8)})`
          : ""
      }`
    : "";
  const milestoneStepLine = options?.milestoneStep
    ? `Latest Engineering Milestone: Step ${options.milestoneStep.step_number} (${options.milestoneStep.commit_hash.slice(
        0,
        8
      )}) — ${options.milestoneStep.prompt}`
    : "";

  return renderPromptTemplate("runtime/task-execution.md", {
    taskId,
    title,
    priority,
    description,
    upstreamDependencyLine,
    milestoneStepLine,
  });
}

export function buildGitMilestonePromptImpl(
  role: "qa" | "changelog" | "copywriter",
  step: {
    step_id: string;
    step_number: number;
    commit_hash: string;
    prompt: string;
    timestamp: string;
  },
  completedTask?: Record<string, unknown> | null,
  suggestedGitRange?: string | null
): string {
  const shortSha = step.commit_hash.slice(0, 8);
  const effectiveRange =
    suggestedGitRange && suggestedGitRange.trim() ? suggestedGitRange.trim() : shortSha;
  const taskNote = completedTask?.title
    ? `\nCompleted Kanban Task: "${String(completedTask.title)}" (#${String(completedTask.id || "")})`
    : "";

  if (role === "qa") {
    return renderPromptTemplate("runtime/milestone-qa.md", {
      stepNumber: step.step_number,
      shortSha,
      prompt: step.prompt,
      taskNote,
    });
  }

  if (role === "changelog") {
    const diffCmd = effectiveRange.includes("..")
      ? `git diff --stat -p ${effectiveRange}`
      : `git show --stat -p ${shortSha}`;
    return renderPromptTemplate("runtime/milestone-changelog.md", {
      stepNumber: step.step_number,
      shortSha,
      prompt: step.prompt,
      taskNote,
      diffCmd,
      effectiveRange,
    });
  }

  return renderPromptTemplate("runtime/milestone-copywriter.md", {
    stepNumber: step.step_number,
    shortSha,
    prompt: step.prompt,
    taskNote,
  });
}

export function enrichBlackboardTask(
  rawTask: unknown,
  activeAgents?: Array<Partial<ResolvedAgentMeta>>
): Record<string, unknown> {
  if (!rawTask || typeof rawTask !== "object") return {};
  const task = rawTask as Record<string, unknown>;
  const rawAssigneeId =
    typeof task.assignee_agent_id === "string" ? task.assignee_agent_id : null;
  const rawAssigneeRole =
    typeof task.assignee_role === "string" ? task.assignee_role : null;
  const meta = resolveAgentMetadata(rawAssigneeId || rawAssigneeRole, activeAgents);
  return {
    ...task,
    assignee_role: meta?.id || rawAssigneeRole || null,
    assignee_name: meta?.name || null,
    assignee_initials: meta?.initials || null,
    assignee_color: meta?.color || null,
    assignee_workflow_id: meta?.workflowId || rawAssigneeId || null,
    assignee_is_custom: Boolean(meta?.isCustom),
    assignee_is_engineering: Boolean(meta?.isEngineering),
    assignee_removed: Boolean(rawAssigneeId && !meta),
  };
}

export function enrichBlackboardApproval(
  rawApproval: unknown,
  activeAgents?: Array<Partial<ResolvedAgentMeta>>,
  projectPath?: string
): Record<string, unknown> {
  if (!rawApproval || typeof rawApproval !== "object") return {};
  const approval = rawApproval as Record<string, unknown>;
  const payload =
    approval.payload && typeof approval.payload === "object"
      ? (approval.payload as Record<string, unknown>)
      : {};
  const rawAgentId = typeof approval.agent_id === "string" ? approval.agent_id : null;
  const rawRole = typeof payload.agent_role === "string" ? payload.agent_role : null;
  const rawName = typeof payload.agent_name === "string" ? payload.agent_name : null;
  const meta = resolveAgentMetadata(rawAgentId || rawRole || rawName, activeAgents);
  const approvalId = typeof approval.id === "string" ? approval.id : "";
  const receipt =
    projectPath && approvalId ? dbGetExecutionReceipt(projectPath, approvalId) : null;
  return {
    ...approval,
    ...(receipt ? { execution_receipt: receipt } : {}),
    agent_role: meta?.id || rawRole || null,
    agent_name: meta?.name || rawName || null,
    agent_initials: meta?.initials || null,
    agent_color: meta?.color || null,
    agent_workflow_id: meta?.workflowId || rawAgentId || null,
  };
}

export function enrichBlackboardArtifact(
  rawArtifact: unknown,
  activeAgents?: Array<Partial<ResolvedAgentMeta>>
): Record<string, unknown> {
  if (!rawArtifact || typeof rawArtifact !== "object") return {};
  const artifact = rawArtifact as Record<string, unknown>;
  const data =
    artifact.data && typeof artifact.data === "object"
      ? (artifact.data as Record<string, unknown>)
      : {};
  const rawAgentId = typeof artifact.agent_id === "string" ? artifact.agent_id : null;
  const rawRole = typeof data.agent_role === "string" ? data.agent_role : null;
  const rawName = typeof data.agent_name === "string" ? data.agent_name : null;
  const meta = resolveAgentMetadata(rawAgentId || rawRole || rawName, activeAgents);
  return {
    ...artifact,
    agent_role: meta?.id || rawRole || null,
    agent_name: meta?.name || rawName || null,
    agent_initials: meta?.initials || null,
    agent_color: meta?.color || null,
    agent_workflow_id: meta?.workflowId || rawAgentId || null,
  };
}

export function buildApprovalContinuationPromptImpl(
  approval: Record<string, unknown>,
  linkedTask?: Record<string, unknown> | null
): string {
  const status = String(approval.status || "approved").toLowerCase();
  const isApproved = status === "approved";
  const actionType = String(approval.action_type || "action");
  const approvalId = String(approval.id || "");
  const founderNotes =
    typeof approval.founder_notes === "string" ? approval.founder_notes.trim() : "";
  const rawPayload =
    approval.payload && typeof approval.payload === "object"
      ? { ...(approval.payload as Record<string, unknown>) }
      : {};
  delete rawPayload.agent_role;
  delete rawPayload.agent_name;
  delete rawPayload.session_id;

  const taskId =
    typeof approval.task_id === "string"
      ? approval.task_id
      : typeof linkedTask?.id === "string"
      ? linkedTask.id
      : undefined;
  const taskTitle =
    typeof linkedTask?.title === "string" ? linkedTask.title : undefined;

  const verdictUpper = isApproved ? "APPROVED" : "REJECTED";
  const linkedTaskLine = taskId
    ? `Linked Blackboard Task: ${taskTitle ? `"${taskTitle}" ` : ""}(#${taskId})`
    : "";
  const founderNotesLine = founderNotes ? `Founder Notes: "${founderNotes}"` : "";
  const nextStepsLine = isApproved
    ? `Instructions: Proceed immediately to execute this approved "${actionType}" action. Once completed, publish any resulting output artifact via \`blackboard({ action: "artifact_create", ... })\`${
        taskId
          ? ` and mark task ${taskId} as done via \`blackboard({ action: "task_update", taskId: "${taskId}", status: "done" })\`.`
          : "."
      }`
    : `Instructions: Do NOT execute this "${actionType}" action as-is. Review the founder's notes above, revise your draft or approach accordingly, and submit a new approval request via \`blackboard({ action: "approval_request", ... })\` when ready.`;
  return renderPromptTemplate("runtime/approval-continuation.md", {
    verdictUpper,
    actionType,
    approvalId,
    linkedTaskLine,
    founderNotesLine,
    payloadJson: JSON.stringify(rawPayload, null, 2),
    nextStepsLine,
  });
}

export function parseBriefingMetrics(rawMetrics?: unknown): CompanyBlackboardMetrics {
  const m =
    rawMetrics && typeof rawMetrics === "object"
      ? (rawMetrics as Record<string, unknown>)
      : {};
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    totalTasks: num(m.total_tasks ?? m.totalTasks),
    backlogTasks: num(m.backlog ?? m.backlogTasks),
    inProgressTasks: num(m.in_progress ?? m.inProgressTasks),
    reviewTasks: num(m.review ?? m.reviewTasks),
    doneTasks: num(m.done ?? m.doneTasks),
    blockedTasks: num(m.blocked ?? m.blockedTasks),
    pendingApprovals: num(m.pending_approvals ?? m.pendingApprovals),
    totalArtifacts: num(m.total_artifacts ?? m.totalArtifacts),
  };
}
