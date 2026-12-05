import * as net from "node:net";

const LOOPBACK_HOSTS: Record<string, true> = {
  localhost: true,
  "127.0.0.1": true,
  "::1": true,
  "[::1]": true,
};

export function parseLoopbackPort(urlOrPort: string | number | null | undefined): number | null {
  if (typeof urlOrPort === "number") {
    return Number.isInteger(urlOrPort) && urlOrPort >= 1 && urlOrPort <= 65535
      ? urlOrPort
      : null;
  }
  if (typeof urlOrPort !== "string") return null;
  const trimmed = urlOrPort.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const portNum = Number(trimmed);
    return Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!Object.hasOwn(LOOPBACK_HOSTS, parsed.hostname.toLowerCase())) return null;
    const explicitPort = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
    return Number.isInteger(explicitPort) && explicitPort >= 1 && explicitPort <= 65535
      ? explicitPort
      : null;
  } catch {
    return null;
  }
}

export async function probeLoopbackTcpPort(
  port: number | null,
  timeoutMs = 350
): Promise<boolean> {
  if (port === null || !Number.isInteger(port) || port < 1 || port > 65535) {
    return false;
  }

  const gate = Promise.withResolvers<boolean>();
  const socket = net.createConnection({ host: "127.0.0.1", port });
  let settled = false;

  const finish = (ready: boolean) => {
    if (settled) return;
    settled = true;
    try {
      socket.destroy();
    } catch {}
    gate.resolve(ready);
  };

  socket.setTimeout(timeoutMs);
  socket.once("connect", () => finish(true));
  socket.once("timeout", () => finish(false));
  socket.once("error", () => finish(false));

  return await gate.promise;
}

export interface PreviewProbeRequest {
  frontendUrl?: string | null;
  frontendPort?: string | number | null;
  backendUrl?: string | null;
  backendPort?: string | number | null;
  timeoutMs?: number;
}

export interface PreviewProbeResult {
  frontendReady: boolean;
  backendReady: boolean;
  frontendPort: number | null;
  backendPort: number | null;
}

export async function probePreviewEndpoints(
  req: PreviewProbeRequest
): Promise<PreviewProbeResult> {
  const frontendPort =
    parseLoopbackPort(req.frontendPort) ?? parseLoopbackPort(req.frontendUrl);
  const backendPort =
    parseLoopbackPort(req.backendPort) ?? parseLoopbackPort(req.backendUrl);
  const timeoutMs = req.timeoutMs ?? 350;

  const [frontendReady, backendReady] = await Promise.all([
    probeLoopbackTcpPort(frontendPort, timeoutMs),
    probeLoopbackTcpPort(backendPort, timeoutMs),
  ]);

  return {
    frontendReady,
    backendReady,
    frontendPort,
    backendPort,
  };
}
