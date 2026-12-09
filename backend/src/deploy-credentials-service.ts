import * as crypto from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { getAugmentedEnv } from "./runtime-env";

const VALID_ENV_KEY_RE = /^[A-Z][A-Z0-9_]{1,63}$/;

export const KNOWN_DEPLOY_ENV_KEYS = [
  "VERCEL_TOKEN",
  "VERCEL_ORG_ID",
  "VERCEL_PROJECT_ID",
  "RAILWAY_TOKEN",
  "RAILWAY_API_TOKEN",
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  "NETLIFY_AUTH_TOKEN",
  "RENDER_API_KEY",
  "SUPABASE_ACCESS_TOKEN",
  "NEON_API_KEY",
  "FLY_API_TOKEN",
  "EXPO_TOKEN",
  "CONVEX_DEPLOY_KEY",
  "TURSO_API_TOKEN",
] as const;

export interface ConfiguredEnvKeyEntry {
  envKey: string;
  scope: "project" | "global" | "host_env";
}

export interface AuthenticatedCliEntry {
  cli: string;
  provider: string;
  account?: string;
}

export interface DeployCredentialStatusSummary {
  configuredEnvKeys: ConfiguredEnvKeyEntry[];
  authenticatedClis: AuthenticatedCliEntry[];
}

const injectedProcessEnvKeys = new Set<string>();
const secretValuesCache = new Map<string, string[]>();
let cliAuthCache: { expiresAt: number; entries: AuthenticatedCliEntry[] } | null = null;

export function resolveCrbnDeployBaseDir(): string {
  const override = process.env.CRBN_HOME_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(os.homedir(), ".80degrees");
}

function sanitizeProjectKey(projectName: string): string {
  const cleaned = (projectName || "default")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .replace(/-+/g, "-");
  return cleaned || "default";
}

function getGlobalCredentialsPath(): string {
  return path.join(resolveCrbnDeployBaseDir(), "deploy-credentials.json");
}

function getProjectCredentialsPath(projectName: string): string {
  return path.join(
    resolveCrbnDeployBaseDir(),
    "project-deploy-secrets",
    `${sanitizeProjectKey(projectName)}.json`
  );
}

export function getProjectDeployEnvScriptPath(projectName: string): string {
  return path.join(
    resolveCrbnDeployBaseDir(),
    "deploy-env",
    `${sanitizeProjectKey(projectName)}.sh`
  );
}

