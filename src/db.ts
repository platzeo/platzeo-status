import { DatabaseSync } from "node:sqlite";
import type { CheckResult, Status } from "./types.ts";
import { STATUS_BY_RANK, STATUS_RANK } from "./types.ts";

/**
 * SQLite in one file. Raw checks are kept for RAW_DAYS (charts of the last
 * days); every check also bumps an hourly and a daily row, so uptime over 90
 * days never has to scan the raw table.
 */

export const RAW_DAYS = 14;
const HOURLY_DAYS = 100;
const DAILY_DAYS = 400;
const HOUR = 3_600_000;
const DAY = 86_400_000;

const berlinDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" });

/** YYYY-MM-DD of a timestamp in German time. */
export function dayKey(ts: number): string {
  return berlinDay.format(new Date(ts));
}

export interface StoredCheck {
  ts: number;
  status: Status;
  latency: number | null;
  message: string;
  detail: Record<string, unknown>;
}

export interface MonitorState {
  monitorId: string;
  status: Status;
  since: number;
  lastTs: number;
  latency: number | null;
  message: string;
  detail: Record<string, unknown>;
}

export interface Incident {
  id: number;
  monitorId: string;
  started: number;
  ended: number | null;
  message: string;
}

export interface Bucket {
  key: string | number;
  total: number;
  up: number;
  degraded: number;
  down: number;
  downSec: number;
  latAvg: number | null;
  latMin: number | null;
  latMax: number | null;
}

type Row = Record<string, unknown>;

function bucket(r: Row, key: string | number): Bucket {
  const latCount = Number(r.lat_count ?? 0);
  return {
    key,
    total: Number(r.total),
    up: Number(r.up),
    degraded: Number(r.degraded),
    down: Number(r.down),
    downSec: Number(r.down_sec),
    latAvg: latCount ? Number(r.lat_sum) / latCount : null,
    latMin: r.lat_min === undefined || r.lat_min === null ? null : Number(r.lat_min),
    latMax: r.lat_max === null ? null : Number(r.lat_max),
  };
}

