import type { Store } from "../db.ts";
import type { HistoryEntry, MonitorSummary, Overall, PageModel } from "../model.ts";
import { average, p95 } from "../model.ts";
import type { Notice } from "../notices.ts";
import type { MonitorKind, Status } from "../types.ts";
import { downsample, latencyChart, phaseChart, statusIcon, STATUS_LABEL, uptimeBars, type LatencyPoint, type Phases } from "./charts.ts";
import { fmt, html, type Html } from "./html.ts";
import { markdown } from "./markdown.ts";

const KIND_LABEL: Record<MonitorKind, string> = {
  http: "HTTPS-Abruf",
  ping: "Ping",
  dns: "DNS-Abfrage",
  tls: "TLS-Verbindung",
  jmap: "Anmeldung per JMAP",
};

const LATENCY_LABEL: Record<MonitorKind, string> = {
  http: "Antwortzeit",
  ping: "Laufzeit (Ping)",
  dns: "Antwortzeit der Nameserver",
  tls: "Verbindungsaufbau",
  jmap: "Antwortzeit",
};

export interface LayoutOptions {
  title: string;
  description: string;
  path: string;
  /** Seconds until the browser fetches the page content again. */
  refreshSec?: number;
}

export function layout(opts: LayoutOptions, body: Html): string {
  return html`<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${opts.title}</title>
<meta name="description" content="${opts.description}">
<link rel="canonical" href="https://status.platzeo.de${opts.path}">
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/platzeo-icon-green.svg" type="image/svg+xml">
<link rel="alternate" type="application/atom+xml" title="Störungen bei Platzeo" href="/feed.xml">
<link rel="preload" href="/fonts/manrope-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/inter-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/style.css?v=${ASSET_VERSION}">
<meta name="theme-color" content="#f7f9fb" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#121517" media="(prefers-color-scheme: dark)">
<script src="/app.js?v=${ASSET_VERSION}" defer></script>
</head>
<body${opts.refreshSec ? html` data-refresh="${opts.refreshSec}"` : ""}>
<div class="page">
<header class="site-header">
  <a class="logo" href="/" aria-label="Platzeo Systemstatus, Startseite"><img src="/platzeo-header.svg" alt="Platzeo" width="134" height="35"></a>
  <a class="header-link" href="https://www.platzeo.de/">Zu platzeo.de</a>
</header>
<main id="main">
${body}
</main>
<footer class="site-footer">
  <div>
    <h2>So prüfen wir</h2>
    <p>Die Prüfungen laufen auf einem eigenen Server bei einem anderen Anbieter, außerhalb des Rechenzentrums von platzeo.de. So sehen wir dasselbe wie Gäste und Restaurants. Schlägt eine Prüfung fehl, wiederholen wir sie nach fünf Sekunden; erst dann gilt sie als Ausfall.</p>
    <p>Langsam heißt: Die Antwort kam, aber deutlich später als sonst. Verfügbarkeit zählt jede Prüfung, die eine richtige Antwort bekam, auch eine langsame.</p>
  </div>
  <div>
    <h2>Fragen</h2>
    <p>Etwas funktioniert nicht, obwohl hier alles läuft? Schreiben Sie uns an <a href="mailto:support@platzeo.de">support@platzeo.de</a>.</p>
    <p class="footer-links"><a href="/api/status">Daten als JSON</a><a href="/feed.xml">Störungen als Feed</a><a href="https://www.platzeo.de/impressum">Impressum</a><a href="https://www.platzeo.de/datenschutz">Datenschutz</a></p>
  </div>
</footer>
</div>
<div class="tip" role="tooltip" hidden></div>
</body>
</html>`.value;
}

export const ASSET_VERSION = process.env.STATUS_RELEASE?.slice(0, 12) || "dev";

const OVERALL_TEXT: Record<Overall, string> = {
  up: "Alle Systeme laufen.",
  degraded: "Einige Dienste sind eingeschränkt.",
  down: "Es gibt eine Störung.",
  maintenance: "Wartungsarbeiten laufen.",
  unknown: "Noch keine Messwerte.",
};

function overallIcon(o: Overall): Html {
  return statusIcon(o === "maintenance" ? "maintenance" : o, 32);
}