export function posixSingleQuote(value: string): string {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export function buildDeployEnvShellPrefix(projectName: string): string {
  const quotedPath = posixSingleQuote(getProjectDeployEnvScriptPath(projectName));
  return `[ -f ${quotedPath} ] && . ${quotedPath}; true`;
}

function readSecretMapSync(filePath: string): Record<string, string> {
  try {
    if (!fsSync.existsSync(filePath)) return {};
    const parsed = JSON.parse(fsSync.readFileSync(filePath, "utf-8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (VALID_ENV_KEY_RE.test(k) && typeof v === "string" && v.trim().length > 0) {
        out[k] = v.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

async function writeSecretFileAtomic(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  await fs.writeFile(tmpPath, content, { encoding: "utf-8", mode: 0o600 });
  try {
    await fs.chmod(tmpPath, 0o600);
  } catch {}
  await fs.rename(tmpPath, filePath);
  try {
    await fs.chmod(filePath, 0o600);
  } catch {}
}

function invalidateSecretValuesCache(projectName?: string): void {
  if (projectName) {
    secretValuesCache.delete(sanitizeProjectKey(projectName));
  } else {
    secretValuesCache.clear();
  }
}

export function applyDeployCredentialsToProcessEnv(projectName: string): void {
  for (const prevKey of injectedProcessEnvKeys) {
    delete process.env[prevKey];
  }
  injectedProcessEnvKeys.clear();
  const merged = getEffectiveDeployCredentialsSync(projectName);
  for (const [k, v] of Object.entries(merged)) {
    if (process.env[k] === undefined || process.env[k] === "") {
      process.env[k] = v;
      injectedProcessEnvKeys.add(k);
    }
  }
}

export function getEffectiveDeployCredentialsSync(projectName: string): Record<string, string> {
  const globalMap = readSecretMapSync(getGlobalCredentialsPath());
  const projectMap = readSecretMapSync(getProjectCredentialsPath(projectName));
  return { ...globalMap, ...projectMap };
}

export async function syncProjectDeployEnvScript(projectName: string): Promise<string> {
  const safeProj = sanitizeProjectKey(projectName);
  const merged = getEffectiveDeployCredentialsSync(safeProj);
  const scriptPath = getProjectDeployEnvScriptPath(safeProj);
  const entries = Object.entries(merged).filter(([k, v]) => VALID_ENV_KEY_RE.test(k) && v.length > 0);

  if (entries.length === 0) {
    if (fsSync.existsSync(scriptPath)) {
      await fs.rm(scriptPath, { force: true }).catch(() => {});
    }
    invalidateSecretValuesCache(safeProj);
    return scriptPath;
  }

  const lines = [
    "# Managed by 80degrees DeployCredentialsService (mode 0600, outside project git tree)",
    ...entries.map(([key, val]) => `export ${key}=${posixSingleQuote(val)}`),
    "",
  ];
  await writeSecretFileAtomic(scriptPath, lines.join("\n"));
  invalidateSecretValuesCache(safeProj);
  return scriptPath;
}

export async function saveDeployCredentials(params: {
  projectName: string;
  values: Record<string, string>;
  scope?: "global" | "project";
}): Promise<{ savedKeys: string[] }> {
  const scope = params.scope === "project" ? "project" : "global";
  const safeProj = sanitizeProjectKey(params.projectName);
  const targetPath =
    scope === "global" ? getGlobalCredentialsPath() : getProjectCredentialsPath(safeProj);

  const existing = readSecretMapSync(targetPath);
  const savedKeys: string[] = [];

  for (const [rawKey, rawVal] of Object.entries(params.values || {})) {
    const key = rawKey.trim().toUpperCase();
    const val = typeof rawVal === "string" ? rawVal.trim() : "";
    if (!VALID_ENV_KEY_RE.test(key)) {
      throw new Error(`Invalid environment variable name: "${rawKey}"`);
    }
    if (!val) continue;
    existing[key] = val;
    savedKeys.push(key);
  }

  if (savedKeys.length > 0) {
    await writeSecretFileAtomic(targetPath, `${JSON.stringify(existing, null, 2)}\n`);
  }

  if (scope === "global") {
    invalidateSecretValuesCache();
    // Refresh active project's shell env script immediately; other projects sync on open
    await syncProjectDeployEnvScript(safeProj);
    const envDir = path.join(resolveCrbnDeployBaseDir(), "deploy-env");
    if (fsSync.existsSync(envDir)) {
      const files = await fs.readdir(envDir).catch(() => [] as string[]);
      await Promise.allSettled(
        files
          .filter((f) => f.endsWith(".sh"))
          .map((f) => f.slice(0, -3))
          .filter((p) => p && p !== safeProj)
          .map((p) => syncProjectDeployEnvScript(p))
      );
    }
  } else {
    await syncProjectDeployEnvScript(safeProj);
  }

  cliAuthCache = null;
  return { savedKeys };
}

export async function removeDeployCredential(params: {
  projectName: string;
  envKey: string;
  scope?: "global" | "project" | "both";
}): Promise<void> {
  const key = params.envKey.trim().toUpperCase();
  const scope = params.scope || "both";
  const safeProj = sanitizeProjectKey(params.projectName);

  const removeFrom = async (filePath: string) => {
    if (!fsSync.existsSync(filePath)) return;
    const map = readSecretMapSync(filePath);
    if (!(key in map)) return;
    delete map[key];
    if (Object.keys(map).length === 0) {
      await fs.rm(filePath, { force: true }).catch(() => {});
    } else {
      await writeSecretFileAtomic(filePath, `${JSON.stringify(map, null, 2)}\n`);
    }
  };

  if (scope === "project" || scope === "both") {
    await removeFrom(getProjectCredentialsPath(safeProj));
  }
  if (scope === "global" || scope === "both") {
    await removeFrom(getGlobalCredentialsPath());
    invalidateSecretValuesCache();
  }
  await syncProjectDeployEnvScript(safeProj);
}

export async function cleanupProjectDeploySecrets(projectName: string): Promise<void> {
  const safeProj = sanitizeProjectKey(projectName);
  invalidateSecretValuesCache(safeProj);
  await Promise.allSettled([
    fs.rm(getProjectCredentialsPath(safeProj), { force: true }),
    fs.rm(getProjectDeployEnvScriptPath(safeProj), { force: true }),
  ]);
}

export function getKnownDeploySecretValues(projectName: string): string[] {
  const safeProj = sanitizeProjectKey(projectName);
  const cached = secretValuesCache.get(safeProj);
  if (cached) return cached;

  const merged = getEffectiveDeployCredentialsSync(safeProj);
  const values = Array.from(
    new Set(
      Object.values(merged)
        .map((v) => v.trim())
        .filter((v) => v.length >= 8)
    )
  ).sort((a, b) => b.length - a.length);
  secretValuesCache.set(safeProj, values);
  return values;
}

export function redactDeploySecrets(projectName: string, text: string): string {
  if (!text || typeof text !== "string") return text;
  const secrets = getKnownDeploySecretValues(projectName);
  if (secrets.length === 0) return text;
  let out = text;
  for (const secret of secrets) {
    if (out.includes(secret)) {
      out = out.split(secret).join("[REDACTED_DEPLOY_SECRET]");
    }
  }
  return out;
}

function findExecutableOnPath(binary: string, envPath: string): string | null {
  const dirs = envPath.split(path.delimiter).filter(Boolean);
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${binary}${ext}`);
      try {
        if (fsSync.existsSync(candidate) && fsSync.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {}
    }
  }
  return null;
}

async function probeSingleCli(
  binPath: string,
  args: string[],
  env: Record<string, string | undefined>,
  timeoutMs = 2200
): Promise<{ ok: boolean; stdout: string }> {
  try {
    const proc = Bun.spawn([binPath, ...args], {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      env: {
        ...env,
        CI: "1",
        NO_COLOR: "1",
      },
    });
    const { promise: timedOut, resolve: resolveTimeout } = Promise.withResolvers<null>();
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {}
      resolveTimeout(null);
    }, timeoutMs);
    const exited = await Promise.race([proc.exited, timedOut]);
    clearTimeout(timer);
    if (exited === null || exited !== 0) {
      return { ok: false, stdout: "" };
    }
    const stdout = (await new Response(proc.stdout).text().catch(() => "")).trim();
    return { ok: true, stdout };
  } catch {
    return { ok: false, stdout: "" };
  }
}

async function probeAuthenticatedHostClis(): Promise<AuthenticatedCliEntry[]> {
  if (process.env.NODE_ENV === "test" || process.env.BUN_ENV === "test") {
    return [];
  }
  if (cliAuthCache && cliAuthCache.expiresAt > Date.now()) {
    return cliAuthCache.entries;
  }

  const env = getAugmentedEnv();
  const envPath = env.PATH || process.env.PATH || "";
  const probes: Array<{
    cli: string;
    provider: string;
    args: string[];
    extractAccount?: (out: string) => string | undefined;
  }> = [
    {
      cli: "vercel",
      provider: "Vercel",
      args: ["whoami"],
      extractAccount: (out) => out.split(/\r?\n/).pop()?.trim(),
    },
    {
      cli: "railway",
      provider: "Railway",
      args: ["whoami"],
      extractAccount: (out) => out.split(/\r?\n/)[0]?.trim(),
    },
    {
      cli: "wrangler",
      provider: "Cloudflare",
      args: ["whoami"],
      extractAccount: (out) =>
        out.toLowerCase().includes("not authenticated") ? "__UNAUTH__" : undefined,
    },
    {
      cli: "gh",
      provider: "GitHub",
      args: ["auth", "status"],
    },
    {
      cli: "netlify",
      provider: "Netlify",
      args: ["status"],
      extractAccount: (out) =>
        out.toLowerCase().includes("not logged in") ? "__UNAUTH__" : undefined,
    },
    {
      cli: "flyctl",
      provider: "Fly.io",
      args: ["auth", "whoami"],
      extractAccount: (out) => out.split(/\r?\n/)[0]?.trim(),
    },
  ];

  const settled = await Promise.all(
    probes.map(async (p): Promise<AuthenticatedCliEntry | null> => {
      const bin = findExecutableOnPath(p.cli, envPath);
      if (!bin) return null;
      const res = await probeSingleCli(bin, p.args, env);
      if (!res.ok) return null;
      const account = p.extractAccount?.(res.stdout);
      if (account === "__UNAUTH__") return null;
      return {
        cli: p.cli,
        provider: p.provider,
        ...(account ? { account: account.slice(0, 80) } : {}),
      };
    })
  );

  const entries = settled.filter((e): e is AuthenticatedCliEntry => e !== null);
  cliAuthCache = {
    expiresAt: Date.now() + 30_000,
    entries,
  };
  return entries;
}

export async function listDeployCredentialStatus(
  projectName: string,
  options?: { skipCliProbe?: boolean }
): Promise<DeployCredentialStatusSummary> {
  const safeProj = sanitizeProjectKey(projectName);
  const projectMap = readSecretMapSync(getProjectCredentialsPath(safeProj));
  const globalMap = readSecretMapSync(getGlobalCredentialsPath());

  const seen = new Set<string>();
  const configuredEnvKeys: ConfiguredEnvKeyEntry[] = [];

  for (const key of Object.keys(projectMap)) {
    seen.add(key);
    configuredEnvKeys.push({ envKey: key, scope: "project" });
  }
  for (const key of Object.keys(globalMap)) {
    if (seen.has(key)) continue;
    seen.add(key);
    configuredEnvKeys.push({ envKey: key, scope: "global" });
  }
  for (const key of KNOWN_DEPLOY_ENV_KEYS) {
    if (seen.has(key)) continue;
    const hostVal = process.env[key];
    if (typeof hostVal === "string" && hostVal.trim().length > 0) {
      seen.add(key);
      configuredEnvKeys.push({ envKey: key, scope: "host_env" });
    }
  }

  const authenticatedClis = options?.skipCliProbe
    ? []
    : await probeAuthenticatedHostClis();

  return {
    configuredEnvKeys,
    authenticatedClis,
  };
}