export class Store {
  db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      pragma journal_mode = wal;
      pragma synchronous = normal;
      pragma busy_timeout = 5000;
      create table if not exists checks (
        monitor_id text not null, ts integer not null, status integer not null,
        latency real, message text not null default '', detail text not null default '{}'
      );
      create index if not exists checks_monitor_ts on checks (monitor_id, ts);
      create table if not exists hourly (
        monitor_id text not null, hour integer not null,
        total integer not null default 0, up integer not null default 0,
        degraded integer not null default 0, down integer not null default 0,
        down_sec integer not null default 0,
        lat_sum real not null default 0, lat_count integer not null default 0,
        lat_min real, lat_max real,
        primary key (monitor_id, hour)
      );
      create table if not exists daily (
        monitor_id text not null, day text not null,
        total integer not null default 0, up integer not null default 0,
        degraded integer not null default 0, down integer not null default 0,
        down_sec integer not null default 0,
        lat_sum real not null default 0, lat_count integer not null default 0,
        lat_max real,
        primary key (monitor_id, day)
      );
      create table if not exists incidents (
        id integer primary key, monitor_id text not null,
        started integer not null, ended integer, message text not null
      );
      create index if not exists incidents_started on incidents (started);
      create table if not exists state (
        monitor_id text primary key, status integer not null, since integer not null,
        last_ts integer not null, latency real, message text not null, detail text not null
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  /** Stores one result and folds it into the hourly and daily rows. */
  record(monitorId: string, ts: number, r: CheckResult, intervalSec: number): void {
    const s = STATUS_RANK[r.status];
    const up = s === 0 ? 1 : 0;
    const degraded = s === 1 ? 1 : 0;
    const down = s === 2 ? 1 : 0;
    const downSec = down * intervalSec;
    const lat = r.latencyMs;
    const latCount = lat === null ? 0 : 1;
    const latSum = lat ?? 0;
    this.db.exec("begin");
    try {
      this.db
        .prepare("insert into checks (monitor_id, ts, status, latency, message, detail) values (?, ?, ?, ?, ?, ?)")
        .run(monitorId, ts, s, lat, r.message, JSON.stringify(r.detail));
      this.db
        .prepare(
          `insert into hourly (monitor_id, hour, total, up, degraded, down, down_sec, lat_sum, lat_count, lat_min, lat_max)
           values (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)
           on conflict (monitor_id, hour) do update set
             total = total + 1, up = up + excluded.up, degraded = degraded + excluded.degraded,
             down = down + excluded.down, down_sec = down_sec + excluded.down_sec,
             lat_sum = lat_sum + excluded.lat_sum, lat_count = lat_count + excluded.lat_count,
             lat_min = min(coalesce(lat_min, excluded.lat_min), coalesce(excluded.lat_min, lat_min)),
             lat_max = max(coalesce(lat_max, excluded.lat_max), coalesce(excluded.lat_max, lat_max))`,
        )
        .run(monitorId, Math.floor(ts / HOUR) * HOUR, up, degraded, down, downSec, latSum, latCount, lat, lat);
      this.db
        .prepare(
          `insert into daily (monitor_id, day, total, up, degraded, down, down_sec, lat_sum, lat_count, lat_max)
           values (?, ?, 1, ?, ?, ?, ?, ?, ?, ?)
           on conflict (monitor_id, day) do update set
             total = total + 1, up = up + excluded.up, degraded = degraded + excluded.degraded,
             down = down + excluded.down, down_sec = down_sec + excluded.down_sec,
             lat_sum = lat_sum + excluded.lat_sum, lat_count = lat_count + excluded.lat_count,
             lat_max = max(coalesce(lat_max, excluded.lat_max), coalesce(excluded.lat_max, lat_max))`,
        )
        .run(monitorId, dayKey(ts), up, degraded, down, downSec, latSum, latCount, lat);
      this.db.exec("commit");
    } catch (err) {
      this.db.exec("rollback");
      throw err;
    }
  }

  getState(monitorId: string): MonitorState | null {
    const r = this.db.prepare("select * from state where monitor_id = ?").get(monitorId) as Row | undefined;
    if (!r) return null;
    return {
      monitorId,
      status: STATUS_BY_RANK[Number(r.status)]!,
      since: Number(r.since),
      lastTs: Number(r.last_ts),
      latency: r.latency === null ? null : Number(r.latency),
      message: String(r.message),
      detail: JSON.parse(String(r.detail)),
    };
  }

  setState(s: MonitorState): void {
    this.db
      .prepare(
        `insert into state (monitor_id, status, since, last_ts, latency, message, detail) values (?, ?, ?, ?, ?, ?, ?)
         on conflict (monitor_id) do update set status = excluded.status, since = excluded.since,
           last_ts = excluded.last_ts, latency = excluded.latency, message = excluded.message, detail = excluded.detail`,
      )
      .run(s.monitorId, STATUS_RANK[s.status], s.since, s.lastTs, s.latency, s.message, JSON.stringify(s.detail));
  }

  openIncident(monitorId: string, started: number, message: string): number {
    const r = this.db.prepare("insert into incidents (monitor_id, started, message) values (?, ?, ?)").run(monitorId, started, message);
    return Number(r.lastInsertRowid);
  }

  closeIncident(monitorId: string, ended: number): Incident | null {
    const open = this.db
      .prepare("select * from incidents where monitor_id = ? and ended is null order by started desc limit 1")
      .get(monitorId) as Row | undefined;
    if (!open) return null;
    this.db.prepare("update incidents set ended = ? where monitor_id = ? and ended is null").run(ended, monitorId);
    return { ...toIncident(open), ended };
  }

  openIncidentFor(monitorId: string): Incident | null {
    const r = this.db.prepare("select * from incidents where monitor_id = ? and ended is null limit 1").get(monitorId) as Row | undefined;
    return r ? toIncident(r) : null;
  }

  /** Incidents that were going on at any point after `since`, newest first. */
  incidents(since: number, monitorId?: string): Incident[] {
    const rows = monitorId
      ? this.db.prepare("select * from incidents where monitor_id = ? and coalesce(ended, ?) >= ? order by started desc").all(monitorId, Date.now(), since)
      : this.db.prepare("select * from incidents where coalesce(ended, ?) >= ? order by started desc").all(Date.now(), since);
    return (rows as Row[]).map(toIncident);
  }

  checks(monitorId: string, since: number, limit = 5000): StoredCheck[] {
    const rows = this.db
      .prepare("select ts, status, latency, message, detail from checks where monitor_id = ? and ts >= ? order by ts desc limit ?")
      .all(monitorId, since, limit) as Row[];
    return rows.reverse().map((r) => ({
      ts: Number(r.ts),
      status: STATUS_BY_RANK[Number(r.status)]!,
      latency: r.latency === null ? null : Number(r.latency),
      message: String(r.message),
      detail: JSON.parse(String(r.detail)),
    }));
  }

  hourly(monitorId: string, since: number): Bucket[] {
    const rows = this.db.prepare("select * from hourly where monitor_id = ? and hour >= ? order by hour").all(monitorId, Math.floor(since / HOUR) * HOUR) as Row[];
    return rows.map((r) => bucket(r, Number(r.hour)));
  }

  /** Daily rows keyed by German date, for the last `days` days including today. */
  daily(monitorId: string, days: number, now = Date.now()): Map<string, Bucket> {
    const from = dayKey(now - (days - 1) * DAY);
    const rows = this.db.prepare("select * from daily where monitor_id = ? and day >= ?").all(monitorId, from) as Row[];
    return new Map(rows.map((r) => [String(r.day), bucket(r, String(r.day))]));
  }

  /** Share of checks that found the service reachable (up or degraded). */
  uptime(monitorId: string, since: number): number | null {
    const r = this.db
      .prepare("select sum(total) as total, sum(down) as down from hourly where monitor_id = ? and hour >= ?")
      .get(monitorId, Math.floor(since / HOUR) * HOUR) as Row;
    const total = Number(r.total ?? 0);
    if (!total) return null;
    return (total - Number(r.down ?? 0)) / total;
  }

  prune(now = Date.now()): void {
    this.db.prepare("delete from checks where ts < ?").run(now - RAW_DAYS * DAY);
    this.db.prepare("delete from hourly where hour < ?").run(now - HOURLY_DAYS * DAY);
    this.db.prepare("delete from daily where day < ?").run(dayKey(now - DAILY_DAYS * DAY));
  }
}

function toIncident(r: Row): Incident {
  return {
    id: Number(r.id),
    monitorId: String(r.monitor_id),
    started: Number(r.started),
    ended: r.ended === null ? null : Number(r.ended),
    message: String(r.message),
  };
}
