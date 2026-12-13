import * as crypto from "node:crypto";
import * as fsSync from "node:fs";
import * as path from "node:path";
import { getLocalProxyBearerToken } from "./crbn-gateway-sync";
import { LOCAL_ENGINEERING_UUID, ROLE_ALIASES } from "./templates";

const PRIVILEGED_LOCAL_ONLY_ROLES: ReadonlySet<string> = new Set([
  "founder",
  "human",
  "admin",
  "engineering",
]);

const SORTED_ALIAS_ENTRIES = Object.entries(ROLE_ALIASES).sort(
  (a, b) => b[0].length - a[0].length
);

interface RosterSidecarShape {
  agents?: Array<{ id?: string; slug?: string; workflowId?: string }>;
  agentSpecs?: Record<string, unknown>;
}

function matchKnownPrivilegedRole(clean: string): string | null {
  if (clean === LOCAL_ENGINEERING_UUID) return "engineering";
  for (const priv of PRIVILEGED_LOCAL_ONLY_ROLES) {
    if (clean === priv || clean.startsWith(`${priv}-`)) {
      return priv;
    }
  }
  return null;
}

export function resolveProjectAgentRole(
  rawRole?: string | null,
  projectPath?: string | null
): string {
  const clean = (rawRole || "").trim().toLowerCase();
  if (!clean) return "ops";

  const priv = matchKnownPrivilegedRole(clean);
  if (priv) return priv;

  if (projectPath) {
    const sidecarPath = path.join(projectPath, ".80degrees_company.json");
    if (fsSync.existsSync(sidecarPath)) {
      try {
        const parsed = JSON.parse(fsSync.readFileSync(sidecarPath, "utf-8")) as RosterSidecarShape;
        const agents = Array.isArray(parsed.agents) ? parsed.agents : [];
        const specKeys =
          parsed.agentSpecs && typeof parsed.agentSpecs === "object" && !Array.isArray(parsed.agentSpecs)
            ? Object.keys(parsed.agentSpecs)
            : [];

        // 1. Exact match on roster id, workflowId, slug, or agentSpecs key
        for (const ag of agents) {
          const agId = typeof ag?.id === "string" ? ag.id.trim() : "";
          if (!agId) continue;
          if (
            agId.toLowerCase() === clean ||
            (typeof ag.workflowId === "string" && ag.workflowId.trim().toLowerCase() === clean) ||
            (typeof ag.slug === "string" && ag.slug.trim().toLowerCase() === clean)
          ) {
            return agId.toLowerCase();
          }
        }
        const exactSpecKey = specKeys.find((k) => k.trim().toLowerCase() === clean);
        if (exactSpecKey) {
          return exactSpecKey.trim().toLowerCase();
        }

        // 2. Longest-prefix match against known roster IDs & spec keys (handles `${agent.id}-${agentaSlugSuffix}`
        //    regardless of whether the random suffix contains digits or pure letters)
        const knownIds = Array.from(
          new Set(
            [
              ...agents.map((a) => (typeof a?.id === "string" ? a.id.trim().toLowerCase() : "")),
              ...specKeys.map((k) => k.trim().toLowerCase()),
            ].filter(Boolean)
          )
        ).sort((a, b) => b.length - a.length);

        for (const knownId of knownIds) {
          if (clean.startsWith(`${knownId}-`)) {
            return knownId;
          }
        }
      } catch {}
    }
  }

  if (Object.hasOwn(ROLE_ALIASES, clean)) return ROLE_ALIASES[clean]!;
  for (const [alias, target] of SORTED_ALIAS_ENTRIES) {
    if (clean.startsWith(`${alias}-`)) return target;
  }
  return clean;
}

export function canonicalizeRemoteAgentRole(
  rawRole?: string | null,
  projectPath?: string | null
): string {
  return resolveProjectAgentRole(rawRole, projectPath);
}

export function isPrivilegedLocalOnlyRole(rawRole?: string | null): boolean {
  const clean = (rawRole || "").trim().toLowerCase();
  if (!clean) return false;
  return matchKnownPrivilegedRole(clean) !== null;
}

export function signWorkspaceAgentIdentity(params: {
  project: string;
  role: string;
}): string {
  const projectKey = params.project.trim().toLowerCase();
  const roleKey = canonicalizeRemoteAgentRole(params.role);
  const secret = getLocalProxyBearerToken();
  return crypto
    .createHmac("sha256", secret)
    .update(`crbn-agent-id:v1:${projectKey}:${roleKey}`)
    .digest("hex");
}

export interface RemoteWorkspaceActorVerdict {
  allowed: boolean;
  canonicalRole: string;
  reason?: string;
}

export function verifyRemoteWorkspaceActor(params: {
  expectedProject: string;
  projectPath?: string | null;
  requestedProject?: string | null;
  actorAgentId?: string | null;
  agentSig?: string | null;
  requireSignature?: boolean;
}): RemoteWorkspaceActorVerdict {
  const expectedProj = params.expectedProject.trim().toLowerCase();
  const requestedProj = (params.requestedProject || "").trim().toLowerCase();
  if (requestedProj && requestedProj !== expectedProj) {
    return {
      allowed: false,
      canonicalRole: "ops",
      reason: `Cross-project workspace tool call refused: token belongs to '${params.expectedProject}', not '${params.requestedProject}'.`,
    };
  }

  const rawActor = (params.actorAgentId || "ops").trim();
  const canonicalRole = resolveProjectAgentRole(rawActor, params.projectPath);
  if (isPrivilegedLocalOnlyRole(rawActor) || isPrivilegedLocalOnlyRole(canonicalRole)) {
    return {
      allowed: false,
      canonicalRole,
      reason: `Access denied: privileged local role '${rawActor}' cannot be assumed over the remote workspace bridge.`,
    };
  }

  const providedSig = (params.agentSig || "").trim().toLowerCase();
  const mustVerifySig =
    Boolean(providedSig) ||
    params.requireSignature === true ||
    process.env.CRBN_REQUIRE_AGENT_IDENTITY_SIG === "true";

  if (mustVerifySig) {
    if (!providedSig) {
      return {
        allowed: false,
        canonicalRole,
        reason: `Access denied: missing signed agent identity for role '${canonicalRole}'.`,
      };
    }
    const expectedSig = signWorkspaceAgentIdentity({
      project: params.expectedProject,
      role: canonicalRole,
    });
    const a = Buffer.from(providedSig, "utf-8");
    const b = Buffer.from(expectedSig, "utf-8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return {
        allowed: false,
        canonicalRole,
        reason: `Access denied: invalid or forged agent identity signature for role '${rawActor}'.`,
      };
    }
  }

  return {
    allowed: true,
    canonicalRole,
  };
}
