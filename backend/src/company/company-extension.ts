import * as path from "node:path";
import type {
  ExtensionAPI,
  ExtensionFactory,
} from "../../../pi-harness/packages/coding-agent/src/index";
import { companyService } from "./company-service";
import type { DashboardDepartment } from "./dashboard-schema";

export interface CompanyBridgeExtensionOptions {
  getProjectPath: () => string;
}

const VALID_DEPARTMENTS = [
  "product",
  "growth",
  "sales",
  "support",
  "finance",
] as const;

export function createCompanyBridgeExtension(
  options: CompanyBridgeExtensionOptions
): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    const z = pi.zod;

    pi.registerTool({
      name: "notify_chief_of_staff",
      label: "Notify Chief of Staff",
      description:
        "Notify the autonomous company Chief of Staff (Agenta) ONLY when you complete a meaningful user-facing feature, pricing/auth/API milestone, assigned Blackboard task, or when the user asks to coordinate with company departments (Product, Growth, Sales, Support, Finance). NEVER call this tool for minor CSS tweaks, formatting, refactors, or intermediate debugging steps.",
      parameters: z.object({
        event: z
          .enum(["feature_shipped", "task_completed", "needs_decision"])
          .describe(
            "Milestone event type: 'feature_shipped' for major new functionality, 'task_completed' when finishing a task delegated by Chief of Staff/Blackboard, or 'needs_decision' when human/executive business input is needed"
          ),
        summary: z
          .string()
          .describe(
            "Concise summary of what was implemented or what business/product decision is needed"
          ),
        changed_files: z
          .array(z.string())
          .optional()
          .describe("Key source files created or updated in this milestone"),
        affected_departments: z
          .array(z.enum(VALID_DEPARTMENTS))
          .optional()
          .describe(
            "Company departments whose dashboards or launch deliverables should be updated (e.g. ['growth', 'product'])"
          ),
        task_id: z
          .string()
          .optional()
          .describe("Optional Blackboard task UUID if completing an assigned task"),
      }),
      execute: async (_toolCallId, rawParams) => {
        const params = (rawParams && typeof rawParams === "object"
          ? rawParams
          : {}) as {
          event?: "feature_shipped" | "task_completed" | "needs_decision";
          summary?: string;
          changed_files?: string[];
          affected_departments?: Exclude<DashboardDepartment, "hq">[];
          task_id?: string;
        };

        const projectPath = options.getProjectPath();
        const projectName = path.basename(projectPath);

        try {
          const res = await companyService.notifyChiefOfStaffFromEngineering({
            projectPath,
            projectName,
            event: params.event || "feature_shipped",
            summary: params.summary || "Completed engineering update.",
            changedFiles: params.changed_files,
            affectedDepartments: params.affected_departments,
            taskId: params.task_id,
          });

          if (!res.dispatched) {
            return {
              content: [
                {
                  type: "text",
                  text: `Recorded engineering milestone locally (${
                    res.reason || "Company Chief of Staff is not actively connected right now"
                  }).`,
                },
              ],
            };
          }

          return {
            content: [
              {
                type: "text",
                text: `Notified Chief of Staff (${res.agentName || "HQ"})${
                  res.sessionId ? ` in session ${res.sessionId}` : ""
                }. Chief of Staff is coordinating follow-up updates in the background.`,
              },
            ],
          };
        } catch (err) {
          return {
            content: [
              {
                type: "text",
                text: `Could not reach Chief of Staff: ${
                  err instanceof Error ? err.message : String(err)
                }`,
              },
            ],
          };
        }
      },
    });
  };
}
