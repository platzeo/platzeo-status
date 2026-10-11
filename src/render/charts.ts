import type { DayBar } from "../model.ts";
import type { Status } from "../types.ts";
import { esc, fmt, html, raw, type Html } from "./html.ts";

export const STATUS_LABEL: Record<Status | "unknown" | "none", string> = {
  up: "Läuft",
  degraded: "Eingeschränkt",
  down: "Gestört",
  unknown: "Keine Daten",
  none: "Keine Daten",
};

/** Icons that go with every status color, so state never rests on color alone. */
export function statusIcon(status: Status | "unknown" | "maintenance", size = 20): Html {
  const common = `width="${size}" height="${size}" viewBox="0 0 20 20" aria-hidden="true" class="icon icon-${status}"`;
  switch (status) {
    case "up":
      return raw(`<svg ${common}><circle cx="10" cy="10" r="9" fill="currentColor"/><path d="M5.8 10.4l2.8 2.8 5.6-6" fill="none" stroke="var(--icon-ink)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`);
    case "degraded":
      return raw(`<svg ${common}><path d="M10 1.8l8.6 15.4H1.4z" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M10 7.5v4.2" stroke="var(--icon-ink-dark)" stroke-width="2" stroke-linecap="round"/><circle cx="10" cy="14.4" r="1.1" fill="var(--icon-ink-dark)"/></svg>`);
    case "down":
      return raw(`<svg ${common}><circle cx="10" cy="10" r="9" fill="currentColor"/><path d="M6.8 6.8l6.4 6.4M13.2 6.8l-6.4 6.4" stroke="var(--icon-ink)" stroke-width="2" stroke-linecap="round"/></svg>`);
    case "maintenance":
      return raw(`<svg ${common}><circle cx="10" cy="10" r="9" fill="currentColor"/><path d="M10 5.5v4.8l3 1.8" fill="none" stroke="var(--icon-ink)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`);
    default:
      return raw(`<svg ${common}><circle cx="10" cy="10" r="8.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M6.5 10h7" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`);
  }
}

function dayTip(b: DayBar): string {
  const date = fmt.weekday(b.ts);
  if (b.status === "none") return `${date}\nKeine Messungen`;
  const lines = [date, `Verfügbar: ${fmt.pct(b.uptime)}`];
  if (b.downSec > 0) lines.push(`Ausfall: etwa ${fmt.duration(b.downSec)}`);
  else if (b.status === "degraded") lines.push("Zeitweise langsam");
  if (b.latAvg !== null) lines.push(`Mittlere Antwortzeit: ${fmt.ms(b.latAvg)}`);
  return lines.join("\n");
}

/** One bar per day for 90 days; phones show the last 30. */
export function uptimeBars(days: DayBar[], name: string, uptime90: number | null): Html {
  const label = `${name}: Verfügbarkeit der letzten ${days.length} Tage, ${fmt.pct(uptime90)}`;
  return html`<div class="bars" role="img" aria-label="${label}">${days.map(
    (b) => html`<span class="bar s-${b.status}" data-tip="${dayTip(b)}"></span>`,
  )}</div>`;
}

export interface LatencyPoint {
  ts: number;
  v: number | null;
  down: boolean;
  min?: number | null;
  max?: number | null;
}

/** Averages points into at most `max` buckets; a bucket with any failure counts as failed. */
export function downsample(points: LatencyPoint[], from: number, to: number, max: number): LatencyPoint[] {
  if (points.length <= max) return points;
  const width = (to - from) / max;
  const out: LatencyPoint[] = [];
  let i = 0;
  for (let k = 0; k < max; k++) {
    const end = from + (k + 1) * width;
    const vals: number[] = [];
    let down = false;
    let min: number | null = null;
    let maxV: number | null = null;
    let last: LatencyPoint | null = null;
    while (i < points.length && points[i]!.ts < end) {
      const p = points[i]!;
      last = p;
      if (p.down) down = true;
      if (p.v !== null) {
        vals.push(p.v);
        min = min === null ? p.v : Math.min(min, p.v);
        maxV = maxV === null ? p.v : Math.max(maxV, p.v);
      }
      i++;
    }
    if (!last) continue;
    out.push({ ts: last.ts, v: vals.length ? vals.reduce((s, x) => s + x, 0) / vals.length : null, down, min, max: maxV });
  }
  return out;
}

