import * as crypto from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { readLocalVaultFile } from "../company-vault";
import { getDailySpendSummary, recordSpendEntry } from "../governance-service";
import type { ScrapeCreatorsClientLike } from "./collectors-free";

const SCRAPECREATORS_BASE_URL = "https://api.scrapecreators.com";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const SCRAPECREATORS_USD_PER_CREDIT = 0.002;

export interface ResolvedScrapeCreatorsKey {
  apiKey: string | null;
  source: "vault" | "platform" | "none";
  blockedBySpendCap?: boolean;
}

/**
 * Hybrid key resolution (Locked Decision #1):
 * 1. Founder Vault (`00-charter/SECRETS.env` `SCRAPECREATORS_API_KEY` or explicit key)
 * 2. Platform environment (`CRBN_SCRAPECREATORS_API_KEY` / `SCRAPECREATORS_API_KEY`),
 *    guarded against the project's daily USD spend circuit breaker
 * 3. `null` -> graceful 0-key free-collectors mode (never mutates `process.env`)
 */
export async function resolveScrapeCreatorsCredentials(options?: {
  explicitApiKey?: string;
  projectPath?: string;
  env?: Readonly<Record<string, string | undefined>>;
}): Promise<ResolvedScrapeCreatorsKey> {
  if (options?.explicitApiKey?.trim()) {
    return { apiKey: options.explicitApiKey.trim(), source: "vault" };
  }

  if (options?.projectPath) {
    try {
      const secretsRaw = await readLocalVaultFile(options.projectPath, "00-charter/SECRETS.env");
      if (secretsRaw) {
        const match = secretsRaw.match(
          /^(?:SCRAPECREATORS_API_KEY|SCRAPE_CREATORS_API_KEY)\s*=\s*(.+)$/m
        );
        if (match?.[1]?.trim()) {
          const cleaned = match[1].trim().replace(/^["']|["']$/g, "");
          if (cleaned) {
            return { apiKey: cleaned, source: "vault" };
          }
        }
      }
    } catch {}
  }

  const envMap = options?.env ?? process.env;
  const platformKey =
    envMap.CRBN_SCRAPECREATORS_API_KEY?.trim() ||
    envMap.SCRAPECREATORS_API_KEY?.trim() ||
    envMap.SCRAPE_CREATORS_API_KEY?.trim() ||
    null;

  if (platformKey) {
    if (options?.projectPath) {
      const summary = await getDailySpendSummary(options.projectPath).catch(() => null);
      if (summary?.circuit_breaker_tripped) {
        return { apiKey: null, source: "none", blockedBySpendCap: true };
      }
    }
    return { apiKey: platformKey, source: "platform" };
  }

  return { apiKey: null, source: "none" };
}

export interface ScrapeCreatorsClientOptions {
  apiKey: string;
  keySource: "vault" | "platform";
  budget?: number;
  projectPath?: string;
  cacheTtlMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class ScrapeCreatorsClient implements ScrapeCreatorsClientLike {
  private committedSpent = 0;
  private inFlightReserved = 0;
  private readonly inFlightByUrl = new Map<string, Promise<unknown>>();
  readonly budget: number;
  readonly keySource: "vault" | "platform";
  private readonly apiKey: string;
  private readonly cacheDir: string | null;
  private readonly cacheTtlMs: number;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(options: ScrapeCreatorsClientOptions) {
    this.apiKey = options.apiKey;
    this.keySource = options.keySource;
    this.budget = Math.max(0, Math.min(500, Math.floor(options.budget ?? 50)));
    this.cacheDir = options.projectPath
      ? path.join(options.projectPath, ".80degrees", "cache", "rem-sc")
      : null;
    this.cacheTtlMs = options.cacheTtlMs ?? CACHE_TTL_MS;
    this.timeoutMs = options.timeoutMs ?? 45_000;
    this.fetchFn = options.fetchImpl ?? globalThis.fetch;
  }

  get spent(): number {
    return this.committedSpent;
  }

  can(credits = 1): boolean {
    const need = Math.max(1, Math.floor(credits));
    return this.committedSpent + this.inFlightReserved + need <= this.budget;
  }

  tryReserve(credits = 1): boolean {
    const need = Math.max(1, Math.floor(credits));
    if (this.committedSpent + this.inFlightReserved + need > this.budget) {
      return false;
    }
    this.inFlightReserved += need;
    return true;
  }

  releaseReservation(credits = 1): void {
    const release = Math.max(1, Math.floor(credits));
    this.inFlightReserved = Math.max(0, this.inFlightReserved - release);
  }

  private cacheFilePath(url: string): string | null {
    if (!this.cacheDir) return null;
    const digest = crypto.createHash("sha256").update(url).digest("hex");
    return path.join(this.cacheDir, `${digest}.json`);
  }

  private async readCache(url: string): Promise<{ hit: boolean; value: unknown }> {
    const filePath = this.cacheFilePath(url);
    if (!filePath || !fsSync.existsSync(filePath)) {
      return { hit: false, value: null };
    }
    try {
      const raw = JSON.parse(await fs.readFile(filePath, "utf-8")) as {
        savedAt?: number;
        payload?: unknown;
      };
      if (
        typeof raw?.savedAt === "number" &&
        Date.now() - raw.savedAt <= this.cacheTtlMs &&
        "payload" in raw
      ) {
        return { hit: true, value: raw.payload };
      }
    } catch {}
    return { hit: false, value: null };
  }

  private async writeCache(url: string, payload: unknown): Promise<void> {
    const filePath = this.cacheFilePath(url);
    if (!filePath || !this.cacheDir) return;
    try {
      await fs.mkdir(this.cacheDir, { recursive: true });
      await fs.writeFile(
        filePath,
        JSON.stringify({ savedAt: Date.now(), payload }),
        "utf-8"
      );
    } catch {}
  }

  async get<T = unknown>(
    endpointPath: string,
    params: Record<string, string | number | undefined>
  ): Promise<T | null> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") qs.set(k, String(v));
    }
    const url = `${SCRAPECREATORS_BASE_URL}${endpointPath}?${qs.toString()}`;

    const cached = await this.readCache(url);
    if (cached.hit) {
      return cached.value as T;
    }

    const existingFlight = this.inFlightByUrl.get(url);
    if (existingFlight) {
      return (await existingFlight) as T | null;
    }

    // Atomic pre-flight reservation prevents concurrent Promise.all collectors from racing past budget
    if (!this.tryReserve(1)) {
      return null;
    }

    const flightPromise = (async (): Promise<T | null> => {
      try {
        const res = await this.fetchFn(url, {
          headers: { "x-api-key": this.apiKey, Accept: "application/json" },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (!res.ok || json?.success === false) {
          this.releaseReservation(1);
          const msg =
            (typeof json?.message === "string" && json.message) ||
            (typeof json?.error === "string" && json.error) ||
            `HTTP ${res.status}`;
          throw new Error(`scrapecreators ${endpointPath}: ${msg}`);
        }
        this.releaseReservation(1);
        this.committedSpent += 1;
        await this.writeCache(url, json);
        return json as T;
      } catch (err) {
        this.releaseReservation(1);
        throw err;
      } finally {
        this.inFlightByUrl.delete(url);
      }
    })();

    this.inFlightByUrl.set(url, flightPromise);
    return await flightPromise;
  }

  async flushPlatformSpend(projectPath?: string, agentId = "growth"): Promise<number> {
    if (this.keySource !== "platform" || !projectPath || this.committedSpent <= 0) {
      return 0;
    }
    const costUsd = Number((this.committedSpent * SCRAPECREATORS_USD_PER_CREDIT).toFixed(4));
    await recordSpendEntry(projectPath, {
      agentId,
      category: "llm",
      amountUsd: costUsd,
      detail: `ScrapeCreators market intelligence (${this.committedSpent} credits)`,
    }).catch(() => {});
    return costUsd;
  }
}
