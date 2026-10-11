import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Hand-written notices: planned maintenance and reports on incidents, one
 * Markdown file each in notices/. A push to master publishes them. Format:
 *
 *   ---
 *   title: Wartung der Datenbank
 *   type: maintenance            (or: incident)
 *   start: 2026-10-14T22:00+02:00
 *   end: 2026-10-14T23:00+02:00  (leave out while an incident is going on)
 *   affects: app-health, booking-page
 *   ---
 *   Text in paragraphs. **bold**, [links](https://...) and "## " headings
 *   for updates work.
 */

export interface Notice {
  file: string;
  title: string;
  type: "maintenance" | "incident";
  start: number;
  end: number | null;
  affects: string[];
  body: string;
}

export function parseNotice(file: string, text: string): Notice {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error(`${file}: missing front matter`);
  const fields = new Map<string, string>();
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([a-z]+):\s*(.*)$/.exec(line.trim());
    if (kv) fields.set(kv[1]!, kv[2]!.trim());
  }
  const title = fields.get("title");
  if (!title) throw new Error(`${file}: title is missing`);
  const type = fields.get("type") ?? "incident";
  if (type !== "maintenance" && type !== "incident") throw new Error(`${file}: type must be maintenance or incident`);
  const start = Date.parse(fields.get("start") ?? "");
  if (Number.isNaN(start)) throw new Error(`${file}: start is not a date`);
  const endText = fields.get("end");
  const end = endText ? Date.parse(endText) : null;
  if (end !== null && Number.isNaN(end)) throw new Error(`${file}: end is not a date`);
  const affects = (fields.get("affects") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return { file, title, type, start, end, affects, body: m[2]!.trim() };
}

export function loadNotices(dir: string, knownIds?: Set<string>): Notice[] {
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".md") && f !== "README.md");
  } catch {
    return [];
  }
  const notices = files.map((f) => parseNotice(f, readFileSync(join(dir, f), "utf8")));
  if (knownIds) {
    for (const n of notices) {
      const unknown = n.affects.filter((id) => !knownIds.has(id));
      if (unknown.length) throw new Error(`${n.file}: unknown check ids ${unknown.join(", ")}`);
    }
  }
  return notices.sort((a, b) => b.start - a.start);
}

export function isActive(n: Notice, now: number): boolean {
  return n.start <= now && (n.end === null || n.end > now);
}

export function isUpcoming(n: Notice, now: number): boolean {
  return n.start > now;
}