function noticeRange(n: Notice): string {
  const start = fmt.when(n.start);
  if (n.end === null) return `Seit ${start.replace(/^(um|am) /, "")}`;
  return `${fmt.date(n.start)}, ${fmt.time(n.start)} bis ${fmt.date(n.end) === fmt.date(n.start) ? "" : `${fmt.date(n.end)}, `}${fmt.time(n.end)} Uhr`;
}

function noticeBlock(n: Notice, names: Map<string, string>, state: "active" | "upcoming" | "past"): Html {
  const icon = n.type === "maintenance" ? statusIcon("maintenance", 20) : statusIcon(state === "past" ? "up" : "degraded", 20);
  const kind = n.type === "maintenance" ? (state === "upcoming" ? "Geplante Wartung" : "Wartung") : "Störung";
  const affected = n.affects.map((id) => names.get(id)).filter(Boolean);
  return html`<article class="notice notice-${n.type}">
  <h3>${icon}<span>${n.title}</span></h3>
  <p class="meta">${kind} · ${noticeRange(n)}${affected.length ? ` · betrifft ${affected.join(", ")}` : ""}</p>
  <div class="prose">${markdown(n.body)}</div>
</article>`;
}

function statusWord(s: Status | "unknown"): Html {
  return html`<span class="state state-${s}">${statusIcon(s, 18)}<span>${STATUS_LABEL[s]}</span></span>`;
}

function monitorRow(s: MonitorSummary): Html {
  const m = s.monitor;
  return html`<li class="row">
  <div class="row-head">
    <a class="row-name" href="/check/${m.id}">${m.name}</a>
    <span class="row-figures"><span class="latency" title="${LATENCY_LABEL[m.kind]} der letzten Prüfung">${fmt.ms(s.latency)}</span>${statusWord(s.status)}</span>
  </div>
  ${s.status !== "up" && s.message ? html`<p class="row-message">${s.message}</p>` : ""}
  ${uptimeBars(s.days, m.name, s.uptime.d90)}
  <div class="row-foot muted"><span class="span-long">vor 90 Tagen</span><span class="span-short">vor 30 Tagen</span><span>${fmt.pct(s.uptime.d90)} verfügbar in 90 Tagen</span><span>heute</span></div>
</li>`;
}

function historyItem(e: HistoryEntry, names: Map<string, string>): Html {
  if (e.kind === "notice") return noticeBlock(e.notice, names, "past");
  const i = e.incident;
  const duration = i.ended ? fmt.duration((i.ended - i.started) / 1000) : null;
  return html`<article class="incident">
  <h3>${statusIcon(i.ended ? "up" : "down", 20)}<span><a href="/check/${e.monitorId}">${e.monitorName}</a> ${i.ended ? "war gestört" : "ist gestört"}</span></h3>
  <p class="meta">${fmt.date(i.started)}, ${fmt.time(i.started)} Uhr${duration ? ` · ${duration}` : " · dauert an"}</p>
  ${i.message ? html`<p>${i.message}</p>` : ""}
</article>`;
}

