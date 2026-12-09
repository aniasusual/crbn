import * as fsSync from "node:fs";
import * as path from "node:path";
import type {
  ExtensionAPI,
  ExtensionFactory,
} from "../../pi-harness/packages/coding-agent/src/index";
import { executeBash } from "../../pi-harness/packages/coding-agent/src/exec/bash-executor";
import { probeDeploymentUrl } from "./company/product-truth";
import {
  applyDeployCredentialsToProcessEnv,
  buildDeployEnvShellPrefix,
  listDeployCredentialStatus,
  redactDeploySecrets,
  saveDeployCredentials,
} from "./deploy-credentials-service";
import type {
  CustomDomainRecord,
  DeploymentServiceRecord,
  DnsRecordInstruction,
  ProjectDeploymentInfo,
  ProjectInfo,
} from "./project-manager";
import { getAugmentedEnv } from "./runtime-env";

export interface DeployCredentialKeySpec {
  env_key: string;
  label: string;
  token_url?: string;
  placeholder?: string;
  instructions?: string;
}

export interface DeployCredentialRequestPayload {
  provider: string;
  tier?: string;
  keys: DeployCredentialKeySpec[];
}

export interface DeployCredentialResponsePayload {
  cancelled?: boolean;
  scope?: "global" | "project";
  values?: Record<string, string>;
}

export interface DeploymentExtensionOptions {
  getProjectPath: () => string;
  getSessionId?: () => string | null;
  getExistingDeployment?: (projectName: string) => Promise<ProjectDeploymentInfo | null>;
  requestCredentials: (
    payload: DeployCredentialRequestPayload
  ) => Promise<DeployCredentialResponsePayload | undefined>;
  onDeploymentRegistered: (params: {
    projectPath: string;
    projectName: string;
    deployment: ProjectDeploymentInfo;
  }) => Promise<ProjectInfo>;
  probeUrl?: typeof probeDeploymentUrl;
}

const VALID_ENV_KEY_RE = /^[A-Z][A-Z0-9_]{1,63}$/;

function parseAndValidatePublicUrl(rawUrl: string, fieldName: string): string {
  let parsed: URL;
  try {
    const trimmed = rawUrl.trim();
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    parsed = new URL(withProto);
  } catch {
    throw new Error(`Invalid URL for ${fieldName}: "${rawUrl}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${fieldName} must use https:// or http://`);
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "example.com" ||
    host.endsWith(".example.com") ||
    host.endsWith(".local")
  ) {
    throw new Error(
      `${fieldName} ("${rawUrl}") points to a local or placeholder host. Register only real public cloud URLs.`
    );
  }
  return parsed.toString().replace(/\/$/, "");
}

async function resolveCurrentGitHead(projectPath: string): Promise<string | null> {
  if (!fsSync.existsSync(path.join(projectPath, ".git"))) return null;
  try {
    const proc = Bun.spawn(["git", "rev-parse", "HEAD"], {
      cwd: projectPath,
      stdout: "pipe",
      stderr: "ignore",
      env: getAugmentedEnv({ GIT_TERMINAL_PROMPT: "0" }),
    });
    const out = (await new Response(proc.stdout).text().catch(() => "")).trim();
    const code = await proc.exited;
    return code === 0 && out ? out : null;
  } catch {
    return null;
  }
}