function niceCeil(v: number): number {
  if (v <= 0) return 10;
  const exp = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * exp >= v) return m * exp;
  return 10 * exp;
}

function xTicks(from: number, to: number): { ts: number; label: string }[] {
  const span = to - from;
  const HOUR = 3_600_000;
  const ticks: { ts: number; label: string }[] = [];
  if (span <= 26 * HOUR) {
    const step = 3 * HOUR;
    for (let t = Math.ceil(from / step) * step; t <= to; t += step) ticks.push({ ts: t, label: fmt.time(t) });
    return ticks;
  }
  const stepDays = span <= 8 * 24 * HOUR ? 1 : 5;
  // German midnights: walk hours and keep the ones where the date changes.
  let prev = "";
  let dayCount = 0;
  for (let t = Math.ceil(from / HOUR) * HOUR; t <= to; t += HOUR) {
    const d = fmt.shortDate(t);
    if (fmt.time(t) === "00:00" && d !== prev) {
      if (dayCount % stepDays === 0) ticks.push({ ts: t, label: stepDays === 1 ? fmt.weekday(t).replace(/\.$/, "") : d });
      dayCount++;
      prev = d;
    }
  }
  return ticks;
}

/**
 * Response time over a range. One series, so no legend: the heading above
 * says what is plotted. Failed checks are marked on the baseline.
 *
 * The SVG stretches to its box (viewBox 1000 x 1000, strokes that don't
 * scale); axis labels are HTML placed in percent, so text never gets
 * squeezed on a phone.
 */
export function latencyChart(points: LatencyPoint[], from: number, to: number, opts: { band: boolean; title: string }): Html {
  const values = points.flatMap((p) => (opts.band ? [p.v, p.max] : [p.v])).filter((v): v is number => v !== null && v !== undefined);
  if (!values.length) return html`<p class="muted">Für diesen Zeitraum gibt es noch keine Messwerte.</p>`;

  // Scale to the 98th percentile so one stray spike doesn't flatten the line.
  const sorted = [...values].sort((a, b) => a - b);
  const top = niceCeil(Math.max(sorted[Math.floor((sorted.length - 1) * 0.98)]!, 1) * 1.1);
  const x = (ts: number) => ((ts - from) / (to - from)) * 1000;
  const y = (v: number) => 1000 - (Math.min(v, top) / top) * 1000;
  const f = (n: number) => n.toFixed(1);

  const segments: string[] = [];
  const areas: string[] = [];
  const bands: string[] = [];
  let seg: LatencyPoint[] = [];
  const flush = () => {
    if (!seg.length) return;
    segments.push(seg.map((p, i) => `${i ? "L" : "M"}${f(x(p.ts))},${f(y(p.v!))}`).join(""));
    if (!opts.band) {
      areas.push(`M${f(x(seg[0]!.ts))},1000` + seg.map((p) => `L${f(x(p.ts))},${f(y(p.v!))}`).join("") + `L${f(x(seg[seg.length - 1]!.ts))},1000Z`);
    } else {
      const upper = seg.map((p) => `${f(x(p.ts))},${f(y(p.max ?? p.v!))}`);
      const lower = [...seg].reverse().map((p) => `${f(x(p.ts))},${f(y(p.min ?? p.v!))}`);
      bands.push(`M${upper.join("L")}L${lower.join("L")}Z`);
    }
    seg = [];
  };
  // A gap longer than three steps breaks the line instead of bridging it.
  const step = (to - from) / Math.max(points.length, 1);
  let lastTs = 0;
  for (const p of points) {
    if (p.v === null || (seg.length && p.ts - lastTs > Math.max(step * 3, 5 * 60_000))) flush();
    if (p.v !== null) seg.push(p);
    lastTs = p.ts;
  }
  flush();

  const yTicks = [0, top / 4, top / 2, (3 * top) / 4, top];
  const failures = points.filter((p) => p.down);
  const data = points.map((p) => [p.ts, p.v === null ? null : Math.round(p.v * 10) / 10, p.down ? 1 : 0, p.min ?? null, p.max ?? null]);

  return html`<figure class="chart" data-chart="${JSON.stringify({ from, to, top, band: opts.band, points: data })}">
  <div class="chart-y" aria-hidden="true">${yTicks.map((t) => html`<span style="top:${f(y(t) / 10)}%">${fmt.ms(t)}</span>`)}</div>
  <div class="plot">
    <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" role="img" aria-label="${opts.title}">
      ${yTicks.map((t) => raw(`<line class="grid" x1="0" x2="1000" y1="${f(y(t))}" y2="${f(y(t))}"/>`))}
      ${bands.map((d) => raw(`<path class="band" d="${d}"/>`))}
      ${areas.map((d) => raw(`<path class="area" d="${d}"/>`))}
      ${segments.map((d) => raw(`<path class="line" d="${d}"/>`))}
    </svg>
    ${failures.map((p) => html`<span class="fail" style="left:${f(x(p.ts) / 10)}%"></span>`)}
    <span class="cross" hidden></span><span class="dot" hidden></span>
  </div>
  <div class="chart-x" aria-hidden="true">${xTicks(from, to).map((t) => html`<span style="left:${f(x(t.ts) / 10)}%">${t.label}</span>`)}</div>
  ${failures.length ? html`<figcaption class="muted"><span class="fail-key" aria-hidden="true"></span>Rote Striche an der Grundlinie: fehlgeschlagene Prüfungen (${failures.length})</figcaption>` : ""}
</figure>`;
}

