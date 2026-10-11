import tls from "node:tls";
import type { CheckResult } from "../types.ts";
import { describeError, TimeoutError } from "./errors.ts";

export interface TlsOptions {
  host: string;
  port: number;
  /** Names the certificate must cover; defaults to the host. */
  names?: string[];
  /** Fewer days left than this counts as degraded. */
  warnDays: number;
  /** Fewer days left than this counts as down. */
  failDays: number;
  /** For mail servers: the first line the server sends must match. */
  greeting?: RegExp;
  slowMs: number;
  timeoutMs?: number;
}

interface Handshake {
  handshakeMs: number;
  greetingMs: number | null;
  greeting: string | null;
  validTo: Date;
  issuer: string;
  altNames: string[];
  protocol: string | null;
}

const DAY = 86_400_000;

function shake(opts: TlsOptions): Promise<Handshake> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  return new Promise((resolve, reject) => {
    const start = performance.now();
    let settled = false;
    let hs: Omit<Handshake, "greetingMs" | "greeting"> | null = null;
    let buffered = "";
    const finish = (err: unknown, value?: Handshake) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve(value!);
    };
    const socket = tls.connect({ host: opts.host, port: opts.port, servername: opts.host, rejectUnauthorized: true }, () => {
      const cert = socket.getPeerCertificate();
      hs = {
        handshakeMs: Math.round((performance.now() - start) * 10) / 10,
        validTo: new Date(cert.valid_to),
        issuer: [cert.issuer?.O, cert.issuer?.CN].filter(Boolean).join(", "),
        altNames: (cert.subjectaltname ?? "")
          .split(",")
          .map((s) => s.trim().replace(/^DNS:/, ""))
          .filter(Boolean),
        protocol: socket.getProtocol(),
      };
      if (!opts.greeting) finish(null, { ...hs, greetingMs: null, greeting: null });
    });
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffered += chunk;
      const line = buffered.split(/\r?\n/)[0];
      if (hs && line !== undefined && buffered.includes("\n")) {
        finish(null, { ...hs, greetingMs: Math.round((performance.now() - start) * 10) / 10, greeting: line.slice(0, 200) });
      }
    });
    socket.on("error", (err) => finish(err));
    const timer = setTimeout(() => finish(new TimeoutError(timeoutMs)), timeoutMs);
  });
}

/** Wildcard-aware check that a certificate covers a name. */
export function certCovers(altNames: string[], name: string): boolean {
  const n = name.toLowerCase();
  return altNames.some((alt) => {
    const a = alt.toLowerCase();
    if (a === n) return true;
    if (a.startsWith("*.")) {
      const rest = n.slice(n.indexOf(".") + 1);
      return n.includes(".") && rest === a.slice(2);
    }
    return false;
  });
}

export function tlsResult(h: Handshake, opts: TlsOptions, now = Date.now()): CheckResult {
  const daysLeft = Math.floor((h.validTo.getTime() - now) / DAY);
  const latency = h.greetingMs ?? h.handshakeMs;
  const detail = {
    daysLeft,
    validTo: h.validTo.toISOString(),
    issuer: h.issuer,
    names: h.altNames.length,
    protocol: h.protocol,
    handshakeMs: h.handshakeMs,
    greeting: h.greeting,
  };
  const missing = (opts.names ?? [opts.host]).filter((n) => !certCovers(h.altNames, n));
  if (missing.length) {
    return { status: "down", latencyMs: latency, message: `Zertifikat deckt ${missing.join(", ")} nicht ab.`, detail };
  }
  if (opts.greeting && !(h.greeting && opts.greeting.test(h.greeting))) {
    return { status: "down", latencyMs: latency, message: "Der Server meldet sich nicht wie erwartet.", detail };
  }
  if (daysLeft < opts.failDays) {
    return { status: "down", latencyMs: latency, message: `Zertifikat läuft in ${daysLeft} Tagen ab.`, detail };
  }
  if (daysLeft < opts.warnDays) {
    return { status: "degraded", latencyMs: latency, message: `Zertifikat läuft in ${daysLeft} Tagen ab und wurde noch nicht erneuert.`, detail };
  }
  if (latency > opts.slowMs) {
    return { status: "degraded", latencyMs: latency, message: `Langsamer Verbindungsaufbau: ${Math.round(latency)} ms.`, detail };
  }
  return { status: "up", latencyMs: latency, message: "", detail };
}

export async function tlsProbe(opts: TlsOptions): Promise<CheckResult> {
  try {
    return tlsResult(await shake(opts), opts);
  } catch (err) {
    return { status: "down", latencyMs: null, message: describeError(err), detail: {} };
  }
}
