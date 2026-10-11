import type { Group, Monitor, Status } from "./types.ts";
import { worst } from "./types.ts";
import type { Bucket, Incident, Store } from "./db.ts";
import { dayKey } from "./db.ts";
import type { Notice } from "./notices.ts";
import { isActive, isUpcoming } from "./notices.ts";

/** Everything the pages and the JSON API show, computed from the store. */

const HOUR = 3_600_000;
const DAY = 86_400_000;
export const BAR_DAYS = 90;

export type DayStatus = Status | "none";

export interface DayBar {
  day: string;
  ts: number;
  status: DayStatus;
  uptime: number | null;
  downSec: number;
  latAvg: number | null;
  checks: number;
}

export interface MonitorSummary {
  monitor: Monitor;
  status: Status | "unknown";
  since: number | null;
  lastTs: number | null;
  latency: number | null;
  message: string;
  detail: Record<string, unknown>;
  uptime: { h24: number | null; d7: number | null; d30: number | null; d90: number | null };
  days: DayBar[];
}

export interface GroupSummary {
  group: Group;
  status: Status | "unknown";
  monitors: MonitorSummary[];
}

export type Overall = "up" | "degraded" | "down" | "maintenance" | "unknown";

export interface PageModel {
  now: number;
  overall: Overall;
  lastCheck: number | null;
  groups: GroupSummary[];
  activeNotices: Notice[];
  upcomingNotices: Notice[];
  history: HistoryEntry[];
}

export type HistoryEntry =
  | { kind: "incident"; at: number; incident: Incident; monitorName: string; monitorId: string }
  | { kind: "notice"; at: number; notice: Notice };

/** A day is down when an outage was confirmed that day, degraded when at least a tenth of its checks were slow. */
export function dayStatus(b: Bucket | undefined): DayStatus {
  if (!b || b.total === 0) return "none";
  if (b.down > 0) return "down";
  if (b.degraded / b.total >= 0.1) return "degraded";
  return "up";
}

export function dayBars(store: Store, monitorId: string, now: number, days = BAR_DAYS): DayBar[] {
  const rows = store.daily(monitorId, days + 1, now);
  const bars: DayBar[] = [];
  // Step calendar dates, not 24-hour spans: those skip a date when the
  // clocks change. Noon UTC is the same date in Germany.
  const today = Date.parse(`${dayKey(now)}T12:00:00Z`);
  for (let i = days - 1; i >= 0; i--) {
    const ts = today - i * DAY;
    const key = new Date(ts).toISOString().slice(0, 10);
    const b = rows.get(key);
    bars.push({
      day: key,
      ts,
      status: dayStatus(b),
      uptime: b && b.total ? (b.total - b.down) / b.total : null,
      downSec: b?.downSec ?? 0,
      latAvg: b?.latAvg ?? null,
      checks: b?.total ?? 0,
    });
  }
  return bars;
}

export function summarize(store: Store, m: Monitor, now: number): MonitorSummary {
  const s = store.getState(m.id);
  // A result older than three intervals means the check itself is stuck.
  const stale = s && now - s.lastTs > Math.max(3 * m.intervalSec * 1000, 5 * 60_000);
  return {
    monitor: m,
    status: !s || stale ? "unknown" : s.status,
    since: s?.since ?? null,
    lastTs: s?.lastTs ?? null,
    latency: s?.latency ?? null,
    message: s?.message ?? "",
    detail: s?.detail ?? {},
    uptime: {
      h24: store.uptime(m.id, now - 24 * HOUR),
      d7: store.uptime(m.id, now - 7 * DAY),
      d30: store.uptime(m.id, now - 30 * DAY),
      d90: store.uptime(m.id, now - 90 * DAY),
    },
    days: dayBars(store, m.id, now),
  };
}

function combine(statuses: (Status | "unknown")[]): Status | "unknown" {
  const known = statuses.filter((s): s is Status => s !== "unknown");
  if (!known.length) return "unknown";
  return worst(known);
}

export function buildPage(store: Store, groups: Group[], monitors: Monitor[], notices: Notice[], now = Date.now()): PageModel {
  const summaries = monitors.map((m) => summarize(store, m, now));
  const groupSummaries = groups
    .map((group) => {
      const list = summaries.filter((s) => s.monitor.group === group.id);
      return { group, status: combine(list.map((s) => s.status)), monitors: list };
    })
    .filter((g) => g.monitors.length);

  const activeNotices = notices.filter((n) => isActive(n, now));
  const upcomingNotices = notices.filter((n) => isUpcoming(n, now)).sort((a, b) => a.start - b.start);
  const measured = combine(summaries.map((s) => s.status));
  let overall: Overall = measured;
  if (activeNotices.some((n) => n.type === "maintenance") && measured !== "down") overall = "maintenance";
  if (activeNotices.some((n) => n.type === "incident") && (measured === "up" || measured === "unknown")) overall = "degraded";

  const since = now - 30 * DAY;
  const names = new Map(monitors.map((m) => [m.id, m.name]));
  const history: HistoryEntry[] = [
    ...store
      .incidents(since)
      .filter((i) => names.has(i.monitorId))
      .map((incident) => ({ kind: "incident" as const, at: incident.started, incident, monitorName: names.get(incident.monitorId)!, monitorId: incident.monitorId })),
    ...notices
      .filter((n) => n.start <= now && (n.end ?? now) >= now - 90 * DAY && !isActive(n, now))
      .map((notice) => ({ kind: "notice" as const, at: notice.start, notice })),
  ].sort((a, b) => b.at - a.at);

  const lastCheck = summaries.reduce<number | null>((max, s) => (s.lastTs && (!max || s.lastTs > max) ? s.lastTs : max), null);
  return { now, overall, lastCheck, groups: groupSummaries, activeNotices, upcomingNotices, history };
}

/** 95th percentile of a list of numbers. */
export function p95(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]!;
}

export function average(values: number[]): number | null {
  return values.length ? values.reduce((s, v) => s + v, 0) / values.length : null;
}
