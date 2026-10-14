import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { parsePing, pingResult } from "../src/probes/ping.ts";
import { answerMatches, dnsResult, type DnsAnswer } from "../src/probes/dns.ts";
import { certCovers, tlsResult } from "../src/probes/tls.ts";
import { httpProbe } from "../src/probes/http.ts";

const PING_OK = `PING 62.176.249.203 (62.176.249.203) 56(84) bytes of data.
64 bytes from 62.176.249.203: icmp_seq=1 ttl=56 time=11.5 ms

--- 62.176.249.203 ping statistics ---
5 packets transmitted, 5 received, 0% packet loss, time 802ms
rtt min/avg/max/mdev = 11.402/11.517/11.701/0.105 ms`;

const PING_LOSS = `--- x ping statistics ---
5 packets transmitted, 3 received, 40% packet loss, time 900ms
rtt min/avg/max/mdev = 10.0/12.0/14.0/1.5 ms`;

const PING_NONE = `--- x ping statistics ---
5 packets transmitted, 0 received, 100% packet loss, time 4100ms
`;

test("ping: parses iputils output", () => {
  assert.deepEqual(parsePing(PING_OK), { sent: 5, received: 5, min: 11.402, avg: 11.517, max: 11.701, mdev: 0.105 });
  assert.equal(parsePing("ping: unknown host"), null);
});

test("ping: loss is degraded, no replies is down, slow is degraded", () => {
  assert.equal(pingResult(parsePing(PING_OK), 60).status, "up");
  const lossy = pingResult(parsePing(PING_LOSS), 60);
  assert.equal(lossy.status, "degraded");
  assert.equal(lossy.detail.loss, 40);
  assert.equal(pingResult(parsePing(PING_NONE), 60).status, "down");
  assert.equal(pingResult(parsePing(PING_OK), 5).status, "degraded");
  assert.equal(pingResult(null, 60).status, "down");
});

function answer(server: string, answers: string[], error: string | null = null): DnsAnswer {
  return { server, name: "platzeo.de", type: "A", answers, ms: error ? null : 20, error };
}

test("dns: every server must give only expected records", () => {
  const q = { name: "platzeo.de", type: "A" as const, expect: ["1.2.3.4"] };
  assert.equal(answerMatches(answer("a", ["1.2.3.4"]), q), true);
  assert.equal(answerMatches(answer("a", ["1.2.3.4", "9.9.9.9"]), q), false);
  assert.equal(answerMatches(answer("a", []), q), false);
  assert.equal(dnsResult([answer("a", ["1.2.3.4"]), answer("b", ["1.2.3.4"])], [q], 500).status, "up");
  assert.equal(dnsResult([answer("a", ["1.2.3.4"]), answer("b", ["6.6.6.6"])], [q], 500).status, "degraded");
  assert.equal(dnsResult([answer("a", [], "timeout"), answer("b", ["6.6.6.6"])], [q], 500).status, "down");
});

test("tls: wildcard and exact names", () => {
  assert.equal(certCovers(["platzeo.de", "*.platzeo.de"], "bella.platzeo.de"), true);
  assert.equal(certCovers(["*.platzeo.de"], "a.b.platzeo.de"), false);
  assert.equal(certCovers(["*.platzeo.de"], "platzeo.de"), false);
  assert.equal(certCovers(["www.platzeo.de"], "WWW.platzeo.de"), true);
});

test("tls: days left decide the status", () => {
  const now = Date.parse("2026-10-01T00:00:00Z");
  const hs = (days: number) => ({
    handshakeMs: 30,
    greetingMs: null,
    greeting: null,
    validTo: new Date(now + days * 86_400_000 + 3_600_000),
    issuer: "Let's Encrypt",
    altNames: ["platzeo.de"],
    protocol: "TLSv1.3",
  });
  const opts = { host: "platzeo.de", port: 443, warnDays: 21, failDays: 7, slowMs: 1000 };
  assert.equal(tlsResult(hs(60), opts, now).status, "up");
  assert.equal(tlsResult(hs(20), opts, now).status, "degraded");
  assert.equal(tlsResult(hs(5), opts, now).status, "down");
  assert.equal(tlsResult(hs(60), { ...opts, names: ["oauth.platzeo.de"] }, now).status, "down");
  assert.equal(tlsResult(hs(60), { ...opts, greeting: /^\* OK/ }, now).status, "down");
});

async function withServer(handler: http.RequestListener, fn: (base: string) => Promise<void>) {
  const server = http.createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.close();
  }
}

test("http: status, validation, slowness and phases", async () => {
  await withServer(
    (req, res) => {
      if (req.url === "/ok") return res.end(JSON.stringify({ ok: true }));
      if (req.url === "/bad") return res.end(JSON.stringify({ ok: false }));
      if (req.url === "/slow") return void setTimeout(() => res.end("{}"), 120);
      res.statusCode = 500;
      res.end();
    },
    async (base) => {
      const validate = (r: { body: string }) => (JSON.parse(r.body).ok ? null : "nicht ok");
      const ok = await httpProbe({ url: `${base}/ok`, expectStatus: [200], slowMs: 1000, validate });
      assert.equal(ok.status, "up");
      assert.equal(ok.detail.code, 200);
      const phases = ok.detail.phases as Record<string, number>;
      assert.deepEqual(Object.keys(phases), ["dns", "connect", "tls", "server", "transfer"]);
      assert.ok(ok.latencyMs! >= phases.server!);

      const bad = await httpProbe({ url: `${base}/bad`, expectStatus: [200], slowMs: 1000, validate });
      assert.equal(bad.status, "down");
      assert.equal(bad.message, "nicht ok");

      const err = await httpProbe({ url: `${base}/err`, expectStatus: [200], slowMs: 1000 });
      assert.equal(err.status, "down");
      assert.equal(err.message, "HTTP-Status 500, erwartet 200.");

      const slow = await httpProbe({ url: `${base}/slow`, expectStatus: [200], slowMs: 50 });
      assert.equal(slow.status, "degraded");
    },
  );
});

test("http: a server that never answers times out as down", async () => {
  await withServer(
    () => {},
    async (base) => {
      const r = await httpProbe({ url: `${base}/`, expectStatus: [200], slowMs: 1000, timeoutMs: 200 });
      assert.equal(r.status, "down");
      assert.match(r.message, /Zeitüberschreitung/);
    },
  );
});

test("http: refused connection is down with a readable reason", async () => {
  const r = await httpProbe({ url: "http://127.0.0.1:1/", expectStatus: [200], slowMs: 1000, timeoutMs: 2000 });
  assert.equal(r.status, "down");
  assert.equal(r.message, "Der Server lehnt die Verbindung ab.");
});
