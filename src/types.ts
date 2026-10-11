export type Status = "up" | "degraded" | "down";

/** What one check of one monitor found. */
export interface CheckResult {
  status: Status;
  /** The number the page charts for this kind of check, in milliseconds. */
  latencyMs: number | null;
  /** Short German sentence for the page; empty when everything was fine. */
  message: string;
  /** Kind-specific facts (HTTP phases, packet loss, certificate dates ...). */
  detail: Record<string, unknown>;
}

export type MonitorKind = "http" | "ping" | "dns" | "tls" | "jmap";

export type GroupId = "web" | "api" | "mail" | "network";

export interface Group {
  id: GroupId;
  name: string;
  description: string;
}

export interface Monitor {
  id: string;
  name: string;
  group: GroupId;
  kind: MonitorKind;
  /** One sentence on what is checked, shown on the monitor's page. */
  description: string;
  /** What the check talks to, shown to readers (URL, host, name server). */
  target: string;
  intervalSec: number;
  run: () => Promise<CheckResult>;
}

export const STATUS_RANK: Record<Status, number> = { up: 0, degraded: 1, down: 2 };
export const STATUS_BY_RANK: Status[] = ["up", "degraded", "down"];

export function worst(statuses: Iterable<Status>): Status {
  let rank = 0;
  for (const s of statuses) rank = Math.max(rank, STATUS_RANK[s]);
  return STATUS_BY_RANK[rank]!;
}
