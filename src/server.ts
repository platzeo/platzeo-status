import http from "node:http";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "./db.ts";
import { buildMonitors, GROUPS } from "./monitors.ts";
import { loadNotices, type Notice } from "./notices.ts";
import { Alerter, alertConfigFromEnv } from "./alerts.ts";
import { startScheduler } from "./scheduler.ts";
import { buildPage, summarize, type MonitorSummary } from "./model.ts";
import { monitorPage, notFoundPage, overviewPage, RANGES, type Range } from "./render/pages.ts";
import { esc } from "./render/html.ts";
import type { Group, Monitor } from "./types.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PUBLIC = join(ROOT, "public");

const TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

const SECURITY_HEADERS = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
};

export interface App {
  store: Store;
  groups: Group[];
  monitors: Monitor[];
  notices: Notice[];
  release: string;
}

function summaryJson(s: MonitorSummary) {
  return {
    id: s.monitor.id,
    name: s.monitor.name,
    group: s.monitor.group,
    kind: s.monitor.kind,
    target: s.monitor.target,
    intervalSec: s.monitor.intervalSec,
    status: s.status,
    since: s.since ? new Date(s.since).toISOString() : null,
    lastCheck: s.lastTs ? new Date(s.lastTs).toISOString() : null,
    latencyMs: s.latency,
    message: s.message || null,
    detail: s.detail,
    uptime: { "24h": s.uptime.h24, "7d": s.uptime.d7, "30d": s.uptime.d30, "90d": s.uptime.d90 },
    days: s.days.map((d) => ({ day: d.day, status: d.status, uptime: d.uptime, downSec: d.downSec, latencyAvgMs: d.latAvg })),
  };
}

function atom(app: App, now: number): string {
  const model = buildPage(app.store, app.groups, app.monitors, app.notices, now);
  const entries = [
    ...app.notices.filter((n) => n.start <= now || n.type === "maintenance"),
  ]
    .map((n) => ({ id: `notice:${n.file}`, at: n.start, updated: n.end ?? n.start, title: n.title, text: n.body, link: "https://status.platzeo.de/" }))
    .concat(
      model.history
        .filter((e) => e.kind === "incident")
        .map((e) => {
          const i = (e as Extract<typeof e, { kind: "incident" }>).incident;
          const name = (e as Extract<typeof e, { kind: "incident" }>).monitorName;
          return {
            id: `incident:${i.id}`,
            at: i.started,
            updated: i.ended ?? i.started,
            title: i.ended ? `${name} war gestört` : `${name} ist gestört`,
            text: i.message,
            link: `https://status.platzeo.de/check/${i.monitorId}`,
          };
        }),
    )
    .sort((a, b) => b.updated - a.updated)
    .slice(0, 50);
  const updated = new Date(entries[0]?.updated ?? now).toISOString();
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Platzeo Systemstatus</title>
  <id>https://status.platzeo.de/</id>
  <link href="https://status.platzeo.de/"/>
  <link rel="self" href="https://status.platzeo.de/feed.xml"/>
  <updated>${updated}</updated>
${entries
  .map(
    (e) => `  <entry>
    <id>https://status.platzeo.de/#${esc(e.id)}</id>
    <title>${esc(e.title)}</title>
    <link href="${esc(e.link)}"/>
    <published>${new Date(e.at).toISOString()}</published>
    <updated>${new Date(e.updated).toISOString()}</updated>
    <author><name>Platzeo</name></author>
    <content type="text">${esc(e.text)}</content>
  </entry>`,
  )
  .join("\n")}
</feed>
`;
}

function badge(status: string): string {
  const text = { up: "läuft", degraded: "eingeschränkt", down: "gestört", maintenance: "Wartung", unknown: "unbekannt" }[status] ?? status;
  const color = { up: "#0b7f0b", degraded: "#9a6700", down: "#c03030", maintenance: "#4a6572", unknown: "#6f797f" }[status] ?? "#6f797f";
  const left = 52;
  const right = 10 + text.length * 7;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${left + right}" height="20" role="img" aria-label="platzeo: ${text}">
<rect width="${left}" height="20" rx="3" fill="#14422b"/><rect x="${left - 3}" width="${right + 3}" height="20" rx="3" fill="${color}"/><rect x="${left - 3}" width="3" height="20" fill="${color}"/>
<g fill="#fff" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11"><text x="7" y="14">platzeo</text><text x="${left + 5}" y="14">${text}</text></g>
</svg>`;
}

function send(res: http.ServerResponse, status: number, type: string, body: string | Buffer, extra: Record<string, string> = {}, head = false): void {
  res.writeHead(status, { "content-type": type, "content-length": String(Buffer.byteLength(body)), ...SECURITY_HEADERS, ...extra });
  res.end(head ? undefined : body);
}

function serveStatic(path: string, res: http.ServerResponse, head: boolean): boolean {
  const file = normalize(join(PUBLIC, path));
  if (!file.startsWith(PUBLIC)) return false;
  try {
    if (!statSync(file).isFile()) return false;
  } catch {
    return false;
  }
  const type = TYPES[extname(file)];
  if (!type) return false;
  // Fonts and images never change under one name; css and js carry ?v=release.
  const cache = /\.(woff2|svg|ico)$/.test(file) ? "public, max-age=2592000" : "public, max-age=31536000, immutable";
  send(res, 200, type, readFileSync(file), { "cache-control": cache }, head);
  return true;
}