export function overviewPage(model: PageModel): string {
  const names = new Map(model.groups.flatMap((g) => g.monitors.map((s) => [s.monitor.id, s.monitor.name] as const)));
  const down = model.groups.flatMap((g) => g.monitors).filter((s) => s.status === "down");
  const slow = model.groups.flatMap((g) => g.monitors).filter((s) => s.status === "degraded");
  let detail = "";
  if (down.length) detail = `Gestört: ${down.map((s) => s.monitor.name).join(", ")}.`;
  if (slow.length) detail += `${detail ? " " : ""}Eingeschränkt: ${slow.map((s) => s.monitor.name).join(", ")}.`;

  const body = html`<section class="hero hero-${model.overall}" aria-live="polite">
  <h1>${overallIcon(model.overall)}<span>${OVERALL_TEXT[model.overall]}</span></h1>
  ${detail ? html`<p class="hero-detail">${detail}</p>` : ""}
  <p class="muted">${model.lastCheck ? `Zuletzt geprüft ${fmt.when(model.lastCheck, model.now)}.` : ""} Die Seite aktualisiert sich jede Minute.</p>
</section>

${model.activeNotices.length || model.upcomingNotices.length
    ? html`<section class="notices">
  ${model.activeNotices.map((n) => noticeBlock(n, names, "active"))}
  ${model.upcomingNotices.map((n) => noticeBlock(n, names, "upcoming"))}
</section>`
    : ""}

${model.groups.map(
    (g) => html`<section class="group" aria-labelledby="g-${g.group.id}">
  <div class="group-head">
    <h2 id="g-${g.group.id}">${g.group.name}</h2>
    <p class="muted">${g.group.description}</p>
  </div>
  <ul class="rows">${g.monitors.map(monitorRow)}</ul>
</section>`,
  )}

<section class="history" aria-labelledby="history">
  <div class="group-head">
    <h2 id="history">Vergangene Störungen</h2>
    <p class="muted">Ausfälle der letzten 30 Tage, die die Prüfungen gefunden haben, und unsere Meldungen dazu.</p>
  </div>
  <div class="history-list">
  ${model.history.length ? model.history.map((e) => historyItem(e, names)) : html`<p>In den letzten 30 Tagen gab es keine Störungen.</p>`}
  </div>
</section>`;

  return layout(
    {
      title: model.overall === "up" ? "Platzeo Systemstatus" : `${OVERALL_TEXT[model.overall]} Platzeo Systemstatus`,
      description: "Ob platzeo.de, die Buchungsseiten, die API und der Mailversand gerade laufen, mit Antwortzeiten und Verfügbarkeit der letzten 90 Tage.",
      path: "/",
      refreshSec: 60,
    },
    body,
  );
}

export type Range = "24h" | "7d" | "30d";
export const RANGES: Record<Range, { label: string; ms: number }> = {
  "24h": { label: "24 Stunden", ms: 24 * 3_600_000 },
  "7d": { label: "7 Tage", ms: 7 * 86_400_000 },
  "30d": { label: "30 Tage", ms: 30 * 86_400_000 },
};

function phasesOf(detail: Record<string, unknown>): Phases | null {
  const p = detail.phases as Phases | undefined;
  return p && typeof p.server === "number" ? p : null;
}

