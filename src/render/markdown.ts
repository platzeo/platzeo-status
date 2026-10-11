import { esc, raw, type Html } from "./html.ts";

/**
 * The little Markdown the notices need: paragraphs, "## " headings, "- "
 * lists, **bold** and [links](https://...). Everything else stays text.
 */
function inline(text: string): string {
  return esc(text)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+|mailto:[^)\s]+)\)/g, (_m, label: string, href: string) => `<a href="${href}">${label}</a>`);
}

export function markdown(src: string): Html {
  const blocks = src.replace(/\r\n/g, "\n").split(/\n{2,}/);
  const out = blocks.map((block) => {
    const b = block.trim();
    if (!b) return "";
    const heading = /^#{1,3}\s+(.*)$/.exec(b);
    if (heading && !b.includes("\n")) return `<h3>${inline(heading[1]!)}</h3>`;
    const lines = b.split("\n");
    if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
      return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*[-*]\s+/, ""))}</li>`).join("")}</ul>`;
    }
    if (heading) {
      const [first, ...rest] = lines;
      return `<h3>${inline(first!.replace(/^#{1,3}\s+/, ""))}</h3><p>${rest.map(inline).join("<br>")}</p>`;
    }
    return `<p>${lines.map(inline).join("<br>")}</p>`;
  });
  return raw(out.join("\n"));
}
