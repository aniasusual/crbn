import * as path from "node:path";
import {
  LocalWorkspaceExecutor,
  type WorkspaceMutationNotice,
  type WorkspaceToolName,
} from "./local-workspace-executor";
import { logCompany } from "./logger";

import { verifyRemoteWorkspaceActor } from "./workspace-identity-auth";
export interface WorkspaceTunnelConnectionConfig {
  gatewayBaseUrl: string;
  bearerToken: string;
  projectPath: string;
  projectName: string;
  agentaProjectId?: string;
  agentaAuthHeader?: string;
  backendBaseUrl?: string;
  jobFirstWaitMs?: number;
  onToolRequestObserved?: (toolName: string) => void;
  onFileMutated?: (notice: WorkspaceMutationNotice) => void | Promise<void>;
  onLlmUsageObserved?: (usage: ObservedGatewayLlmUsage) => void | Promise<void>;
  onConnected?: (info: { projectPath: string; projectName: string }) => void | Promise<void>;
}

export interface ObservedGatewayLlmUsage {
  eventId?: string;
  projectPath: string;
  projectName: string;
  agentId: string;
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number;
  timestamp: number;
}

export interface GatewayBudgetPolicySyncState {
  blocked: boolean;
  reason: string;
  dailySpendUsd?: number;
  capUsd?: number;
}

interface IncomingToolRequestFrame {
  type: "tool_request";
  callId: string;
  project?: string;
  agentId?: string;
  agentSig?: string;
  tool: string;
  input?: Record<string, unknown>;
  acceptAsyncJob?: boolean;
  idempotencyKey?: string;
}
const INITIAL_RECONNECT_MS = 500;
const MAX_RECONNECT_MS = 5000;

function toWebSocketBaseUrl(httpUrl: string): string {
  const trimmed = httpUrl.trim().replace(/\/+$/, "");
  if (trimmed.startsWith("wss://") || trimmed.startsWith("ws://")) {
    return trimmed;
  }
  if (trimmed.startsWith("https://")) {
    return "wss://" + trimmed.slice("https://".length);
  }
  if (trimmed.startsWith("http://")) {
    return "ws://" + trimmed.slice("http://".length);
  }
  return `ws://${trimmed}`;
}

class SingleProjectWorkspaceTunnel {
  private ws: WebSocket | null = null;
  private stopped = false;
  private reconnectDelayMs = INITIAL_RECONNECT_MS;
  private reconnectTimer: Timer | null = null;
  private connected = false;
  private config: WorkspaceTunnelConnectionConfig;

  constructor(config: WorkspaceTunnelConnectionConfig) {
    this.config = { ...config };
  }

  get isConnected(): boolean {
    return this.connected && this.ws?.readyState === WebSocket.OPEN;
  }

  matchesConfig(next: WorkspaceTunnelConnectionConfig): boolean {
    return (
      this.config.gatewayBaseUrl === next.gatewayBaseUrl &&
      this.config.bearerToken === next.bearerToken &&
      this.config.projectName === next.projectName &&
      path.resolve(this.config.projectPath) === path.resolve(next.projectPath)
    );
  }

  updateMutableMetadata(next: WorkspaceTunnelConnectionConfig): void {
    this.config.agentaProjectId = next.agentaProjectId ?? this.config.agentaProjectId;
    this.config.agentaAuthHeader = next.agentaAuthHeader ?? this.config.agentaAuthHeader;
    this.config.backendBaseUrl = next.backendBaseUrl ?? this.config.backendBaseUrl;
    this.config.jobFirstWaitMs = next.jobFirstWaitMs ?? this.config.jobFirstWaitMs;
    if (next.onToolRequestObserved) {
      this.config.onToolRequestObserved = next.onToolRequestObserved;
    }
    if (next.onFileMutated) {
      this.config.onFileMutated = next.onFileMutated;
    }
    if (next.onLlmUsageObserved) {
      this.config.onLlmUsageObserved = next.onLlmUsageObserved;
    }
    if (next.onConnected) {
      this.config.onConnected = next.onConnected;
    }
  }

  sendBudgetPolicySync(state: GatewayBudgetPolicySyncState): boolean {
    if (!this.isConnected || !this.ws) return false;
    try {
      this.ws.send(
        JSON.stringify({
          type: "budget_policy_sync",
          project: this.config.projectName,
          blocked: state.blocked,
          reason: state.reason,
          ...(typeof state.dailySpendUsd === "number"
            ? { dailySpendUsd: state.dailySpendUsd }
            : {}),
          ...(typeof state.capUsd === "number" ? { capUsd: state.capUsd } : {}),
        })
      );
      return true;
    } catch {
      return false;
    }
  }

