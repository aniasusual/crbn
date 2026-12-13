import * as fsSync from "node:fs";
import * as path from "node:path";
import type { WebSocketHandler } from "bun";
import { CheckpointManager } from "../checkpoint-manager";
import { companyService } from "../company/company-service";
import {
  ensureProjectCrbnGatewaySynced,
  syncAllProvisionedCompanies,
} from "../company/crbn-gateway-sync";
import { SessionBridge } from "../session-bridge";
import type { BackendRouteContext, WsData } from "./types";

export function createIdeWebSocketHandler(ctx: BackendRouteContext): WebSocketHandler<WsData> {
  const {
    devServerManager,
    projectManager,
    modelsService,
    authService,
    authSessionSockets,
    activeSockets,
    activeBridges,
    liveSessionBridges,
    projectCleanupTimers,
  } = ctx;

  return {
    maxPayloadLength: 256 * 1024 * 1024,
    open(ws) {
      console.log("[WebSocket] Client connected");
      ws.data.messageQueue = Promise.resolve();

      const send = (msg: Record<string, unknown>) => {
        try {
          ws.send(JSON.stringify(msg));
        } catch {}
      };

      ws.data.send = send;
      activeSockets.add(send);
      if (ws.data.authSessionId) {
        let set = authSessionSockets.get(ws.data.authSessionId);
        if (!set) {
          set = new Set();
          authSessionSockets.set(ws.data.authSessionId, set);
        }
        set.add(ws);
      }
      const broadcastAll = (payload: Record<string, unknown>) => {
        for (const s of activeSockets) {
          s(payload);
        }
      };
      const bridge = new SessionBridge(
        send,
        modelsService,
        devServerManager,
        projectManager,
        broadcastAll,
        () => authService.resolveActiveAgentaAccessToken(ws.data.authSessionId)
      );
      ws.data.bridge = bridge;
      liveSessionBridges.add(bridge);

      const unsubscribe = devServerManager.onEvent((event) => {
        const eventProject = event.project_path ? path.basename(event.project_path) : null;
        if (
          eventProject &&
          ws.data.activeProjectName &&
          eventProject !== ws.data.activeProjectName
        ) {
          return;
        }
        if (
          !ws.data.activeProjectName &&
          (event.type === "preview_ready" || event.type === "preview_stopped")
        ) {
          return;
        }
        if (event.type === "preview_ready" && ws.data.activeProjectName) {
          projectManager
            .getProject(ws.data.activeProjectName)
            .then((proj) => {
              let changed = false;
              if (event.port && proj.port !== event.port) {
                proj.port = event.port;
                changed = true;
              }
              if (event.backend_port !== undefined && proj.backend_port !== event.backend_port) {
                proj.backend_port = event.backend_port ?? null;
                changed = true;
              }
              if (changed) {
                projectManager.saveMeta(proj).catch(() => {});
              }
            })
            .catch(() => {});
        }
        send(event);
      });
      ws.data.unsubscribeDevServer = unsubscribe;

    },
    message(ws, messageRaw) {
      const bridge = ws.data.bridge;
      if (!bridge) return;
      const send =
        ws.data.send ||
        ((msg: Record<string, unknown>) => {
          try {
            ws.send(JSON.stringify(msg));
          } catch {}
        });
      let data: Record<string, unknown>;
      try {
        const text =
          typeof messageRaw === "string" ? messageRaw : new TextDecoder().decode(messageRaw);
        data = JSON.parse(text) as Record<string, unknown>;
      } catch (err) {
        console.error("[WebSocket] Failed to parse message JSON:", err);
        return;
      }

      const action = data.action as string | undefined;

      if (action === "stop_agent") {
        bridge.stop().catch((err) => {
          console.error("[WebSocket] Error stopping agent:", err);
        });
        return;
      }

      if (action === "tool_response" || action === "ask_response") {
        const requestId = (data.id || data.request_id || data.tool_call_id) as string;
        const response =
          data.response !== undefined
            ? data.response
            : data.answers !== undefined || data.kind !== undefined
            ? { kind: data.kind ?? "submit", answers: data.answers }
            : data.answer ?? data.value;
        if (requestId) {
          bridge.resolveUiRequest(requestId, response);
        }
        return;
      }

      if (action === "command_approval") {
        const requestId = (data.request_id || data.id || data.tool_call_id) as string;
        const approved = Boolean(data.approved);
        const choice = approved ? "Approve" : "Deny";
        if (requestId) {
          bridge.resolveUiRequest(requestId, choice);
        }
        return;
      }
      if (action === "plan_approval" || action === "plan_response") {
        const requestId = (data.request_id || data.id) as string;
        const approved = Boolean(data.approved);
        const feedback = (data.feedback || data.reason || data.comment) as string | undefined;
        if (requestId) {
          bridge.resolvePlanProposal(requestId, approved, feedback);
        }
        return;
      }
      if (action === "deploy_credential_response") {
        const requestId = (data.request_id || data.id) as string;
        const cancelled = Boolean(data.cancelled);
        const scope = data.scope === "project" ? ("project" as const) : ("global" as const);
        const rawValues =
          data.values && typeof data.values === "object" && !Array.isArray(data.values)
            ? (data.values as Record<string, unknown>)
            : {};
        const values: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawValues)) {
          if (typeof v === "string" && v.trim()) {
            values[k] = v.trim();
          }
        }
        if (requestId) {
          bridge.resolveDeployCredentialRequest(requestId, {
            cancelled,
            scope,
            values,
          });
        }
        return;
      }
      if (action === "remove_queued_message") {
        const text = (data.text || data.prompt) as string;
        const queue = (data.queue as "steering" | "followUp") || "followUp";
        if (text && bridge) {
          bridge.removeQueuedMessage(text, queue);
        }
        return;
      }
      if (action === "close_project") {
        ws.data.isExplicitClose = true;
        const projectName = ws.data.activeProjectName;
        if (projectName) {
          const pending = projectCleanupTimers.get(projectName);
          if (pending) {
            clearTimeout(pending);
            projectCleanupTimers.delete(projectName);
          }
          projectManager
            .getProject(projectName)
            .then(async (proj) => {
              await devServerManager.stopDevServer(proj.path);
            })
            .catch(() => {});
        }
        bridge.stop().catch(() => {});
        return;
      }

      if (action === "set_mode" || action === "toggle_plan_mode") {
        const targetMode = data.mode === "plan" || data.enabled === true ? "plan" : "build";
        bridge.setMode(targetMode).catch((err) => {
          console.error("[WebSocket] Error setting mode:", err);
        });
        return;
      }

      if (action === "stop_preview") {
        if (ws.data.activeProjectName) {
          projectManager
            .getProject(ws.data.activeProjectName)
            .then((project) => {
              devServerManager.stopDevServer(project.path);
            })
            .catch(() => {});
        }
        return;
      }

      if (action === "create_branch") {
        const branchName = (data.branch_name || data.name) as string;
        const fromStepId = (data.from_step_id || data.step_id) as string;
        const fromBranch = data.from_branch as string | undefined;
        if (branchName && fromStepId) {
          bridge.createBranch(branchName, fromStepId, fromBranch).catch((err) => {
            console.error("[WebSocket] Error creating branch:", err);
            send({ type: "error", message: err instanceof Error ? err.message : String(err) });
          });
        }
        return;
      }

      if (action === "switch_branch") {
        const branchName = (data.branch_name || data.name) as string;
        if (branchName) {
          bridge.switchBranch(branchName).catch((err) => {
            console.error("[WebSocket] Error switching branch:", err);
            send({ type: "error", message: err instanceof Error ? err.message : String(err) });
          });
        }
        return;
      }

      if (action === "delete_branch") {
        const branchName = (data.branch_name || data.name) as string;
        if (branchName) {
          bridge.deleteBranch(branchName).catch((err) => {
            console.error("[WebSocket] Error deleting branch:", err);
            send({ type: "error", message: err instanceof Error ? err.message : String(err) });
          });
        }
        return;
      }

      const hasContent = Boolean(data.prompt || data.images || data.videos || data.files);
      if (
        (action === "queue_message" || action === "prompt" || !action) &&
        hasContent &&
        bridge.isRunning
      ) {
        const promptText = (data.prompt as string)?.trim() || "";
        const rawImages = Array.isArray(data.images) ? (data.images as unknown[]) : [];
        const rawVideos = Array.isArray(data.videos) ? (data.videos as unknown[]) : [];
        const rawFiles = Array.isArray(data.files) ? (data.files as unknown[]) : [];
        const images = rawImages.filter(
          (item): item is { data: string; mimeType: string } =>
            item !== null && typeof item === "object" && "data" in item && "mimeType" in item
        );
        const videos = rawVideos.filter(
          (
            item
          ): item is {
            name: string;
            data?: string;
            path?: string;
            mimeType?: string;
            size?: number;
            thumbnailUrl?: string;
          } =>
            item !== null &&
            typeof item === "object" &&
            "name" in item &&
            typeof (item as Record<string, unknown>).name === "string" &&
            (("data" in item && typeof (item as Record<string, unknown>).data === "string") ||
              ("path" in item && typeof (item as Record<string, unknown>).path === "string"))
        );
        const files = rawFiles.filter(
          (
            item
          ): item is {
            name: string;
            content?: string;
            data?: string;
            path?: string;
            mimeType?: string;
            size?: number;
          } =>
            item !== null &&
            typeof item === "object" &&
            "name" in item &&
            typeof (item as Record<string, unknown>).name === "string" &&
            (("content" in item &&
              typeof (item as Record<string, unknown>).content === "string") ||
              ("data" in item && typeof (item as Record<string, unknown>).data === "string") ||
              ("path" in item && typeof (item as Record<string, unknown>).path === "string"))
        );
        const activePromptProjectPath = bridge.getActiveProjectPath();
        if (promptText && activePromptProjectPath) {
          void projectManager
            .recordInitialPrompt(activePromptProjectPath, promptText)
            .then((recorded) => {
              if (recorded && ws.data.activeProjectName) {
                companyService.scheduleContextSync(
                  activePromptProjectPath,
                  ws.data.activeProjectName,
                  undefined,
                  250
                );
              }
            })
            .catch(() => {});
        }
        bridge
          .prompt(promptText, {
            images: images.length > 0 ? images : undefined,
            videos: videos.length > 0 ? videos : undefined,
            files: files.length > 0 ? files : undefined,
          })
          .catch((err) => {
            console.error("[WebSocket] Error queueing prompt:", err);
          });
        return;
      }

      const processMessage = async () => {
        try {
          if (action === "open_project") {
            const projectName = (data.name as string) || "default";
            const targetSessionId = (data.sessionId || data.session_id) as string | undefined;
            const previousProject = ws.data.activeProjectName;
            ws.data.activeProjectName = projectName;
            activeBridges.set(projectName, bridge);

            if (previousProject && previousProject !== projectName) {
              try {
                if (activeBridges.get(previousProject) === bridge) {
                  activeBridges.delete(previousProject);
                }
                const prevProj = await projectManager.getProject(previousProject);
                await devServerManager.stopDevServer(prevProj.path);
              } catch {}
            }

            const requestedModel =
              typeof data.model === "string" && data.model.trim()
                ? data.model.trim()
                : undefined;
            const project = await projectManager.getOrCreateProject(projectName, requestedModel);

            const modelName =
              requestedModel || project.model || bridge.getActiveModel() || undefined;
            const pendingTimer = projectCleanupTimers.get(projectName);
            if (pendingTimer) {
              clearTimeout(pendingTimer);
              projectCleanupTimers.delete(projectName);
            }
            if (modelName && project.model !== modelName) {
              project.model = modelName;
              projectManager.saveMeta(project).catch(() => {});
            }

            let devServer = devServerManager.getServerInfo(project.path);
            if (data.refresh) {
              const status = await devServerManager.getServerStatus(project.path);
              if (
                !status?.frontend?.running ||
                (status?.backend?.port && !status.backend.running)
              ) {
                console.log(
                  `[WebSocket] Dev server for ${project.name} unhealthy or refresh requested, reviving...`
                );
                devServer = await devServerManager.restartDevServer(project.path);
              }
            }
            if (!devServer) {
              devServer = await devServerManager.startDevServer(project.path).catch((err) => {
                console.error("[WebSocket] Failed to start dev server:", err);
                return null;
              });
            }
            if (devServer) {
              project.port = devServer.port;
              project.backend_port = devServer.backend_port ?? null;
              project.status = "running";
              projectManager.saveMeta(project).catch(() => {});
            }

            const requestedEffort =
              (typeof data.reasoning_effort === "string" && data.reasoning_effort.trim()) ||
              project.reasoning_effort ||
              (await modelsService.getSelectedReasoningEffort()) ||
              undefined;
            if (requestedEffort) {
              await bridge.setReasoningEffort(requestedEffort);
            }
            await bridge.openProject(project.path, modelName, targetSessionId);
            if (data.mode === "plan") {
              await bridge.setMode("plan");
            }
            const activeCanonicalModel = bridge.getActiveModel();
            if (activeCanonicalModel) {
              if (project.model !== activeCanonicalModel) {
                project.model = activeCanonicalModel;
                projectManager.saveMeta(project).catch(() => {});
              }
              void modelsService.setSelectedModel(activeCanonicalModel).catch(() => {});
              void ensureProjectCrbnGatewaySynced({
                projectPath: project.path,
                projectName: project.name,
                modelsService,
                preferredModel: activeCanonicalModel,
              });
            }
            ws.send(
              JSON.stringify({
                type: "project_opened",
                project,
                mode: bridge.getCurrentMode(),
                activeSessionId: bridge.getActiveSessionId(),
              })
            );
            ws.send(
              JSON.stringify({
                type: "chat_history_loaded",
                project: project.name,
                sessionId: bridge.getActiveSessionId(),
                messages: bridge.getActiveTurns(),
              })
            );
            bridge.emitContextTelemetry();
            CheckpointManager.getCheckpoints(project.path)
              .then((steps) => {
                try {
                  ws.send(JSON.stringify({ type: "checkpoint_timeline", steps }));
                } catch {}
              })
              .catch(() => {});

            if (devServer) {
              try {
                ws.send(
                  JSON.stringify({
                    type: "preview_ready",
                    port: devServer.port,
                    url: devServer.url,
                    backend_port: devServer.backend_port ?? null,
                    backend_url: devServer.backend_url ?? null,
                    project_path: project.path,
                  })
                );
              } catch {}
            }
            if (fsSync.existsSync(path.join(project.path, ".80degrees_company.json"))) {
              void companyService
                .ensureLocalWorkspaceReady(project.path, project.name)
                .catch(() => null);
            }
            return;
          }

          if (action === "restart_preview") {
            if (ws.data.activeProjectName) {
              const project = await projectManager.getProject(ws.data.activeProjectName);
              const newInfo = await devServerManager.restartDevServer(project.path);
              if (newInfo) {
                project.port = newInfo.port;
                project.backend_port = newInfo.backend_port ?? null;
                project.status = "running";
                projectManager.saveMeta(project).catch(() => {});
              }
            }
            return;
          }

          if (action === "clear") {
            try {
              await bridge.clear();
            } catch (err) {
              console.error("[WebSocket] Failed to clear session:", err);
              ws.send(
                JSON.stringify({
                  type: "assistant_error",
                  error: "Clear failed",
                  message: `Failed to reset context: ${
                    err instanceof Error ? err.message : String(err)
                  }`,
                })
              );
            }
            return;
          }

          if (action === "create_session") {
            try {
              await bridge.createSession(data.title as string | undefined);
            } catch (err) {
              console.error("[WebSocket] Failed to create session:", err);
              ws.send(
                JSON.stringify({
                  type: "assistant_error",
                  error: "Create session failed",
                  message: `Failed to create session: ${
                    err instanceof Error ? err.message : String(err)
                  }`,
                })
              );
            }
            return;
          }

          if (action === "switch_session") {
            const targetSessionId = (data.sessionId || data.session_id) as string;
            if (targetSessionId) {
              try {
                await bridge.switchSession(targetSessionId);
              } catch (err) {
                console.error("[WebSocket] Failed to switch session:", err);
                ws.send(
                  JSON.stringify({
                    type: "assistant_error",
                    error: "Switch session failed",
                    message: `Failed to switch session: ${
                      err instanceof Error ? err.message : String(err)
                    }`,
                  })
                );
              }
            }
            return;
          }

          if (action === "delete_session") {
            const targetSessionId = (data.sessionId || data.session_id) as string;
            if (targetSessionId) {
              try {
                await bridge.deleteSession(targetSessionId);
              } catch (err) {
                console.error("[WebSocket] Failed to delete session:", err);
                ws.send(
                  JSON.stringify({
                    type: "assistant_error",
                    error: "Delete session failed",
                    message: `Failed to delete session: ${
                      err instanceof Error ? err.message : String(err)
                    }`,
                  })
                );
              }
            }
            return;
          }

          if (action === "rename_session") {
            const targetSessionId = (data.sessionId || data.session_id) as string;
            const newTitle = (data.title || data.name) as string;
            if (targetSessionId && newTitle) {
              try {
                await bridge.renameSession(targetSessionId, newTitle);
              } catch (err) {
                console.error("[WebSocket] Failed to rename session:", err);
              }
            }
            return;
          }

          if (action === "list_sessions") {
            try {
              await bridge.broadcastSessionsList();
            } catch (err) {
              console.error("[WebSocket] Failed to list sessions:", err);
            }
            return;
          }

          if (action === "undo_clear") {
            try {
              await bridge.undoClear();
            } catch (err) {
              console.error("[WebSocket] Failed to undo clear:", err);
            }
            return;
          }

          if (action === "set_model") {
            const model = data.model as string | undefined;
            const effort = data.reasoning_effort as string | undefined;
            if (effort !== undefined) {
              await bridge.setReasoningEffort(effort);
              await modelsService.setSelectedReasoningEffort(effort).catch(() => {});
            }
            if (model) {
              await bridge.setModel(model);
              const resolvedActive = bridge.getActiveModel() || model;
              await modelsService.setSelectedModel(resolvedActive).catch(() => {});
              const effectiveEffort = await modelsService.resolveEffectiveReasoningEffort(
                resolvedActive,
                effort ?? bridge.getActiveReasoningEffort()
              );
              if (effectiveEffort) {
                await bridge.setReasoningEffort(effectiveEffort);
              }
              if (ws.data.activeProjectName) {
                projectManager
                  .updateMeta(ws.data.activeProjectName, {
                    model: resolvedActive,
                    ...(effectiveEffort ? { reasoning_effort: effectiveEffort } : {}),
                  })
                  .catch(() => {});
                const proj = await projectManager
                  .getProject(ws.data.activeProjectName)
                  .catch(() => null);
                if (proj) {
                  void ensureProjectCrbnGatewaySynced({
                    projectPath: proj.path,
                    projectName: proj.name,
                    modelsService,
                    preferredModel: resolvedActive,
                    preferredReasoningEffort: effectiveEffort,
                    force: true,
                  });
                }
              }
              void syncAllProvisionedCompanies({ projectManager, modelsService });
            }
            return;
          }

          if (action === "set_reasoning_effort") {
            const effort = data.reasoning_effort as string | undefined;
            await bridge.setReasoningEffort(effort ?? null);
            await modelsService.setSelectedReasoningEffort(effort ?? null).catch(() => {});
            if (ws.data.activeProjectName) {
              projectManager
                .updateMeta(ws.data.activeProjectName, {
                  reasoning_effort: effort || undefined,
                })
                .catch(() => {});
              const proj = await projectManager
                .getProject(ws.data.activeProjectName)
                .catch(() => null);
              if (proj) {
                void ensureProjectCrbnGatewaySynced({
                  projectPath: proj.path,
                  projectName: proj.name,
                  modelsService,
                  preferredReasoningEffort: effort ?? null,
                  force: true,
                });
              }
            }
            void syncAllProvisionedCompanies({ projectManager, modelsService });
            return;
          }

          if (action === "list_checkpoints") {
            if (ws.data.activeProjectName) {
              const project = await projectManager
                .getProject(ws.data.activeProjectName)
                .catch(() => null);
              if (project) {
                const steps = await CheckpointManager.getCheckpoints(project.path);
                ws.send(JSON.stringify({ type: "checkpoint_timeline", steps }));
              }
            }
            return;
          }

          if (action === "get_mcp_status") {
            const status = bridge.getMcpStatus();
            ws.send(JSON.stringify({ type: "mcp_status", ...status }));
            return;
          }

          if (action === "reload_mcp") {
            try {
              const status = await bridge.reloadMcp();
              ws.send(JSON.stringify({ type: "mcp_status", ...status }));
            } catch (err) {
              ws.send(
                JSON.stringify({
                  type: "error",
                  message: `Failed to reload MCP servers: ${
                    err instanceof Error ? err.message : String(err)
                  }`,
                })
              );
            }
            return;
          }

          if (action === "get_plugins_status") {
            try {
              const plugins = await bridge.getPluginsStatus();
              ws.send(JSON.stringify({ type: "plugins_status", plugins, timestamp: Date.now() }));
            } catch {
              ws.send(JSON.stringify({ type: "plugins_status", plugins: [], timestamp: Date.now() }));
            }
            return;
          }

          if (action === "reload_plugins") {
            try {
              const status = await bridge.reloadPlugins();
              ws.send(
                JSON.stringify({
                  type: "plugins_status",
                  plugins: status.plugins,
                  timestamp: Date.now(),
                })
              );
            } catch (err) {
              ws.send(
                JSON.stringify({
                  type: "error",
                  message: `Failed to reload plugins: ${
                    err instanceof Error ? err.message : String(err)
                  }`,
                })
              );
            }
            return;
          }

          if (action === "rewind_to_step") {
            const stepId = (data.step_id || data.stepId) as string;
            const mode = (data.mode || "code_and_messages") as
              | "code_and_messages"
              | "messages_only";
            if (stepId && bridge) {
              await bridge.rewindToStep(stepId, mode);
            }
            return;
          }
          if (action === "deploy_project") {
            const modeRaw = typeof data.mode === "string" ? data.mode.trim().toLowerCase() : "initial";
            const customDomain =
              typeof data.custom_domain === "string"
                ? data.custom_domain.trim()
                : typeof data.customDomain === "string"
                ? data.customDomain.trim()
                : "";
            const modelName = data.model as string | undefined;
            if (modelName) {
              await bridge.setModel(modelName);
            }
            const explicitEffort =
              typeof data.reasoning_effort === "string" && data.reasoning_effort.trim()
                ? data.reasoning_effort.trim()
                : undefined;
            const effectiveEffort = await modelsService.resolveEffectiveReasoningEffort(
              modelName || bridge.getActiveModel(),
              explicitEffort
            );
            if (effectiveEffort) {
              await bridge.setReasoningEffort(effectiveEffort);
            }

            let slashCmd = "/deploy";
            let displayLabel = "Deploy application";
            if (modeRaw === "redeploy") {
              slashCmd = "/deploy redeploy";
              displayLabel = "Redeploy latest changes";
            } else if (modeRaw === "reconfigure") {
              slashCmd = "/deploy reconfigure";
              displayLabel = "Configure deployment platform";
            } else if (modeRaw === "custom_domain" && customDomain) {
              slashCmd = `/deploy domain ${customDomain}`;
              displayLabel = `Connect custom domain ${customDomain}`;
            } else if (modeRaw === "verify_domain") {
              slashCmd = customDomain
                ? `/deploy verify-domain ${customDomain}`
                : "/deploy verify-domain current";
              displayLabel = customDomain
                ? `Verify custom domain ${customDomain}`
                : "Verify custom domain DNS & SSL";
            }

            await bridge.prompt(slashCmd, { displayText: displayLabel });
            return;
          }


          const promptText = (data.prompt as string)?.trim() || "";
          const rawImages = Array.isArray(data.images) ? (data.images as unknown[]) : [];
          const rawVideos = Array.isArray(data.videos) ? (data.videos as unknown[]) : [];
          const rawFiles = Array.isArray(data.files) ? (data.files as unknown[]) : [];

          const images = rawImages.filter(
            (item): item is { data: string; mimeType: string } =>
              item !== null &&
              typeof item === "object" &&
              "data" in item &&
              typeof (item as Record<string, unknown>).data === "string" &&
              "mimeType" in item &&
              typeof (item as Record<string, unknown>).mimeType === "string"
          );
          const videos = rawVideos.filter(
            (
              item
            ): item is {
              name: string;
              data?: string;
              path?: string;
              mimeType?: string;
              size?: number;
              thumbnailUrl?: string;
            } =>
              item !== null &&
              typeof item === "object" &&
              "name" in item &&
              typeof (item as Record<string, unknown>).name === "string" &&
              (("data" in item && typeof (item as Record<string, unknown>).data === "string") ||
                ("path" in item && typeof (item as Record<string, unknown>).path === "string"))
          );
          const files = rawFiles.filter(
            (
              item
            ): item is {
              name: string;
              content?: string;
              data?: string;
              path?: string;
              mimeType?: string;
              size?: number;
            } =>
              item !== null &&
              typeof item === "object" &&
              "name" in item &&
              typeof (item as Record<string, unknown>).name === "string" &&
              (("content" in item &&
                typeof (item as Record<string, unknown>).content === "string") ||
                ("data" in item && typeof (item as Record<string, unknown>).data === "string") ||
                ("path" in item && typeof (item as Record<string, unknown>).path === "string"))
          );

          if (promptText || images.length > 0 || videos.length > 0 || files.length > 0) {
            const modelName = data.model as string | undefined;
            if (modelName) {
              await bridge.setModel(modelName);
            }
            const explicitPromptEffort =
              typeof data.reasoning_effort === "string" && data.reasoning_effort.trim()
                ? data.reasoning_effort.trim()
                : undefined;
            const effectivePromptEffort = await modelsService.resolveEffectiveReasoningEffort(
              modelName || bridge.getActiveModel(),
              explicitPromptEffort
            );
            if (effectivePromptEffort) {
              await bridge.setReasoningEffort(effectivePromptEffort);
            }
            const activePromptProjectPath = bridge.getActiveProjectPath();
            if (promptText && activePromptProjectPath) {
              void projectManager
                .recordInitialPrompt(activePromptProjectPath, promptText)
                .then((recorded) => {
                  if (recorded && ws.data.activeProjectName) {
                    companyService.scheduleContextSync(
                      activePromptProjectPath,
                      ws.data.activeProjectName,
                      undefined,
                      250
                    );
                  }
                })
                .catch(() => {});
            }
            await bridge.prompt(promptText, {
              images: images.length > 0 ? images : undefined,
              videos: videos.length > 0 ? videos : undefined,
              files: files.length > 0 ? files : undefined,
            });
          }
        } catch (err) {
          ws.send(
            JSON.stringify({
              type: "assistant_error",
              error: "Prompt execution error",
              message: err instanceof Error ? err.message : String(err),
            })
          );
        }
      };

      ws.data.messageQueue = (ws.data.messageQueue ?? Promise.resolve())
        .then(processMessage)
        .catch((err) => {
          console.error("[WebSocket] Uncaught queue error:", err);
        });
    },
    close(ws) {
      console.log("[WebSocket] Client disconnected");
      ws.data.unsubscribeDevServer?.();
      if (ws.data.send) {
        activeSockets.delete(ws.data.send);
      }
      if (ws.data.authSessionId) {
        const set = authSessionSockets.get(ws.data.authSessionId);
        if (set) {
          set.delete(ws);
          if (set.size === 0) authSessionSockets.delete(ws.data.authSessionId);
        }
      }
      const closingProject = ws.data.activeProjectName;
      if (closingProject) {
        if (activeBridges.get(closingProject) === ws.data.bridge) {
          activeBridges.delete(closingProject);
        }
        if (ws.data.isExplicitClose) {
          projectManager
            .getProject(closingProject)
            .then(async (proj) => {
              await devServerManager.stopDevServer(proj.path);
            })
            .catch(() => {});
        } else {
          const timer = setTimeout(() => {
            projectCleanupTimers.delete(closingProject);
            if (!activeBridges.has(closingProject)) {
              projectManager
                .getProject(closingProject)
                .then(async (proj) => {
                  await devServerManager.stopDevServer(proj.path);
                })
                .catch(() => {});
            }
          }, 4000);
          projectCleanupTimers.set(closingProject, timer);
        }
      }
      if (ws.data.bridge) {
        liveSessionBridges.delete(ws.data.bridge);
      }
      ws.data.bridge?.dispose().catch(() => {});
    },
  };
}