function kindFacts(s: MonitorSummary, store: Store, now: number): Html {
  const m = s.monitor;
  const d = s.detail;
  const day = store.checks(m.id, now - 24 * 3_600_000);
  if (m.kind === "http" || m.kind === "jmap") {
    const phases = day.map((c) => phasesOf(c.detail)).filter((p): p is Phases => p !== null);
    const avg = (k: keyof Phases) => average(phases.map((p) => p[k])) ?? 0;
    const remote = String(d.remoteAddress ?? "");
    return html`<section class="facts">
  <h2>Wohin die Zeit geht</h2>
  <p class="muted">Jede Prüfung baut eine neue Verbindung auf, wie bei einem Gast, der die Seite zum ersten Mal öffnet.</p>
  ${phases.length ? phaseChart({ dns: avg("dns"), connect: avg("connect"), tls: avg("tls"), server: avg("server"), transfer: avg("transfer") }, phasesOf(d)) : html`<p class="muted">Noch keine Messwerte.</p>`}
  <dl class="figures">
    <div><dt>HTTP-Status</dt><dd>${d.code ?? "–"}</dd></div>
    <div><dt>Verbunden über</dt><dd>${remote ? (remote.includes(":") ? "IPv6" : "IPv4") : "–"}</dd></div>
    <div><dt>Verschlüsselung</dt><dd>${d.tlsProtocol ?? "–"}</dd></div>
    <div><dt>Größe der Antwort</dt><dd>${typeof d.bytes === "number" ? `${Math.round(d.bytes / 1024).toLocaleString("de-DE")} KB` : "–"}</dd></div>
  </dl>
</section>`;
  }
  if (m.kind === "ping") {
    const losses = day.map((c) => Number(c.detail.loss ?? 100));
    const jitter = average(day.map((c) => c.detail.mdev).filter((v): v is number => typeof v === "number"));
    return html`<section class="facts">
  <h2>Leitung</h2>
  <dl class="figures">
    <div><dt>Paketverlust jetzt</dt><dd>${d.loss ?? "–"} %</dd></div>
    <div><dt>Paketverlust 24 h</dt><dd>${losses.length ? (average(losses)!).toLocaleString("de-DE", { maximumFractionDigits: 2 }) : "–"} %</dd></div>
    <div><dt>Schwankung (Jitter) 24 h</dt><dd>${fmt.ms(jitter)}</dd></div>
    <div><dt>Schnellste / langsamste Antwort jetzt</dt><dd>${fmt.ms(d.min as number)} / ${fmt.ms(d.max as number)}</dd></div>
  </dl>
</section>`;
  }
  if (m.kind === "tls") {
    return html`<section class="facts">
  <h2>Zertifikat</h2>
  <dl class="figures">
    <div><dt>Restlaufzeit</dt><dd>${d.daysLeft ?? "–"} Tage</dd></div>
    <div><dt>Gültig bis</dt><dd>${d.validTo ? fmt.date(Date.parse(String(d.validTo))) : "–"}</dd></div>
    <div><dt>Ausgestellt von</dt><dd>${d.issuer || "–"}</dd></div>
    <div><dt>Namen im Zertifikat</dt><dd>${d.names ?? "–"}</dd></div>
    <div><dt>Protokoll</dt><dd>${d.protocol ?? "–"}</dd></div>
    ${d.greeting ? html`<div><dt>Begrüßung des Servers</dt><dd class="mono">${String(d.greeting).slice(0, 60)}</dd></div>` : ""}
  </dl>
  <p class="muted">Let's-Encrypt-Zertifikate gelten 90 Tage und werden etwa 30 Tage vor Ablauf erneuert. Unter 21 Tagen Restlaufzeit ist die Erneuerung ausgeblieben, unter 7 Tagen werten wir das als Störung.</p>
</section>`;
  }
  const answers = (d.answers ?? []) as { server: string; name: string; type: string; answers: string[]; ms: number | null; error: string | null }[];
  return html`<section class="facts">
  <h2>Antworten der Nameserver</h2>
  <div class="table-wrap"><table>
    <thead><tr><th scope="col">Nameserver</th><th scope="col">Abfrage</th><th scope="col">Antwort</th><th scope="col" class="num">Zeit</th></tr></thead>
    <tbody>${answers.map(
      (a) => html`<tr><td>${a.server}</td><td class="mono">${a.type} ${a.name}</td><td class="mono">${a.error ?? a.answers.join(", ")}</td><td class="num">${fmt.ms(a.ms)}</td></tr>`,
    )}</tbody>
  </table></div>
</section>`;
}