export function createDeploymentExtension(
  options: DeploymentExtensionOptions
): ExtensionFactory {
  const probeFn = options.probeUrl ?? probeDeploymentUrl;

  return (pi: ExtensionAPI) => {
    const z = pi.zod;
    pi.on("tool_result", (event) => {
      const projectName = path.basename(options.getProjectPath());
      let modified = false;
      const nextContent = event.content.map((block) => {
        if (block.type !== "text" || typeof block.text !== "string") {
          return block;
        }
        const scrubbed = redactDeploySecrets(projectName, block.text);
        if (scrubbed !== block.text) {
          modified = true;
          return { ...block, text: scrubbed };
        }
        return block;
      });
      return modified ? { content: nextContent } : undefined;
    });


    pi.registerTool({
      name: "deployment_credentials",
      label: "Deployment Credentials",
      description:
        "Check or securely request cloud deployment and database API tokens (Vercel, Railway, Cloudflare, Render, Netlify, Supabase, Neon, Fly.io, Expo). Tokens entered by the user are saved with 0600 permissions outside the git repository and injected automatically into your bash shell environment without exposing secret values in chat history.",
      parameters: z.object({
        action: z
          .enum(["list", "request"])
          .describe("'list' to check already-configured tokens and logged-in CLIs; 'request' to prompt the user via a masked credential card"),
        provider: z
          .string()
          .optional()
          .describe("Display name of the target platform when action is 'request' (e.g. 'Vercel', 'Railway', 'Supabase')"),
        tier: z
          .string()
          .optional()
          .describe("Optional tier label shown on the credential card (e.g. 'Frontend Hosting', 'Full-Stack App & Postgres')"),
        keys: z
          .array(
            z.object({
              env_key: z
                .string()
                .describe("Uppercase environment variable name (e.g. 'VERCEL_TOKEN', 'RAILWAY_TOKEN', 'CLOUDFLARE_API_TOKEN', 'SUPABASE_ACCESS_TOKEN', 'NEON_API_KEY')"),
              label: z
                .string()
                .describe("Human-readable field label (e.g. 'Vercel Access Token')"),
              token_url: z
                .string()
                .optional()
                .describe("Official HTTPS dashboard URL where the user creates this token in 1 click"),
              placeholder: z.string().optional(),
              instructions: z
                .string()
                .optional()
                .describe("Concise 1-sentence instruction for creating the token"),
            })
          )
          .optional()
          .describe("Required when action is 'request': one or more secret environment keys to collect"),
      }),
      execute: async (_toolCallId, rawParams) => {
        const rec =
          rawParams && typeof rawParams === "object"
            ? (rawParams as Record<string, unknown>)
            : {};
        const action = rec.action === "request" ? "request" : "list";
        const projectPath = options.getProjectPath();
        const projectName = path.basename(projectPath);

        if (action === "list") {
          const status = await listDeployCredentialStatus(projectName);
          const envLines =
            status.configuredEnvKeys.length > 0
              ? status.configuredEnvKeys.map(
                  (e) => `- \`${e.envKey}\`: configured (${e.scope})`
                )
              : ["- None saved yet"];
          const cliLines =
            status.authenticatedClis.length > 0
              ? status.authenticatedClis.map(
                  (c) =>
                    `- \`${c.cli}\` (${c.provider}): authenticated${
                      c.account ? ` as ${c.account}` : ""
                    }`
                )
              : ["- No pre-authenticated host deploy CLIs detected"];

          return {
            content: [
              {
                type: "text",
                text: [
                  "### Deployment Authentication Status",
                  "**Configured Shell Environment Tokens (available in `bash` as `$KEY`):**",
                  ...envLines,
                  "",
                  "**Authenticated Host CLIs:**",
                  ...cliLines,
                ].join("\n"),
              },
            ],
          };
        }

        const provider =
          typeof rec.provider === "string" && rec.provider.trim()
            ? rec.provider.trim()
            : "Cloud Provider";
        const tier =
          typeof rec.tier === "string" && rec.tier.trim() ? rec.tier.trim() : undefined;
        const rawKeys = Array.isArray(rec.keys) ? rec.keys : [];
        const validKeys: DeployCredentialKeySpec[] = [];

        for (const item of rawKeys) {
          if (!item || typeof item !== "object") continue;
          const k = item as Record<string, unknown>;
          const envKey =
            typeof k.env_key === "string" ? k.env_key.trim().toUpperCase() : "";
          if (!VALID_ENV_KEY_RE.test(envKey)) {
            return {
              content: [
                {
                  type: "text",
                  text: `Invalid env_key "${String(k.env_key || "")}". Use uppercase letters, digits, and underscores (e.g. VERCEL_TOKEN).`,
                },
              ],
              isError: true,
            };
          }
          let tokenUrl: string | undefined;
          if (typeof k.token_url === "string" && k.token_url.trim()) {
            try {
              const u = new URL(k.token_url.trim());
              if (u.protocol === "https:") tokenUrl = u.toString();
            } catch {}
          }
          validKeys.push({
            env_key: envKey,
            label:
              typeof k.label === "string" && k.label.trim()
                ? k.label.trim()
                : `${provider} (${envKey})`,
            ...(tokenUrl ? { token_url: tokenUrl } : {}),
            ...(typeof k.placeholder === "string" && k.placeholder.trim()
              ? { placeholder: k.placeholder.trim() }
              : {}),
            ...(typeof k.instructions === "string" && k.instructions.trim()
              ? { instructions: k.instructions.trim() }
              : {}),
          });
        }

        if (validKeys.length === 0) {
          return {
            content: [
              {
                type: "text",
                text: "deployment_credentials(request) requires at least one entry in `keys`.",
              },
            ],
            isError: true,
          };
        }

        const response = await options.requestCredentials({
          provider,
          ...(tier ? { tier } : {}),
          keys: validKeys,
        });

        if (!response || response.cancelled || !response.values) {
          return {
            content: [
              {
                type: "text",
                text: `User dismissed the ${provider} credential dialog. Ask if they prefer a different deployment platform or browser CLI login.`,
              },
            ],
          };
        }

        const scope = response.scope === "project" ? "project" : "global";
        const { savedKeys } = await saveDeployCredentials({
          projectName,
          values: response.values,
          scope,
        });

        applyDeployCredentialsToProcessEnv(projectName);
        const activeSessionId = options.getSessionId?.() ?? undefined;
        await executeBash(buildDeployEnvShellPrefix(projectName), {
          cwd: projectPath,
          sessionKey: activeSessionId,
          timeout: 3000,
        }).catch(() => {});
        if (savedKeys.length === 0) {
          return {
            content: [
              {
                type: "text",
                text: `No non-empty token values were submitted for ${provider}.`,
              },
            ],
          };
        }

        return {
          content: [
            {
              type: "text",
              text: `Configured ${savedKeys.map((k) => `\`$${k}\``).join(", ")} in your bash shell environment (${scope} scope; secret values redacted). Proceed with non-interactive deployment.`,
            },
          ],
        };
      },
    });

    pi.registerTool({
      name: "register_deployment",
      label: "Register Live Deployment",
      description:
        "Persist verified live deployment URLs, platform dashboard links, and custom domain / DNS records to the workspace UI header. Call this after deploying or attaching/verifying a custom domain so the user gets 1-click Live URL, Dashboard, DNS record copy, and Redeploy controls.",
      parameters: z.object({
        live_url: z
          .string()
          .optional()
          .describe("Primary public HTTPS URL of the deployed application (e.g. 'https://my-app.vercel.app' or 'https://my-app.up.railway.app'). Optional only when updating custom_domain on an already-registered deployment."),
        backend_url: z
          .string()
          .optional()
          .describe("Public HTTPS URL of the backend API if deployed as a separate service"),
        github_repo_url: z
          .string()
          .optional()
          .describe("GitHub repository URL if linked or pushed"),
        services: z
          .array(
            z.object({
              role: z
                .enum(["frontend", "backend", "database", "fullstack", "mobile"])
                .describe("Architecture tier served by this platform"),
              provider: z
                .string()
                .describe("Platform name (e.g. 'Vercel', 'Railway', 'Cloudflare', 'Render', 'Supabase', 'Neon', 'Expo')"),
              url: z
                .string()
                .optional()
                .describe("Public service URL if applicable"),
              dashboard_url: z
                .string()
                .optional()
                .describe("Direct URL to this project/service in the provider's web dashboard"),
              project_id: z
                .string()
                .optional()
                .describe("Provider project/service ID or slug for fast redeployments"),
            })
          )
          .optional()
          .describe("List of deployed services and their provider dashboard URLs"),
        custom_domain: z
          .object({
            domain: z
              .string()
              .describe("Custom domain or subdomain (e.g. 'app.acme.com' or 'acme.com')"),
            status: z
              .enum(["active", "pending_dns", "pending_ssl", "failed"])
              .describe("'active' once HTTPS resolves; 'pending_dns' when waiting on user DNS records; 'pending_ssl' while certificate provisions"),
            provider: z.string().optional(),
            dns_records: z
              .array(
                z.object({
                  type: z.enum(["A", "AAAA", "CNAME", "TXT", "ALIAS"]),
                  name: z.string().describe("DNS host/name such as '@', 'www', 'app', or '_vercel'"),
                  value: z.string().describe("DNS target value such as '76.76.21.21' or 'cname.vercel-dns.com'"),
                  purpose: z.enum(["routing", "verification", "ssl"]).optional(),
                  verified: z.boolean().optional(),
                })
              )
              .optional()
              .describe("Exact DNS records the user needs to add at their registrar if status is pending_dns"),
          })
          .optional()
          .describe("Optional custom domain binding and DNS records"),
        clear_custom_domain: z
          .boolean()
          .optional()
          .describe("Set true to remove a previously registered custom domain"),
        notes: z.string().optional(),
      }),
      execute: async (_toolCallId, rawParams) => {
        const rec =
          rawParams && typeof rawParams === "object"
            ? (rawParams as Record<string, unknown>)
            : {};
        const projectPath = options.getProjectPath();
        const projectName = path.basename(projectPath);

        try {
          const existing =
            (await options.getExistingDeployment?.(projectName).catch(() => null)) ?? null;

          const rawLiveUrl =
            typeof rec.live_url === "string" && rec.live_url.trim()
              ? rec.live_url.trim()
              : existing?.provider_url || existing?.live_url || "";

          if (!rawLiveUrl) {
            return {
              content: [
                {
                  type: "text",
                  text: "register_deployment requires `live_url` when no prior deployment is registered for this project.",
                },
              ],
              isError: true,
            };
          }

          const providerBaseUrl = parseAndValidatePublicUrl(rawLiveUrl, "live_url");
          const backendUrl =
            typeof rec.backend_url === "string" && rec.backend_url.trim()
              ? parseAndValidatePublicUrl(rec.backend_url, "backend_url")
              : existing?.backend_url ?? null;
          const githubRepoUrl =
            typeof rec.github_repo_url === "string" && rec.github_repo_url.trim()
              ? parseAndValidatePublicUrl(rec.github_repo_url, "github_repo_url")
              : existing?.github_repo_url ?? null;

          const baseProbe = await probeFn(providerBaseUrl, { bypassCache: true });
          if (baseProbe.status === "unreachable") {
            return {
              content: [
                {
                  type: "text",
                  text: `Live URL probe failed for ${providerBaseUrl} (HTTP ${
                    baseProbe.http_status ?? "unreachable"
                  }). Verify deployment logs and wait for the service to respond before calling register_deployment.`,
                },
              ],
              isError: true,
            };
          }

          let customDomainRecord: CustomDomainRecord | null =
            rec.clear_custom_domain === true ? null : existing?.custom_domain ?? null;

          if (rec.custom_domain && typeof rec.custom_domain === "object") {
            const cd = rec.custom_domain as Record<string, unknown>;
            const cleanHost = String(cd.domain || "")
              .trim()
              .toLowerCase()
              .replace(/^https?:\/\//, "")
              .replace(/\/.*$/, "");
            if (!cleanHost || !cleanHost.includes(".") || cleanHost.endsWith(".local")) {
              throw new Error(`Invalid custom domain: "${String(cd.domain || "")}"`);
            }
            const domainUrl = parseAndValidatePublicUrl(`https://${cleanHost}`, "custom_domain");
            const domainProbe = await probeFn(domainUrl, { bypassCache: true });
            const requestedStatus =
              cd.status === "active" ||
              cd.status === "pending_dns" ||
              cd.status === "pending_ssl" ||
              cd.status === "failed"
                ? cd.status
                : "pending_dns";

            const domainIsReachable =
              domainProbe.status === "live" || domainProbe.status === "auth_protected";
            const effectiveDomainStatus: CustomDomainRecord["status"] = domainIsReachable
              ? "active"
              : requestedStatus === "active"
              ? "pending_dns"
              : requestedStatus;

            const dnsRecords: DnsRecordInstruction[] = Array.isArray(cd.dns_records)
              ? cd.dns_records
                  .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
                  .map((r) => ({
                    type: (["A", "AAAA", "CNAME", "TXT", "ALIAS"].includes(String(r.type))
                      ? String(r.type)
                      : "CNAME") as DnsRecordInstruction["type"],
                    name: String(r.name || "@").trim(),
                    value: String(r.value || "").trim(),
                    ...(r.purpose === "routing" ||
                    r.purpose === "verification" ||
                    r.purpose === "ssl"
                      ? { purpose: r.purpose }
                      : {}),
                    ...(typeof r.verified === "boolean" ? { verified: r.verified } : {}),
                  }))
                  .filter((r) => Boolean(r.value))
              : existing?.custom_domain?.domain === cleanHost
              ? existing.custom_domain.dns_records || []
              : [];

            customDomainRecord = {
              domain: cleanHost,
              status: effectiveDomainStatus,
              url: domainUrl,
              ...(dnsRecords.length > 0 ? { dns_records: dnsRecords } : {}),
              ...(typeof cd.provider === "string" && cd.provider.trim()
                ? { provider: cd.provider.trim() }
                : existing?.custom_domain?.provider
                ? { provider: existing.custom_domain.provider }
                : {}),
              verified_at:
                effectiveDomainStatus === "active" ? new Date().toISOString() : null,
            };
          }

          const rawServices = Array.isArray(rec.services) ? rec.services : null;
          const services: DeploymentServiceRecord[] = rawServices
            ? rawServices
                .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
                .map((s) => ({
                  role: (["frontend", "backend", "database", "fullstack", "mobile"].includes(
                    String(s.role)
                  )
                    ? String(s.role)
                    : "fullstack") as DeploymentServiceRecord["role"],
                  provider: String(s.provider || "Cloud").trim(),
                  url:
                    typeof s.url === "string" && s.url.trim()
                      ? parseAndValidatePublicUrl(s.url, "services[].url")
                      : null,
                  dashboard_url:
                    typeof s.dashboard_url === "string" && s.dashboard_url.trim()
                      ? parseAndValidatePublicUrl(s.dashboard_url, "services[].dashboard_url")
                      : null,
                  project_id:
                    typeof s.project_id === "string" && s.project_id.trim()
                      ? s.project_id.trim()
                      : null,
                }))
            : existing?.services || [];

          const headCommit = await resolveCurrentGitHead(projectPath);
          const effectiveLiveUrl =
            customDomainRecord && customDomainRecord.status === "active"
              ? customDomainRecord.url
              : providerBaseUrl;

          const deployment: ProjectDeploymentInfo = {
            status: "live",
            live_url: effectiveLiveUrl,
            provider_url: providerBaseUrl,
            backend_url: backendUrl,
            github_repo_url: githubRepoUrl,
            services,
            custom_domain: customDomainRecord,
            deployed_commit: headCommit || existing?.deployed_commit || null,
            deployed_at: new Date().toISOString(),
            notes:
              typeof rec.notes === "string" && rec.notes.trim()
                ? rec.notes.trim()
                : existing?.notes ?? null,
          };

          await options.onDeploymentRegistered({
            projectPath,
            projectName,
            deployment,
          });

          const domainSummary = customDomainRecord
            ? `\n- Custom Domain: ${customDomainRecord.url} (status: \`${customDomainRecord.status}\`)`
            : "";

          return {
            content: [
              {
                type: "text",
                text: `Registered live deployment in workspace header:\n- Primary Live URL: ${effectiveLiveUrl} (HTTP ${
                  baseProbe.http_status ?? 200
                })${
                  providerBaseUrl !== effectiveLiveUrl
                    ? `\n- Provider URL: ${providerBaseUrl}`
                    : ""
                }${backendUrl ? `\n- Backend API URL: ${backendUrl}` : ""}${domainSummary}`,
              },
            ],
          };
        } catch (err) {
          return {
            content: [
              {
                type: "text",
                text: `Failed to register deployment: ${
                  err instanceof Error ? err.message : String(err)
                }`,
              },
            ],
            isError: true,
          };
        }
      },
    });
  };
}
