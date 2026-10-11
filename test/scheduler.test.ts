import { test } from "node:test";
import assert from "node:assert/strict";
import { Store, dayKey } from "../src/db.ts";
import { checkOnce } from "../src/scheduler.ts";
import { Alerter, type AlertEvent } from "../src/alerts.ts";
import { buildPage, dayBars } from "../src/model.ts";
import type { CheckResult, Monitor, Status } from "../src/types.ts";

class RecordingAlerter extends Alerter {
  events: AlertEvent[] = [];
  constructor() {
    super({ jmapSessionUrl: "", batchMs: 0, webhook: "http://x" });
  }
  override push(e: AlertEvent): void {
    this.events.push(e);
  }
}

function scripted(statuses: Status[]): Monitor & { calls: number } {
  const m = {
    id: "fake",
    name: "Fake",
    group: "web" as const,
    kind: "http" as const,
    description: "",
    target: "",
    intervalSec: 60,
    calls: 0,
    run: async (): Promise<CheckResult> => {
      const status = statuses[Math.min(m.calls, statuses.length - 1)]!;
      m.calls++;
      return { status, latencyMs: status === "down" ? null : 100, message: status === "down" ? "kaputt" : "", detail: {} };
    },
  };
  return m;
}

function deps(store: Store, alerter: Alerter, vantage = true) {
  let t = Date.parse("2026-10-11T10:00:00Z");
  return { store, alerter, retryMs: 0, checkVantage: async () => vantage, now: () => (t += 60_000) };
}

test("a single failure that passes on retry is not an outage", async () => {
  const store = new Store(":memory:");
  const alerter = new RecordingAlerter();
  const m = scripted(["down", "up"]);
  const r = await checkOnce(m, deps(store, alerter));
  assert.equal(m.calls, 2);
  assert.equal(r?.status, "up");
  assert.equal(store.incidents(0).length, 0);
  assert.equal(alerter.events.length, 0);
});

test("a confirmed failure opens one incident and alerts once; recovery closes it", async () => {
  const store = new Store(":memory:");
  const alerter = new RecordingAlerter();
  const m = scripted(["down", "down", "down", "down", "up"]);
  const d = deps(store, alerter);
  await checkOnce(m, d); // down, retried, still down
  await checkOnce(m, d); // still down, no retry once down is known
  assert.equal(m.calls, 3);
  assert.equal(store.incidents(0).length, 1);
  assert.equal(store.incidents(0)[0]!.ended, null);
  assert.deepEqual(alerter.events.map((e) => e.kind), ["down"]);
  await checkOnce(m, d); // calls 4 -> down
  await checkOnce(m, d); // up
  const [incident] = store.incidents(0);
  assert.ok(incident!.ended);
  assert.deepEqual(alerter.events.map((e) => e.kind), ["down", "recovered"]);
  assert.equal(alerter.events[1]!.durationSec, 180);
  assert.equal(store.getState("fake")!.status, "up");
});

test("failures while this server is offline are dropped", async () => {
  const store = new Store(":memory:");
  const alerter = new RecordingAlerter();
  const r = await checkOnce(scripted(["down"]), deps(store, alerter, false));
  assert.equal(r, null);
  assert.equal(store.checks("fake", 0).length, 0);
  assert.equal(store.getState("fake"), null);
});

test("uptime counts slow answers as available and failures as not", async () => {
  const store = new Store(":memory:");
  const alerter = new RecordingAlerter();
  const m = scripted(["up", "degraded", "down", "down", "up"]);
  const d = deps(store, alerter);
  for (let i = 0; i < 4; i++) await checkOnce(m, d);
  // up, degraded, down (after retry: down), up  -> 3 of 4 available
  assert.equal(store.uptime("fake", 0), 0.75);
  const page = buildPage(store, [{ id: "web", name: "Web", description: "" }], [m], [], Date.parse("2026-10-11T12:00:00Z"));
  const today = page.groups[0]!.monitors[0]!.days.at(-1)!;
  assert.equal(today.day, "2026-10-11");
  assert.equal(today.status, "down");
  assert.equal(today.downSec, 60);
});

test("day bars step calendar dates across daylight saving changes", () => {
  const store = new Store(":memory:");
  for (const now of [Date.parse("2027-03-29T22:30:00Z"), Date.parse("2026-10-25T23:30:00Z"), Date.parse("2027-03-28T00:30:00Z")]) {
    const bars = dayBars(store, "x", now, 90);
    assert.equal(bars.length, 90);
    assert.equal(bars.at(-1)!.day, dayKey(now));
    assert.equal(new Set(bars.map((b) => b.day)).size, 90);
    for (let i = 1; i < bars.length; i++) {
      const gap = Date.parse(`${bars[i]!.day}T00:00:00Z`) - Date.parse(`${bars[i - 1]!.day}T00:00:00Z`);
      assert.equal(gap, 86_400_000, `gap after ${bars[i - 1]!.day}`);
    }
  }
});

test("prune removes old raw checks but keeps the daily history", () => {
  const store = new Store(":memory:");
  const now = Date.parse("2026-10-11T10:00:00Z");
  const old = now - 20 * 86_400_000;
  store.record("x", old, { status: "up", latencyMs: 10, message: "", detail: {} }, 60);
  store.record("x", now, { status: "up", latencyMs: 10, message: "", detail: {} }, 60);
  store.prune(now);
  assert.equal(store.checks("x", 0).length, 1);
  assert.equal(store.daily("x", 30, now).size, 2);
});
