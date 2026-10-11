import { execFile } from "node:child_process";
import type { CheckResult } from "../types.ts";

export interface PingStats {
  sent: number;
  received: number;
  min: number | null;
  avg: number | null;
  max: number | null;
  /** Mean deviation of the round trips, i.e. jitter. */
  mdev: number | null;
}

/** Reads the summary lines of iputils ping (run with LC_ALL=C). */
export function parsePing(output: string): PingStats | null {
  const counts = /(\d+) packets transmitted, (\d+) (?:packets )?received/.exec(output);
  if (!counts) return null;
  const rtt = /= ([\d.]+)\/([\d.]+)\/([\d.]+)\/([\d.]+) ms/.exec(output);
  return {
    sent: Number(counts[1]),
    received: Number(counts[2]),
    min: rtt ? Number(rtt[1]) : null,
    avg: rtt ? Number(rtt[2]) : null,
    max: rtt ? Number(rtt[3]) : null,
    mdev: rtt ? Number(rtt[4]) : null,
  };
}

export interface PingOptions {
  host: string;
  family: 4 | 6;
  count?: number;
  slowMs: number;
}

function runPing(opts: PingOptions): Promise<string> {
  const count = opts.count ?? 5;
  const args = [`-${opts.family}`, "-n", "-c", String(count), "-i", "0.2", "-W", "2", "-w", String(count + 3), opts.host];
  return new Promise((resolve) => {
    execFile("ping", args, { env: { ...process.env, LC_ALL: "C" }, timeout: (count + 5) * 1000 }, (err, stdout, stderr) => {
      // ping exits 1 when nothing came back; the summary is still on stdout.
      resolve(`${stdout}\n${stderr}${err && !stdout ? `\n${err.message}` : ""}`);
    });
  });
}

export function pingResult(stats: PingStats | null, slowMs: number): CheckResult {
  if (!stats) return { status: "down", latencyMs: null, message: "Ping ließ sich nicht ausführen.", detail: {} };
  const loss = stats.sent ? Math.round(((stats.sent - stats.received) / stats.sent) * 100) : 100;
  const detail = { ...stats, loss };
  if (stats.received === 0) {
    return { status: "down", latencyMs: null, message: "Keine Antwort auf Ping (100 % Verlust).", detail };
  }
  if (loss > 0) {
    return { status: "degraded", latencyMs: stats.avg, message: `${loss} % der Pakete gingen verloren.`, detail };
  }
  if (stats.avg !== null && stats.avg > slowMs) {
    return {
      status: "degraded",
      latencyMs: stats.avg,
      message: `Hohe Laufzeit: ${stats.avg.toFixed(1)} ms (normal unter ${slowMs} ms).`,
      detail,
    };
  }
  return { status: "up", latencyMs: stats.avg, message: "", detail };
}

export async function pingProbe(opts: PingOptions): Promise<CheckResult> {
  return pingResult(parsePing(await runPing(opts)), opts.slowMs);
}