  start(): Promise<boolean> {
    this.stopped = false;
    return this.connectOnce();
  }

  stop(): void {
    this.stopped = true;
    this.connected = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const current = this.ws;
    this.ws = null;
    if (current) {
      try {
        current.close(1000, "Workspace closed");
      } catch {}
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 2, MAX_RECONNECT_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) {
        void this.connectOnce();
      }
    }, delay);
    if (typeof this.reconnectTimer.unref === "function") {
      this.reconnectTimer.unref();
    }
  }

  private connectOnce(): Promise<boolean> {
    if (this.stopped) return Promise.resolve(false);
    const wsBase = toWebSocketBaseUrl(this.config.gatewayBaseUrl);
    const wsUrl = `${wsBase}/ws/workspace?project=${encodeURIComponent(
      this.config.projectName
    )}&token=${encodeURIComponent(this.config.bearerToken)}`;

    const { promise, resolve } = Promise.withResolvers<boolean>();
    let settled = false;
    const settle = (ok: boolean) => {
      if (!settled) {
        settled = true;
        resolve(ok);
      }
    };

    let socket: WebSocket;
    try {
      socket = new WebSocket(wsUrl, {
        headers: {
          Authorization: `Bearer ${this.config.bearerToken}`,
        },
      } as unknown as string[]);
    } catch (err) {
      logCompany("WorkspaceTunnel", "Failed constructing WebSocket:", err);
      this.scheduleReconnect();
      settle(false);
      return promise;
    }

    this.ws = socket;

    socket.addEventListener("open", () => {
      if (this.stopped || this.ws !== socket) {
        try {
          socket.close(1000, "Stopped");
        } catch {}
        settle(false);
        return;
      }
      this.connected = true;
      this.reconnectDelayMs = INITIAL_RECONNECT_MS;
      settle(true);
      void Promise.resolve(
        this.config.onConnected?.({
          projectPath: this.config.projectPath,
          projectName: this.config.projectName,
        })
      ).catch(() => {});
    });

    socket.addEventListener("message", (event) => {
      if (this.stopped || this.ws !== socket) return;
      let payload: Record<string, unknown> | null = null;
      try {
        const text =
          typeof event.data === "string"
            ? event.data
            : Buffer.from(event.data as ArrayBuffer).toString("utf-8");
        payload = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return;
      }
      if (!payload || typeof payload !== "object") return;

      if (payload.type === "ping") {
        try {
          socket.send(JSON.stringify({ type: "pong", ts: Date.now() }));
        } catch {}
        return;
      }

      if (payload.type === "llm_usage") {
        const promptTokens = Math.max(0, Number(payload.promptTokens ?? 0) || 0);
        const completionTokens = Math.max(0, Number(payload.completionTokens ?? 0) || 0);
        const totalTokens =
          Math.max(0, Number(payload.totalTokens ?? 0) || 0) ||
          promptTokens + completionTokens;
        const costUsd =
          typeof payload.costUsd === "number" && Number.isFinite(payload.costUsd)
            ? Math.max(0, payload.costUsd)
            : 0;
        void Promise.resolve(
          this.config.onLlmUsageObserved?.({
            eventId: typeof payload.eventId === "string" ? payload.eventId : undefined,
            projectPath: this.config.projectPath,
            projectName: this.config.projectName,
            agentId:
              typeof payload.agentId === "string" && payload.agentId.trim()
                ? payload.agentId.trim()
                : "ops",
            provider:
              typeof payload.provider === "string" && payload.provider.trim()
                ? payload.provider.trim()
                : "unknown",
            model:
              typeof payload.model === "string" && payload.model.trim()
                ? payload.model.trim()
                : "unknown",
            promptTokens,
            completionTokens,
            totalTokens,
            costUsd,
            timestamp:
              typeof payload.timestamp === "number" && Number.isFinite(payload.timestamp)
                ? payload.timestamp
                : Date.now(),
          })
        ).catch(() => {});
        return;
      }

      if (payload.type === "tool_request" && typeof payload.callId === "string") {
        void this.handleToolRequest(socket, payload as unknown as IncomingToolRequestFrame);
      }
    });

    socket.addEventListener("close", (ev) => {
      if (this.ws === socket) {
        this.ws = null;
        this.connected = false;
      }
      settle(false);
      if (!this.stopped && ev.code !== 4000) {
        this.scheduleReconnect();
      }
    });

    socket.addEventListener("error", () => {
      settle(false);
    });

    return promise;
  }

  private async handleToolRequest(
    socket: WebSocket,
    frame: IncomingToolRequestFrame
  ): Promise<void> {
    const toolName = (frame.tool || "").trim() as WorkspaceToolName;
    this.config.onToolRequestObserved?.(toolName);

    const actorCheck = verifyRemoteWorkspaceActor({
      expectedProject: this.config.projectName,
      projectPath: this.config.projectPath,
      requestedProject: frame.project,
      actorAgentId: frame.agentId || "ops",
      agentSig: frame.agentSig,
    });
    if (!actorCheck.allowed) {
      if (socket.readyState === WebSocket.OPEN) {
        try {
          socket.send(
            JSON.stringify({
              type: "tool_response",
              callId: frame.callId,
              result: {
                ok: false,
                isError: true,
                error: actorCheck.reason || "Unauthorized remote agent identity.",
                content: [
                  {
                    type: "text",
                    text: actorCheck.reason || "Unauthorized remote agent identity.",
                  },
                ],
              },
            })
          );
        } catch {}
      }
      return;
    }

    const executor = new LocalWorkspaceExecutor({
      projectPath: this.config.projectPath,
      projectName: this.config.projectName,
      agentaProjectId: this.config.agentaProjectId,
      agentaAuthHeader: this.config.agentaAuthHeader,
      backendBaseUrl: this.config.backendBaseUrl,
      jobFirstWaitMs: this.config.jobFirstWaitMs,
      onFileMutated: this.config.onFileMutated,
    });

    const result = await executor.execute({
      tool: toolName,
      input: frame.input && typeof frame.input === "object" ? frame.input : {},
      actorAgentId: actorCheck.canonicalRole,
      acceptAsyncJob: Boolean(frame.acceptAsyncJob),
      idempotencyKey:
        typeof frame.idempotencyKey === "string" ? frame.idempotencyKey : undefined,
    });
    if (socket.readyState === WebSocket.OPEN) {
      try {
        socket.send(
          JSON.stringify({
            type: "tool_response",
            callId: frame.callId,
            result,
          })
        );
      } catch {}
    }
  }
}

