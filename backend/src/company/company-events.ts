import * as crypto from "node:crypto";
import {
  dbAppendCompanyEvent,
  dbQueryCompanyEvents,
} from "./company-state-db";

export type CompanyEventTopic =
  | "spec.approved"
  | "bug.confirmed"
  | "release.shipped"
  | "release_notes.published"
  | "campaign.assets_ready"
  | "warm_threads.detected"
  | "ad.kill_switch_triggered"
  | "margin.alert"
  | "budget.threshold_80";

export interface CompanyEventRecord {
  id: string;
  topic: CompanyEventTopic;
  producer: string;
  payload: Record<string, unknown>;
  hop_count: number;
  correlation_id: string;
  subscribers: string[];
  status: "delivered" | "dead_lettered";
  dead_letter_reason?: string;
  created_at: string;
}

export interface EmitCompanyEventInput {
  topic: CompanyEventTopic;
  producer: string;
  payload?: Record<string, unknown>;
  hop_count?: number;
  correlation_id?: string;
  onDeliver?: (event: CompanyEventRecord, subscribers: string[]) => Promise<void> | void;
  onDeadLetter?: (event: CompanyEventRecord) => Promise<void> | void;
}

export const MAX_EVENT_HOP_COUNT = 4;

export const EVENT_SUBSCRIBERS_BY_TOPIC: Record<CompanyEventTopic, readonly string[]> = {
  "spec.approved": ["ops", "engineering"],
  "bug.confirmed": ["engineering"],
  "release.shipped": ["qa", "changelog", "growth"],
  "release_notes.published": ["copywriter", "growth"],
  "campaign.assets_ready": ["copywriter", "growth"],
  "warm_threads.detected": ["copywriter", "sales"],
  "ad.kill_switch_triggered": ["ops", "finance"],
  "margin.alert": ["ops", "finance"],
  "budget.threshold_80": ["ops", "finance"],
};

const MAX_RETAINED_EVENTS = 200;

export async function emitCompanyEvent(
  projectPath: string,
  input: EmitCompanyEventInput
): Promise<CompanyEventRecord> {
  const hopCount =
    typeof input.hop_count === "number" && Number.isFinite(input.hop_count)
      ? Math.max(0, Math.floor(input.hop_count))
      : 0;
  const correlationId = input.correlation_id?.trim() || `corr_${crypto.randomBytes(5).toString("hex")}`;
  const subscribers = [...(EVENT_SUBSCRIBERS_BY_TOPIC[input.topic] || ["ops"])];
  const now = new Date().toISOString();

  const isLoopBreach = hopCount > MAX_EVENT_HOP_COUNT;
  const record: CompanyEventRecord = {
    id: `evt_${crypto.randomBytes(6).toString("hex")}`,
    topic: input.topic,
    producer: input.producer.trim() || "system",
    payload: input.payload || {},
    hop_count: hopCount,
    correlation_id: correlationId,
    subscribers: isLoopBreach ? ["ops"] : subscribers,
    status: isLoopBreach ? "dead_lettered" : "delivered",
    ...(isLoopBreach
      ? {
          dead_letter_reason: `Loop-breaker tripped: hop_count=${hopCount} exceeded MAX_EVENT_HOP_COUNT (${MAX_EVENT_HOP_COUNT}). Halted routing and alerted ops.`,
        }
      : {}),
    created_at: now,
  };

  dbAppendCompanyEvent(projectPath, record, isLoopBreach, MAX_RETAINED_EVENTS);

  if (isLoopBreach) {
    if (input.onDeadLetter) {
      await input.onDeadLetter(record);
    }
  } else if (input.onDeliver) {
    await input.onDeliver(record, subscribers);
  }

  return record;
}

export async function listCompanyEvents(
  projectPath: string,
  options?: { topic?: string; limit?: number }
): Promise<{
  events: CompanyEventRecord[];
  deadLetters: CompanyEventRecord[];
}> {
  return dbQueryCompanyEvents<CompanyEventRecord>(projectPath, options);
}
