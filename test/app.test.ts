import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { Store } from "../src/db.ts";
import { buildMonitors, GROUPS } from "../src/monitors.ts";
import { loadNotices, parseNotice } from "../src/notices.ts";
import { handler } from "../src/server.ts";
import { composeAlert, sendJmapMail } from "../src/alerts.ts";
import { fmt } from "../src/render/html.ts";
import { markdown } from "../src/render/markdown.ts";

const NOTICES = fileURLToPath(new URL("../notices", import.meta.url));

test("monitor ids are unique and safe for URLs", () => {
  const ids = buildMonitors({ STATUS_JMAP_USER: "a", STATUS_JMAP_PASSWORD: "b" }).map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^[a-z0-9-]+$/);
  assert.ok(ids.includes("mail-account"));
  assert.ok(!buildMonitors({}).some((m) => m.id === "mail-account"));
});

test("every notice in the repo parses and names real checks", () => {
  const ids = new Set(buildMonitors({ STATUS_JMAP_USER: "a", STATUS_JMAP_PASSWORD: "b" }).map((m) => m.id));
  assert.doesNotThrow(() => loadNotices(NOTICES, ids));
});

test("notices: front matter, open incidents and wrong ids", () => {
  const n = parseNotice("a.md", "---\ntitle: Wartung\ntype: maintenance\nstart: 2026-10-14T22:00+02:00\nend: 2026-10-14T23:00+02:00\naffects: website, app-health\n---\nText.");
  assert.equal(n.type, "maintenance");
  assert.equal(n.start, Date.parse("2026-10-14T20:00:00Z"));
  assert.deepEqual(n.affects, ["website", "app-health"]);
  assert.equal(parseNotice("b.md", "---\ntitle: X\nstart: 2026-10-14T22:00+02:00\n---\n").end, null);
  assert.throws(() => parseNotice("c.md", "---\ntitle: X\nstart: gestern\n---\n"), /start/);
  assert.throws(() => parseNotice("d.md", "no front matter"), /front matter/);
});

test("markdown escapes HTML and only allows http(s) and mailto links", () => {
  const out = markdown("<script>x</script> **fett** [ok](https://a.de) [bad](javascript:alert(1))").value;
  assert.ok(!out.includes("<script>"));
  assert.ok(out.includes("<strong>fett</strong>"));
  assert.ok(out.includes('<a href="https://a.de">ok</a>'));
  assert.ok(!out.includes('href="javascript'));
});

test("uptime is never rounded up to 100 %", () => {
  assert.equal(fmt.pct(1), "100 %");
  assert.equal(fmt.pct(0.99999), "99,999 %");
  assert.equal(fmt.pct(0.999999), "99,999 %");
  assert.equal(fmt.pct(0.98765), "98,76 %");
});

test("alert mail: one message for several events", () => {
  const { subject, text } = composeAlert([
    { kind: "down", monitorName: "Website", message: "HTTP 502", at: Date.parse("2026-10-11T10:00:00Z"), url: "https://status.platzeo.de/check/website" },
    { kind: "down", monitorName: "API", message: "HTTP 502", at: Date.parse("2026-10-11T10:00:00Z"), url: "u" },
  ]);
  assert.equal(subject, "Platzeo gestört: Website, API");
  assert.match(text, /GESTÖRT  Website seit 11\.10\.26, 12:00/);
});

