import { promises as dns } from "node:dns";
import type { CheckResult } from "../types.ts";
import { describeError } from "./errors.ts";

export interface DnsQuery {
  name: string;
  type: "A" | "AAAA" | "MX";
  /** Every answer must be in this list, and at least one must come back. */
  expect: string[];
}

export interface DnsOptions {
  /** Authoritative name servers, by host name. */
  servers: string[];
  queries: DnsQuery[];
  slowMs: number;
}

export interface DnsAnswer {
  server: string;
  name: string;
  type: string;
  answers: string[];
  ms: number | null;
  error: string | null;
}

const serverIps = new Map<string, { ip: string; at: number }>();

async function serverIp(host: string): Promise<string> {
  const cached = serverIps.get(host);
  if (cached && Date.now() - cached.at < 3_600_000) return cached.ip;
  const [ip] = await dns.resolve4(host);
  if (!ip) throw new Error(`no address for ${host}`);
  serverIps.set(host, { ip, at: Date.now() });
  return ip;
}

async function ask(server: string, q: DnsQuery): Promise<DnsAnswer> {
  const base = { server, name: q.name, type: q.type };
  try {
    const resolver = new dns.Resolver({ timeout: 3000, tries: 2 });
    resolver.setServers([await serverIp(server)]);
    const start = performance.now();
    let answers: string[];
    if (q.type === "A") answers = await resolver.resolve4(q.name);
    else if (q.type === "AAAA") answers = await resolver.resolve6(q.name);
    else answers = (await resolver.resolveMx(q.name)).map((mx) => mx.exchange);
    const ms = Math.round((performance.now() - start) * 10) / 10;
    return { ...base, answers: answers.sort(), ms, error: null };
  } catch (err) {
    return { ...base, answers: [], ms: null, error: describeError(err) };
  }
}

/** True when the server gave an answer and every record is an expected one. */
export function answerMatches(a: DnsAnswer, q: DnsQuery): boolean {
  if (a.error || a.answers.length === 0) return false;
  const expected = q.expect.map((e) => e.toLowerCase());
  return a.answers.every((x) => expected.includes(x.toLowerCase()));
}

export function dnsResult(answers: DnsAnswer[], queries: DnsQuery[], slowMs: number): CheckResult {
  const wrong = answers.filter((a) => {
    const q = queries.find((x) => x.name === a.name && x.type === a.type)!;
    return !answerMatches(a, q);
  });
  const times = answers.map((a) => a.ms).filter((x): x is number => x !== null);
  const avg = times.length ? Math.round((times.reduce((s, x) => s + x, 0) / times.length) * 10) / 10 : null;
  const detail = { answers };
  if (wrong.length === answers.length) {
    return { status: "down", latencyMs: avg, message: "Kein Nameserver liefert die erwarteten Einträge.", detail };
  }
  if (wrong.length > 0) {
    const first = wrong[0]!;
    const what = first.error ?? `Antwort ${first.answers.join(", ") || "leer"}`;
    return {
      status: "degraded",
      latencyMs: avg,
      message: `${wrong.length} von ${answers.length} Abfragen mit falschem Ergebnis, z. B. ${first.name} bei ${first.server}: ${what}`,
      detail,
    };
  }
  if (avg !== null && avg > slowMs) {
    return { status: "degraded", latencyMs: avg, message: `Nameserver antworten verzögert (${avg} ms).`, detail };
  }
  return { status: "up", latencyMs: avg, message: "", detail };
}

export async function dnsProbe(opts: DnsOptions): Promise<CheckResult> {
  const jobs = opts.servers.flatMap((server) => opts.queries.map((q) => ask(server, q)));
  return dnsResult(await Promise.all(jobs), opts.queries, opts.slowMs);
}
