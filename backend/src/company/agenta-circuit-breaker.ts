export type CircuitBreakerState = "closed" | "open" | "half_open";

export interface AgentaCircuitBreakerOptions {
  cooldownMs?: number;
  now?: () => number;
}

interface OriginCircuitEntry {
  state: "closed" | "open" | "half_open";
  openedAt: number;
}

export function isUpstreamGatewayFailureStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

function normalizeOriginKey(apiUrl: string): string {
  return apiUrl.trim().replace(/\/+$/, "").toLowerCase();
}

export class AgentaUpstreamCircuitBreaker {
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private readonly origins = new Map<string, OriginCircuitEntry>();

  constructor(options: AgentaCircuitBreakerOptions = {}) {
    this.cooldownMs = options.cooldownMs ?? 8_000;
    this.now = options.now ?? (() => Date.now());
  }

  getState(apiUrl: string): CircuitBreakerState {
    const key = normalizeOriginKey(apiUrl);
    const entry = this.origins.get(key);
    if (!entry || entry.state === "closed") return "closed";
    if (entry.state === "open" && this.now() - entry.openedAt >= this.cooldownMs) {
      entry.state = "half_open";
    }
    return entry.state;
  }

  canAttempt(apiUrl: string): boolean {
    return this.getState(apiUrl) !== "open";
  }

  recordStatus(apiUrl: string, status: number): void {
    const key = normalizeOriginKey(apiUrl);
    if (isUpstreamGatewayFailureStatus(status)) {
      this.origins.set(key, { state: "open", openedAt: this.now() });
      return;
    }
    this.origins.delete(key);
  }

  recordNetworkFailure(apiUrl: string): void {
    const key = normalizeOriginKey(apiUrl);
    this.origins.set(key, { state: "open", openedAt: this.now() });
  }

  resetAll(): void {
    this.origins.clear();
  }
}


export const agentaUpstreamCircuitBreaker = new AgentaUpstreamCircuitBreaker();