test("alert mail goes out through JMAP: identity, Sent mailbox, submission", async () => {
  const calls: { url: string; body: any }[] = [];
  const fake = (async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, body });
    const reply = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    if (url.endsWith("/session")) return reply({ apiUrl: "https://mail/jmap/", primaryAccounts: { "urn:ietf:params:jmap:mail": "acc" } });
    if (body.methodCalls[0][0] === "Identity/get") {
      return reply({ methodResponses: [["Identity/get", { list: [{ id: "id1", email: "noreply@platzeo.de" }] }, "i"], ["Mailbox/query", { ids: ["sent1"] }, "m"]] });
    }
    return reply({ methodResponses: [["Email/set", { created: { alert: { id: "e" } } }, "e"], ["EmailSubmission/set", { created: { send: {} } }, "s"]] });
  }) as typeof fetch;
  const cfg = { jmapUser: "noreply@platzeo.de", jmapPassword: "pw", jmapSessionUrl: "https://mail/jmap/session", batchMs: 0 };
  await sendJmapMail(cfg, "ops@example.org", "Betreff", "Text", fake);
  assert.equal(calls.length, 3);
  const [emailSet, submission] = calls[2]!.body.methodCalls;
  assert.equal(emailSet[0], "Email/set");
  assert.deepEqual(emailSet[1].create.alert.mailboxIds, { sent1: true });
  assert.deepEqual(emailSet[1].create.alert.to, [{ email: "ops@example.org" }]);
  assert.deepEqual(submission[1].create.send, { identityId: "id1", emailId: "#alert" });
});

test("alert mail reports a submission JMAP refused", async () => {
  const fake = (async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const reply = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    if (url.endsWith("/session")) return reply({ apiUrl: "https://mail/jmap/", primaryAccounts: { "urn:ietf:params:jmap:mail": "acc" } });
    if (body.methodCalls[0][0] === "Identity/get") {
      return reply({ methodResponses: [["Identity/get", { list: [{ id: "id1", email: "noreply@platzeo.de" }] }, "i"], ["Mailbox/query", { ids: ["sent1"] }, "m"]] });
    }
    return reply({ methodResponses: [["Email/set", { created: { alert: { id: "e" } } }, "e"], ["EmailSubmission/set", { notCreated: { send: { type: "forbiddenFrom" } } }, "s"]] });
  }) as typeof fetch;
  await assert.rejects(
    sendJmapMail({ jmapUser: "noreply@platzeo.de", jmapPassword: "pw", jmapSessionUrl: "https://mail/jmap/session", batchMs: 0 }, "a@b", "s", "t", fake),
    /forbiddenFrom/,
  );
});

async function serve(fn: (base: string) => Promise<void>) {
  const store = new Store(":memory:");
  const monitors = buildMonitors({});
  store.record("website", Date.now() - 60_000, { status: "up", latencyMs: 120, message: "", detail: { code: 200, phases: { dns: 1, connect: 10, tls: 20, server: 80, transfer: 9 } } }, 60);
  store.setState({ monitorId: "website", status: "up", since: Date.now() - 60_000, lastTs: Date.now() - 60_000, latency: 120, message: "", detail: { code: 200 } });
  const server = http.createServer(handler({ store, groups: GROUPS, monitors, notices: [], release: "test" }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.close();
  }
}

test("pages, API and static files", async () => {
  await serve(async (base) => {
    const home = await fetch(`${base}/`);
    assert.equal(home.status, 200);
    const page = await home.text();
    assert.match(page, /Website und Buchung/);
    assert.match(home.headers.get("content-security-policy") ?? "", /default-src 'none'/);

    const detail = await fetch(`${base}/check/website?range=7d`);
    assert.equal(detail.status, 200);
    assert.match(await detail.text(), /Aufteilung der Antwortzeit/);

    const api = (await (await fetch(`${base}/api/status`)).json()) as any;
    const website = api.groups.flatMap((g: any) => g.checks).find((c: any) => c.id === "website");
    assert.equal(website.status, "up");
    assert.equal(website.latencyMs, 120);
    assert.equal(website.days.length, 90);

    assert.equal((await fetch(`${base}/check/nope`)).status, 404);
    assert.equal((await fetch(`${base}/style.css`)).status, 200);
    assert.equal((await fetch(`${base}/%2e%2e/package.json`)).status, 404);
    assert.equal((await fetch(`${base}/feed.xml`)).headers.get("content-type"), "application/atom+xml; charset=utf-8");
    assert.equal((await fetch(`${base}/`, { method: "POST" })).status, 405);
  });
});