export interface Phases {
  dns: number;
  connect: number;
  tls: number;
  server: number;
  transfer: number;
}

export const PHASE_LABELS: [keyof Phases, string, string][] = [
  ["dns", "DNS", "Name in Adresse auflösen"],
  ["connect", "Verbindung", "TCP-Verbindung aufbauen"],
  ["tls", "TLS", "Verschlüsselung aushandeln"],
  ["server", "Server", "bis das erste Byte der Antwort kommt"],
  ["transfer", "Übertragung", "Rest der Antwort laden"],
];

/** Stacked bar of where a request's time goes, with the numbers beside it. */
export function phaseChart(avg: Phases, last: Phases | null): Html {
  const total = PHASE_LABELS.reduce((s, [k]) => s + avg[k], 0);
  if (total <= 0) return html``;
  return html`<figure class="phases">
  <div class="phasebar" role="img" aria-label="Aufteilung der Antwortzeit, Mittel der letzten 24 Stunden">${PHASE_LABELS.map(([k, label], i) =>
    avg[k] > 0 ? html`<span class="ph ph-${i + 1}" style="flex-grow:${avg[k].toFixed(2)}" data-tip="${`${label}: ${fmt.ms(avg[k])}`}"></span>` : "",
  )}</div>
  <table class="phase-table">
    <thead><tr><th scope="col">Abschnitt</th><th scope="col" class="num">Mittel 24 h</th><th scope="col" class="num">Letzte Prüfung</th></tr></thead>
    <tbody>${PHASE_LABELS.map(
      ([k, label, hint], i) => html`<tr>
        <th scope="row"><span class="swatch ph-${i + 1}" aria-hidden="true"></span>${label} <span class="muted">${hint}</span></th>
        <td class="num">${fmt.ms(avg[k])}</td>
        <td class="num">${last ? fmt.ms(last[k]) : "–"}</td>
      </tr>`,
    )}</tbody>
  </table>
</figure>`;
}
