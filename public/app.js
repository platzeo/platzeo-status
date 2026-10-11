// Tooltips, chart hover and the minute-by-minute refresh. The page works
// without this file; it only adds detail on hover and keeps itself current.
(() => {
  const tip = document.querySelector(".tip");
  const timeFmt = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" });
  const dateFmt = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const ms = (v) => {
    if (v === null || v === undefined) return "–";
    if (v >= 10000) return `${(v / 1000).toLocaleString("de-DE", { maximumFractionDigits: 1 })} s`;
    if (v >= 100) return `${Math.round(v).toLocaleString("de-DE")} ms`;
    return `${v.toLocaleString("de-DE", { maximumFractionDigits: 1 })} ms`;
  };

  let active = null;
  function showTip(text, x, y) {
    if (!tip) return;
    tip.textContent = text;
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    let left = x - r.width / 2;
    left = Math.max(8, Math.min(left, window.innerWidth - r.width - 8));
    let top = y - r.height - 12;
    if (top < 8) top = y + 16;
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }
  function hideTip() {
    if (tip) tip.hidden = true;
    if (active) active.classList.remove("is-active");
    active = null;
  }

  // Elements with data-tip: day bars and phase segments.
  function tipFor(el) {
    if (active && active !== el) active.classList.remove("is-active");
    active = el;
    el.classList.add("is-active");
    const r = el.getBoundingClientRect();
    showTip(el.dataset.tip, r.left + r.width / 2, r.top);
  }
  document.addEventListener("pointerover", (e) => {
    const el = e.target.closest?.("[data-tip]");
    if (el) tipFor(el);
  });
  document.addEventListener("pointerout", (e) => {
    const el = e.target.closest?.("[data-tip]");
    if (el && !el.contains(e.relatedTarget)) hideTip();
  });
  // Touch: tap a bar to see it, tap elsewhere to close.
  document.addEventListener("click", (e) => {
    const el = e.target.closest?.("[data-tip]");
    if (el) tipFor(el);
    else if (!e.target.closest?.(".plot")) hideTip();
  });
  window.addEventListener("scroll", hideTip, { passive: true });

  // Line chart hover: crosshair, dot and value at the nearest point.
  const charts = new WeakMap();
  function chartData(fig) {
    let d = charts.get(fig);
    if (!d) {
      d = JSON.parse(fig.dataset.chart);
      charts.set(fig, d);
    }
    return d;
  }
  function nearest(points, ts) {
    let lo = 0;
    let hi = points.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (points[mid][0] < ts) lo = mid;
      else hi = mid;
    }
    return Math.abs(points[lo][0] - ts) <= Math.abs(points[hi][0] - ts) ? points[lo] : points[hi];
  }
  function onPlot(e) {
    const plot = e.target.closest?.(".plot");
    if (!plot) return;
    const fig = plot.closest(".chart");
    const d = chartData(fig);
    if (!d.points.length) return;
    const r = plot.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const p = nearest(d.points, d.from + frac * (d.to - d.from));
    const [ts, v, down, min, max] = p;
    const xPct = ((ts - d.from) / (d.to - d.from)) * 100;
    const cross = plot.querySelector(".cross");
    const dot = plot.querySelector(".dot");
    cross.hidden = false;
    cross.style.left = `${xPct}%`;
    if (v !== null) {
      dot.hidden = false;
      dot.style.left = `${xPct}%`;
      dot.style.top = `${(1 - Math.min(v, d.top) / d.top) * 100}%`;
    } else dot.hidden = true;
    const when = d.band ? dateFmt.format(ts - 1800000) + " Uhr, Stunde" : (d.to - d.from > 86400000 ? dateFmt.format(ts) : timeFmt.format(ts)) + " Uhr";
    const lines = [when];
    if (v !== null) lines.push(d.band ? `Mittel ${ms(v)}` : ms(v));
    if (d.band && min !== null && max !== null) lines.push(`schnellste ${ms(min)}, langsamste ${ms(max)}`);
    if (down) lines.push("Prüfung fehlgeschlagen");
    if (v === null && !down) lines.push("keine Messung");
    showTip(lines.join("\n"), r.left + (xPct / 100) * r.width, v !== null ? r.top + (1 - Math.min(v, d.top) / d.top) * r.height : r.top + r.height / 2);
  }
  function leavePlot(e) {
    const plot = e.target.closest?.(".plot");
    if (!plot || plot.contains(e.relatedTarget)) return;
    plot.querySelector(".cross").hidden = true;
    plot.querySelector(".dot").hidden = true;
    hideTip();
  }
  document.addEventListener("pointermove", onPlot);
  document.addEventListener("pointerdown", onPlot);
  document.addEventListener("pointerout", leavePlot);

  // Refresh: fetch the same page and swap the content, while the tab is visible.
  const every = Number(document.body.dataset.refresh || 0) * 1000;
  if (every > 0) {
    let last = Date.now();
    async function refresh() {
      if (document.hidden) return;
      last = Date.now();
      try {
        const res = await fetch(location.href, { cache: "no-store", headers: { accept: "text/html" } });
        if (!res.ok) return;
        const doc = new DOMParser().parseFromString(await res.text(), "text/html");
        const next = doc.querySelector("main");
        if (!next) return;
        hideTip();
        document.querySelector("main").replaceWith(next);
        document.title = doc.title;
      } catch {
        // Offline for a moment; the next round tries again.
      }
    }
    setInterval(refresh, every);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && Date.now() - last > every) refresh();
    });
  }
})();