export function monitorPage(s: MonitorSummary, store: Store, range: Range, now = Date.now()): string {
  const m = s.monitor;
  const from = now - RANGES[range].ms;
  let points: LatencyPoint[];
  let band = false;
  if (range === "24h") {
    points = downsample(
      store.checks(m.id, from).map((c) => ({ ts: c.ts, v: c.latency, down: c.status === "down" })),
      from,
      now,
      720,
    );
  } else {
    band = true;
    points = store.hourly(m.id, from).map((b) => ({ ts: Number(b.key) + 1_800_000, v: b.latAvg, down: b.down > 0, min: b.latMin, max: b.latMax }));
  }
  const day = store.checks(m.id, now - 24 * 3_600_000);
  const dayLatencies = day.map((c) => c.latency).filter((v): v is number => v !== null);
  const recent = store.checks(m.id, now - 24 * 3_600_000, 30).reverse();
  const incidents = store.incidents(now - 90 * 86_400_000, m.id);

  const body = html`<p class="back"><a href="/">Alle Dienste</a></p>
<section class="hero hero-${s.status}">
  <h1>${statusIcon(s.status, 32)}<span>${m.name}</span></h1>
  <p class="hero-detail">${STATUS_LABEL[s.status]}${s.since ? ` seit ${fmt.when(s.since, now).replace(/^(um|am) /, "")}` : ""}.${s.message ? ` ${s.message}` : ""}</p>
  <p class="muted">${m.description}</p>
  <p class="muted">${KIND_LABEL[m.kind]} an <span class="mono">${m.target}</span>, ${fmt.interval(m.intervalSec)}.${s.lastTs ? ` Zuletzt ${fmt.when(s.lastTs, now)}.` : ""}</p>
</section>

<dl class="figures figures-lead">
  <div><dt>${LATENCY_LABEL[m.kind]} jetzt</dt><dd>${fmt.ms(s.latency)}</dd></div>
  <div><dt>Mittel 24 h</dt><dd>${fmt.ms(average(dayLatencies))}</dd></div>
  <div><dt>95 % schneller als</dt><dd>${fmt.ms(p95(dayLatencies))}</dd></div>
  <div><dt>Verfügbar 24 h</dt><dd>${fmt.pct(s.uptime.h24)}</dd></div>
  <div><dt>7 Tage</dt><dd>${fmt.pct(s.uptime.d7)}</dd></div>
  <div><dt>30 Tage</dt><dd>${fmt.pct(s.uptime.d30)}</dd></div>
  <div><dt>90 Tage</dt><dd>${fmt.pct(s.uptime.d90)}</dd></div>
</dl>

<section class="chart-section">
  <div class="chart-head">
    <h2>${LATENCY_LABEL[m.kind]}${band ? ", Stundenmittel mit schnellster und langsamster Messung" : ""}</h2>
    <nav class="ranges" aria-label="Zeitraum">${(Object.keys(RANGES) as Range[]).map((r) =>
      r === range ? html`<span aria-current="true">${RANGES[r].label}</span>` : html`<a href="/check/${m.id}?range=${r}">${RANGES[r].label}</a>`,
    )}</nav>
  </div>
  ${latencyChart(points, from, now, { band, title: `${LATENCY_LABEL[m.kind]} der letzten ${RANGES[range].label}` })}
</section>

${kindFacts(s, store, now)}

<section class="group">
  <div class="group-head"><h2>Verfügbarkeit pro Tag</h2></div>
  <div class="day-strip">
    ${uptimeBars(s.days, m.name, s.uptime.d90)}
    <div class="row-foot muted"><span class="span-long">vor 90 Tagen</span><span class="span-short">vor 30 Tagen</span><span>${fmt.pct(s.uptime.d90)} verfügbar in 90 Tagen</span><span>heute</span></div>
  </div>
</section>

<section>
  <h2>Letzte Prüfungen</h2>
  <div class="table-wrap"><table class="checks">
    <thead><tr><th scope="col">Zeit</th><th scope="col">Ergebnis</th><th scope="col" class="num">${LATENCY_LABEL[m.kind]}</th><th scope="col">Hinweis</th></tr></thead>
    <tbody>${recent.map(
      (c) => html`<tr><td class="num-left">${fmt.timeSec(c.ts)}</td><td>${statusWord(c.status)}</td><td class="num">${fmt.ms(c.latency)}</td><td>${c.message}</td></tr>`,
    )}</tbody>
  </table></div>
</section>

<section>
  <h2>Ausfälle der letzten 90 Tage</h2>
  ${incidents.length
    ? html`<div class="table-wrap"><table>
    <thead><tr><th scope="col">Beginn</th><th scope="col">Dauer</th><th scope="col">Ursache laut Prüfung</th></tr></thead>
    <tbody>${incidents.map(
      (i) => html`<tr><td>${fmt.date(i.started)}, ${fmt.time(i.started)} Uhr</td><td>${i.ended ? fmt.duration((i.ended - i.started) / 1000) : "dauert an"}</td><td>${i.message}</td></tr>`,
    )}</tbody>
  </table></div>`
    : html`<p>Keine Ausfälle in den letzten 90 Tagen.</p>`}
</section>`;

  return layout(
    {
      title: `${m.name}: ${STATUS_LABEL[s.status]} · Platzeo Systemstatus`,
      description: `${m.description} Antwortzeiten und Verfügbarkeit der letzten 90 Tage.`,
      path: `/check/${m.id}`,
      refreshSec: 60,
    },
    body,
  );
}

export function notFoundPage(): string {
  return layout(
    { title: "Nicht gefunden · Platzeo Systemstatus", description: "Diese Seite gibt es nicht.", path: "/" },
    html`<section class="hero"><h1><span>Diese Seite gibt es nicht.</span></h1><p><a href="/">Zum Systemstatus</a></p></section>`,
  );
}