export function handler(app: App) {
  return (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const head = req.method === "HEAD";
    if (req.method !== "GET" && !head) return send(res, 405, "text/plain; charset=utf-8", "Method not allowed", { allow: "GET, HEAD" });
    const now = Date.now();
    const page = { "cache-control": "public, max-age=10" };
    const api = { "cache-control": "public, max-age=10", "access-control-allow-origin": "*" };
    try {
      const p = url.pathname;
      if (p === "/healthz") return send(res, 200, "text/plain; charset=utf-8", `ok ${app.release}\n`, { "cache-control": "no-store" }, head);
      if (p === "/") {
        return send(res, 200, "text/html; charset=utf-8", overviewPage(buildPage(app.store, app.groups, app.monitors, app.notices, now)), page, head);
      }
      const check = /^\/check\/([a-z0-9-]+)$/.exec(p);
      if (check) {
        const m = app.monitors.find((x) => x.id === check[1]);
        if (m) {
          const r = url.searchParams.get("range") ?? "24h";
          const range = (r in RANGES ? r : "24h") as Range;
          return send(res, 200, "text/html; charset=utf-8", monitorPage(summarize(app.store, m, now), app.store, range, now), page, head);
        }
      }
      if (p === "/api/status") {
        const model = buildPage(app.store, app.groups, app.monitors, app.notices, now);
        const body = {
          status: model.overall,
          checkedAt: model.lastCheck ? new Date(model.lastCheck).toISOString() : null,
          groups: model.groups.map((g) => ({ id: g.group.id, name: g.group.name, status: g.status, checks: g.monitors.map(summaryJson) })),
          notices: [...model.activeNotices, ...model.upcomingNotices].map((n) => ({
            title: n.title,
            type: n.type,
            start: new Date(n.start).toISOString(),
            end: n.end ? new Date(n.end).toISOString() : null,
            affects: n.affects,
            body: n.body,
          })),
          incidents: model.history
            .filter((e) => e.kind === "incident")
            .map((e) => {
              const i = (e as Extract<typeof e, { kind: "incident" }>).incident;
              return { check: i.monitorId, started: new Date(i.started).toISOString(), ended: i.ended ? new Date(i.ended).toISOString() : null, message: i.message };
            }),
        };
        return send(res, 200, "application/json; charset=utf-8", JSON.stringify(body), api, head);
      }
      const apiCheck = /^\/api\/checks\/([a-z0-9-]+)$/.exec(p);
      if (apiCheck) {
        const m = app.monitors.find((x) => x.id === apiCheck[1]);
        if (m) {
          const r = url.searchParams.get("range") ?? "24h";
          const range = (r in RANGES ? r : "24h") as Range;
          const from = now - RANGES[range].ms;
          const body =
            range === "24h"
              ? { check: m.id, range, results: app.store.checks(m.id, from).map((c) => ({ at: new Date(c.ts).toISOString(), status: c.status, latencyMs: c.latency, message: c.message || null, detail: c.detail })) }
              : { check: m.id, range, hours: app.store.hourly(m.id, from).map((b) => ({ hour: new Date(Number(b.key)).toISOString(), checks: b.total, up: b.up, degraded: b.degraded, down: b.down, latencyAvgMs: b.latAvg, latencyMinMs: b.latMin, latencyMaxMs: b.latMax })) };
          return send(res, 200, "application/json; charset=utf-8", JSON.stringify(body), api, head);
        }
      }
      if (p === "/feed.xml") return send(res, 200, "application/atom+xml; charset=utf-8", atom(app, now), page, head);
      if (p === "/badge.svg") {
        const model = buildPage(app.store, app.groups, app.monitors, app.notices, now);
        return send(res, 200, "image/svg+xml", badge(model.overall), { "cache-control": "public, max-age=60", "access-control-allow-origin": "*" }, head);
      }
      if (p === "/robots.txt") return send(res, 200, "text/plain; charset=utf-8", "User-agent: *\nAllow: /\n", page, head);
      if (!p.includes("..") && serveStatic(p, res, head)) return;
      return send(res, 404, "text/html; charset=utf-8", notFoundPage(), { "cache-control": "no-store" }, head);
    } catch (err) {
      console.error(req.url, err);
      return send(res, 500, "text/plain; charset=utf-8", "Interner Fehler", { "cache-control": "no-store" }, head);
    }
  };
}

function main(): void {
  const dataDir = process.env.STATUS_DATA_DIR ?? "/var/lib/platzeo-status";
  mkdirSync(dataDir, { recursive: true });
  const store = new Store(join(dataDir, "status.db"));
  const monitors = buildMonitors();
  const notices = loadNotices(join(ROOT, "notices"), new Set(buildMonitors({ STATUS_JMAP_USER: "x", STATUS_JMAP_PASSWORD: "x" }).map((m) => m.id)));
  const alerter = new Alerter(alertConfigFromEnv());
  const release = process.env.STATUS_RELEASE ?? "dev";
  const app: App = { store, groups: GROUPS, monitors, notices, release };

  const stop = process.env.STATUS_NO_CHECKS ? () => {} : startScheduler(monitors, { store, alerter });
  const port = Number(process.env.STATUS_PORT ?? 3080);
  const host = process.env.STATUS_HOST ?? "127.0.0.1";
  const server = http.createServer(handler(app));
  server.listen(port, host, () => {
    console.log(`platzeo-status ${release} on http://${host}:${port}, ${monitors.length} checks, ${notices.length} notices, alerts ${alerter.enabled ? "on" : "off"}`);
  });

  const shutdown = async () => {
    stop();
    server.close();
    await alerter.flush();
    store.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) main();
