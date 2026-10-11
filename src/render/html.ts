/** Small helpers for building HTML as strings. */

export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Marks a string as already-escaped HTML. */
export class Html {
  value: string;
  constructor(value: string) {
    this.value = value;
  }
  toString(): string {
    return this.value;
  }
}

/** Tagged template: interpolations are escaped unless they are Html or arrays of Html. */
export function html(strings: TemplateStringsArray, ...values: unknown[]): Html {
  let out = strings[0]!;
  values.forEach((v, i) => {
    out += render(v) + strings[i + 1]!;
  });
  return new Html(out);
}

function render(v: unknown): string {
  if (v === null || v === undefined || v === false) return "";
  if (v instanceof Html) return v.value;
  if (Array.isArray(v)) return v.map(render).join("");
  return esc(v);
}

export function raw(s: string): Html {
  return new Html(s);
}

const TZ = "Europe/Berlin";
const timeFmt = new Intl.DateTimeFormat("de-DE", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const timeSecFmt = new Intl.DateTimeFormat("de-DE", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit" });
const dateFmt = new Intl.DateTimeFormat("de-DE", { timeZone: TZ, day: "numeric", month: "long", year: "numeric" });
const shortDateFmt = new Intl.DateTimeFormat("de-DE", { timeZone: TZ, day: "numeric", month: "short" });
const weekdayFmt = new Intl.DateTimeFormat("de-DE", { timeZone: TZ, weekday: "short", day: "numeric", month: "short" });
const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });

export const fmt = {
  time: (ts: number) => timeFmt.format(ts),
  timeSec: (ts: number) => timeSecFmt.format(ts),
  date: (ts: number) => dateFmt.format(ts),
  shortDate: (ts: number) => shortDateFmt.format(ts),
  weekday: (ts: number) => weekdayFmt.format(ts),
  /** "um 14:02 Uhr" today, "am 3. Oktober 2026 um 14:02 Uhr" otherwise. */
  when(ts: number, now = Date.now()): string {
    const sameDay = dayFmt.format(ts) === dayFmt.format(now);
    return sameDay ? `um ${timeFmt.format(ts)} Uhr` : `am ${dateFmt.format(ts)} um ${timeFmt.format(ts)} Uhr`;
  },
  ms(v: number | null | undefined): string {
    if (v === null || v === undefined || Number.isNaN(v)) return "–";
    if (v >= 10_000) return `${(v / 1000).toLocaleString("de-DE", { maximumFractionDigits: 1 })} s`;
    if (v >= 100) return `${Math.round(v).toLocaleString("de-DE")} ms`;
    return `${v.toLocaleString("de-DE", { maximumFractionDigits: 1 })} ms`;
  },
  /** Uptime share as percent; never rounds an imperfect value up to 100. */
  pct(share: number | null | undefined): string {
    if (share === null || share === undefined) return "–";
    const p = share * 100;
    if (p >= 100) return "100 %";
    const digits = p >= 99.9 ? 3 : 2;
    const floored = Math.floor(p * 10 ** digits) / 10 ** digits;
    return `${floored.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: digits })} %`;
  },
  duration(sec: number): string {
    if (sec < 60) return `${Math.max(1, Math.round(sec))} Sekunden`;
    const min = Math.round(sec / 60);
    if (min < 60) return min === 1 ? "1 Minute" : `${min} Minuten`;
    const h = Math.floor(min / 60);
    const rest = min % 60;
    const hours = h === 1 ? "1 Stunde" : `${h} Stunden`;
    return rest ? `${hours} ${rest} Minuten` : hours;
  },
  interval(sec: number): string {
    if (sec < 60) return `alle ${sec} Sekunden`;
    if (sec === 60) return "jede Minute";
    return `alle ${Math.round(sec / 60)} Minuten`;
  },
};
