import http from "node:http";
import https from "node:https";
import type { IncomingHttpHeaders } from "node:http";
import type { TLSSocket } from "node:tls";
import type { CheckResult } from "../types.ts";
import { describeError, TimeoutError } from "./errors.ts";

export const USER_AGENT = "PlatzeoStatus/1.0 (+https://status.platzeo.de)";

const MAX_BODY = 2 * 1024 * 1024;

export interface HttpResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

export interface HttpProbeOptions {
  url: string | (() => string);
  method?: "GET" | "POST" | "HEAD";
  headers?: Record<string, string>;
  body?: string;
  expectStatus: number[];
  /** Slower than this counts as degraded. */
  slowMs: number;
  timeoutMs?: number;
  /** Returns a sentence when the answer is wrong, null when it is right. */
  validate?: (res: HttpResponse) => string | null;
}

/** Milliseconds of each phase of one request, measured on a fresh connection. */
export interface HttpPhases {
  dns: number;
  connect: number;
  tls: number;
  server: number;
  transfer: number;
}

interface RawResult {
  res: HttpResponse;
  phases: HttpPhases;
  total: number;
  remoteAddress: string | null;
  tlsProtocol: string | null;
}

function round(ms: number): number {
  return Math.round(ms * 10) / 10;
}

/**
 * One request on its own connection (no keep-alive), so every check pays for
 * DNS, TCP and TLS like a first-time visitor does, and the phases can be
 * told apart.
 */
export function timedRequest(opts: HttpProbeOptions): Promise<RawResult> {
  const url = new URL(typeof opts.url === "function" ? opts.url() : opts.url);
  const mod = url.protocol === "https:" ? https : http;
  const timeoutMs = opts.timeoutMs ?? 15_000;

  return new Promise((resolve, reject) => {
    const start = performance.now();
    const t: { dns?: number; connect?: number; tls?: number; first?: number } = {};
    let settled = false;
    const done = (err: unknown, value?: RawResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(value!);
    };

    const headers: Record<string, string> = {
      "user-agent": USER_AGENT,
      accept: "*/*",
      "cache-control": "no-cache",
      ...opts.headers,
    };
    if (opts.body !== undefined) headers["content-length"] = String(Buffer.byteLength(opts.body));

    const req = mod.request(
      url,
      { method: opts.method ?? "GET", headers, agent: false },
      (res) => {
        t.first = performance.now();
        const chunks: Buffer[] = [];
        let size = 0;
        const socket = res.socket as TLSSocket | null;
        const remoteAddress = socket?.remoteAddress ?? null;
        const tlsProtocol =
          socket && typeof socket.getProtocol === "function" ? socket.getProtocol() : null;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size <= MAX_BODY) chunks.push(chunk);
        });
        res.on("error", (err) => done(err));
        res.on("end", () => {
          const end = performance.now();
          const connectStart = t.dns ?? start;
          const connected = t.connect ?? connectStart;
          const secured = t.tls ?? connected;
          done(null, {
            res: {
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString("utf8"),
            },
            phases: {
              dns: round(connectStart - start),
              connect: round(connected - connectStart),
              tls: round(secured - connected),
              server: round(t.first! - secured),
              transfer: round(end - t.first!),
            },
            total: round(end - start),
            remoteAddress,
            tlsProtocol,
          });
        });
      },
    );
    req.on("socket", (socket) => {
      socket.once("lookup", () => (t.dns = performance.now()));
      socket.once("connect", () => (t.connect = performance.now()));
      socket.once("secureConnect", () => (t.tls = performance.now()));
    });
    req.on("error", (err) => done(err));
    const timer = setTimeout(() => {
      const err = new TimeoutError(timeoutMs);
      req.destroy(err);
      done(err);
    }, timeoutMs);
    req.end(opts.body);
  });
}

export async function httpProbe(opts: HttpProbeOptions): Promise<CheckResult> {
  let raw: RawResult;
  try {
    raw = await timedRequest(opts);
  } catch (err) {
    return { status: "down", latencyMs: null, message: describeError(err), detail: {} };
  }
  const detail: Record<string, unknown> = {
    code: raw.res.status,
    phases: raw.phases,
    remoteAddress: raw.remoteAddress,
    tlsProtocol: raw.tlsProtocol,
    bytes: Buffer.byteLength(raw.res.body),
  };
  if (!opts.expectStatus.includes(raw.res.status)) {
    return {
      status: "down",
      latencyMs: raw.total,
      message: `HTTP-Status ${raw.res.status}, erwartet ${opts.expectStatus.join(" oder ")}.`,
      detail,
    };
  }
  const problem = opts.validate?.(raw.res) ?? null;
  if (problem) return { status: "down", latencyMs: raw.total, message: problem, detail };
  if (raw.total > opts.slowMs) {
    return {
      status: "degraded",
      latencyMs: raw.total,
      message: `Antwortzeit ${Math.round(raw.total)} ms, üblich sind unter ${opts.slowMs} ms.`,
      detail,
    };
  }
  return { status: "up", latencyMs: raw.total, message: "", detail };
}

/** Parses a JSON body, or returns null. */
export function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}
