import net from "node:net";
import type { CheckResult, Monitor } from "./types.ts";
import type { Store } from "./db.ts";
import type { Alerter } from "./alerts.ts";

const RETRY_MS = 5_000;
const PUBLIC_URL = "https://status.platzeo.de";

/**
 * Is this server's own connection to the internet fine? Asked before a
 * failure is stored: when netcup's network has a problem, every check fails
 * at once and none of that is Platzeo's fault, so such results are dropped.
 */
let vantage: { ok: boolean; at: number } | null = null;

function tcpReachable(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const end = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => end(false));
    socket.once("connect", () => end(true));
    socket.once("error", () => end(false));
  });
}

export async function vantageOk(): Promise<boolean> {
  if (vantage && Date.now() - vantage.at < 30_000) return vantage.ok;
  const results = await Promise.all([tcpReachable("1.1.1.1", 443, 3000), tcpReachable("9.9.9.9", 443, 3000), tcpReachable("8.8.8.8", 443, 3000)]);
  vantage = { ok: results.some(Boolean), at: Date.now() };
  return vantage.ok;
}

async function safeRun(m: Monitor): Promise<CheckResult> {
  try {
    return await m.run();
  } catch (err) {
    return { status: "down", latencyMs: null, message: `Interner Fehler der Prüfung: ${err instanceof Error ? err.message : err}`, detail: {} };
  }
}

export interface SchedulerDeps {
  store: Store;
  alerter: Alerter;
  checkVantage?: () => Promise<boolean>;
  retryMs?: number;
  now?: () => number;
}

/**
 * Runs one check with the rules the page relies on: a failure is checked a
 * second time before it counts, and a failure seen while this server is
 * itself offline is not stored at all.
 */
export async function checkOnce(m: Monitor, deps: SchedulerDeps): Promise<CheckResult | null> {
  const { store, alerter } = deps;
  const now = deps.now ?? Date.now;
  const prev = store.getState(m.id);
  let result = await safeRun(m);
  if (result.status === "down" && prev?.status !== "down") {
    await new Promise((r) => setTimeout(r, deps.retryMs ?? RETRY_MS));
    result = await safeRun(m);
  }
  if (result.status === "down" && !(await (deps.checkVantage ?? vantageOk)())) {
    console.warn(`[${m.id}] failed while this server is offline; result dropped`);
    return null;
  }

  const ts = now();
  store.record(m.id, ts, result, m.intervalSec);
  const changed = !prev || prev.status !== result.status;
  store.setState({
    monitorId: m.id,
    status: result.status,
    since: changed ? ts : prev.since,
    lastTs: ts,
    latency: result.latencyMs,
    message: result.message,
    detail: result.detail,
  });

  const url = `${PUBLIC_URL}/check/${m.id}`;
  if (result.status === "down" && !store.openIncidentFor(m.id)) {
    store.openIncident(m.id, ts, result.message);
    alerter.push({ kind: "down", monitorName: m.name, message: result.message, at: ts, url });
  } else if (result.status !== "down") {
    const closed = store.closeIncident(m.id, ts);
    if (closed) {
      alerter.push({ kind: "recovered", monitorName: m.name, message: "", at: ts, durationSec: (ts - closed.started) / 1000, url });
    }
  }
  return result;
}

export function startScheduler(monitors: Monitor[], deps: SchedulerDeps): () => void {
  const timers = new Set<NodeJS.Timeout>();
  let stopped = false;

  monitors.forEach((m, i) => {
    const loop = async () => {
      if (stopped) return;
      const started = Date.now();
      try {
        await checkOnce(m, deps);
      } catch (err) {
        console.error(`[${m.id}]`, err);
      }
      if (stopped) return;
      const wait = Math.max(1000, m.intervalSec * 1000 - (Date.now() - started));
      const t = setTimeout(() => {
        timers.delete(t);
        void loop();
      }, wait);
      timers.add(t);
    };
    // Spread the first checks over a few seconds so they don't all hit at once.
    const t = setTimeout(() => {
      timers.delete(t);
      void loop();
    }, 500 + i * 700);
    timers.add(t);
  });

  const prune = setInterval(() => deps.store.prune(), 6 * 3_600_000);
  deps.store.prune();

  return () => {
    stopped = true;
    for (const t of timers) clearTimeout(t);
    clearInterval(prune);
  };
}
