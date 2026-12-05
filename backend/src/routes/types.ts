import type { AuthGatewayRouter } from "../../../pi-harness/packages/ai/src/auth-gateway/index";
import type {
  AuthenticatedUser,
  AuthService,
  VerifiedSession,
} from "../auth-service";
import type { AgentaSessionHint } from "../company/agenta-provisioner";
import type { DevServerManager } from "../dev-server";
import type { GithubService } from "../github-service";
import type { ModelsService } from "../models-service";
import type { PluginsService } from "../plugins-service";
import type { ProjectManager } from "../project-manager";
import type { SessionBridge } from "../session-bridge";
import type { UpdateService } from "../update-service";

export interface WsData {
  bridge?: SessionBridge;
  activeProjectName?: string;
  unsubscribeDevServer?: () => void;
  messageQueue?: Promise<void>;
  send?: (msg: Record<string, unknown>) => void;
  isExplicitClose?: boolean;
  authenticatedUser?: AuthenticatedUser;
  authSessionId?: string;
}

export interface ServerRequestIpSource {
  port?: number;
  requestIP?: (r: Request) => { address?: string } | null;
}

export interface BackendRouteContext {
  corsHeaders: Record<string, string>;
  devServerManager: DevServerManager;
  projectManager: ProjectManager;
  modelsService: ModelsService;
  githubService: GithubService;
  pluginsService: PluginsService;
  updateService: UpdateService;
  authService: AuthService;
  requestAuthSessions: WeakMap<Request, VerifiedSession>;
  authSessionSockets: Map<string, Set<{ close: () => void }>>;
  activeSockets: Set<(msg: Record<string, unknown>) => void>;
  activeBridges: Map<string, SessionBridge>;
  liveSessionBridges: Set<SessionBridge>;
  projectCleanupTimers: Map<string, Timer>;
  isAuthEnforced: () => boolean;
  resolveClientIp: (req: Request, srv: ServerRequestIpSource) => string;
  verifyInternalLlmProxyAuth: (req: Request, pathname: string) => boolean;
  getOAuthLlmGatewayRouter: () => Promise<AuthGatewayRouter>;
  extractAgentaSessionHint: (req: Request) => AgentaSessionHint | undefined;
  notifyBridgesOfProviderChange: (providerId: string) => Promise<void>;
}