export class WorkspaceTunnelManager {
  private readonly tunnels = new Map<string, SingleProjectWorkspaceTunnel>();
  private globalMutationListener?: (notice: WorkspaceMutationNotice) => void | Promise<void>;
  private globalLlmUsageListener?: (usage: ObservedGatewayLlmUsage) => void | Promise<void>;
  private globalConnectedListener?: (info: {
    projectPath: string;
    projectName: string;
  }) => void | Promise<void>;

  setGlobalMutationListener(
    listener?: (notice: WorkspaceMutationNotice) => void | Promise<void>
  ): void {
    this.globalMutationListener = listener;
  }

  setGlobalLlmUsageListener(
    listener?: (usage: ObservedGatewayLlmUsage) => void | Promise<void>
  ): void {
    this.globalLlmUsageListener = listener;
  }

  setGlobalConnectedListener(
    listener?: (info: { projectPath: string; projectName: string }) => void | Promise<void>
  ): void {
    this.globalConnectedListener = listener;
  }

  sendBudgetPolicySync(
    projectPath: string,
    state: GatewayBudgetPolicySyncState
  ): boolean {
    const tunnel = this.tunnels.get(path.resolve(projectPath));
    if (!tunnel) return false;
    return tunnel.sendBudgetPolicySync(state);
  }

  async ensureConnected(config: WorkspaceTunnelConnectionConfig): Promise<boolean> {
    const key = path.resolve(config.projectPath);
    const mergedConfig: WorkspaceTunnelConnectionConfig = {
      ...config,
      onFileMutated: config.onFileMutated ?? this.globalMutationListener,
      onLlmUsageObserved: config.onLlmUsageObserved ?? this.globalLlmUsageListener,
      onConnected: config.onConnected ?? this.globalConnectedListener,
    };
    const existing = this.tunnels.get(key);
    if (existing) {
      if (existing.matchesConfig(mergedConfig)) {
        existing.updateMutableMetadata(mergedConfig);
        if (existing.isConnected) return true;
        return await existing.start();
      }
      existing.stop();
      this.tunnels.delete(key);
    }

    const tunnel = new SingleProjectWorkspaceTunnel(mergedConfig);
    this.tunnels.set(key, tunnel);
    return await tunnel.start();
  }

  disconnectProject(projectPath: string): void {
    const key = path.resolve(projectPath);
    const existing = this.tunnels.get(key);
    if (existing) {
      existing.stop();
      this.tunnels.delete(key);
    }
  }

  closeAll(): void {
    for (const tunnel of this.tunnels.values()) {
      tunnel.stop();
    }
    this.tunnels.clear();
  }
}

export const workspaceTunnelManager = new WorkspaceTunnelManager();
