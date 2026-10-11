import { USER_AGENT } from "./probes/http.ts";

/**
 * Tells a person when a check goes down or comes back. Two channels, each
 * on only when its settings are in the env file:
 *
 *   STATUS_JMAP_USER, STATUS_JMAP_PASSWORD, STATUS_ALERT_TO   e-mail over JMAP
 *   STATUS_ALERT_WEBHOOK                                       JSON POST (Discord-style `content`)
 *
 * E-mail goes through Stalwart's JMAP API over HTTPS because netcup blocks
 * outgoing SMTP from this server.
 *
 * Events are collected for a short while and sent as one message, so an
 * outage that takes ten checks down at once sends one alert, not ten.
 */

export interface AlertEvent {
  kind: "down" | "recovered";
  monitorName: string;
  message: string;
  at: number;
  /** Seconds the outage lasted, for "recovered". */
  durationSec?: number;
  url: string;
}

export interface AlertConfig {
  jmapUser?: string;
  jmapPassword?: string;
  jmapSessionUrl: string;
  alertTo?: string;
  webhook?: string;
  batchMs: number;
}

export function alertConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AlertConfig {
  return {
    jmapUser: env.STATUS_JMAP_USER || undefined,
    jmapPassword: env.STATUS_JMAP_PASSWORD || undefined,
    jmapSessionUrl: env.STATUS_JMAP_SESSION_URL || "https://mail.rath.li/jmap/session",
    alertTo: env.STATUS_ALERT_TO || undefined,
    webhook: env.STATUS_ALERT_WEBHOOK || undefined,
    batchMs: 30_000,
  };
}

const clock = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", dateStyle: "short", timeStyle: "short" });

export function formatDuration(sec: number): string {
  if (sec < 90) return `${Math.max(1, Math.round(sec))} s`;
  const min = Math.round(sec / 60);
  if (min < 90) return `${min} min`;
  const h = Math.floor(min / 60);
  return `${h} h ${min % 60} min`;
}

export function composeAlert(events: AlertEvent[]): { subject: string; text: string } {
  const down = events.filter((e) => e.kind === "down");
  const up = events.filter((e) => e.kind === "recovered");
  const subject =
    down.length && up.length
      ? `Platzeo: ${down.length} gestört, ${up.length} wieder in Ordnung`
      : down.length
        ? `Platzeo gestört: ${down.map((e) => e.monitorName).join(", ")}`
        : `Platzeo wieder in Ordnung: ${up.map((e) => e.monitorName).join(", ")}`;
  const lines = events.map((e) =>
    e.kind === "down"
      ? `GESTÖRT  ${e.monitorName} seit ${clock.format(e.at)}\n         ${e.message}\n         ${e.url}`
      : `OK       ${e.monitorName} um ${clock.format(e.at)} nach ${formatDuration(e.durationSec ?? 0)}\n         ${e.url}`,
  );
  return { subject, text: `${lines.join("\n\n")}\n\nhttps://status.platzeo.de\n` };
}

type Fetch = typeof fetch;

/** Sends a plain-text mail from the JMAP account to `to`. */
export async function sendJmapMail(cfg: AlertConfig, to: string, subject: string, text: string, doFetch: Fetch = fetch): Promise<void> {
  const auth = `Basic ${Buffer.from(`${cfg.jmapUser}:${cfg.jmapPassword}`).toString("base64")}`;
  const headers = { authorization: auth, "content-type": "application/json", "user-agent": USER_AGENT };
  const sessionRes = await doFetch(cfg.jmapSessionUrl, { headers });
  if (!sessionRes.ok) throw new Error(`JMAP session: HTTP ${sessionRes.status}`);
  const session = (await sessionRes.json()) as { apiUrl: string; primaryAccounts: Record<string, string> };
  const accountId = session.primaryAccounts["urn:ietf:params:jmap:mail"];
  if (!accountId) throw new Error("JMAP session has no mail account");
  const using = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", "urn:ietf:params:jmap:submission"];

  const call = async (methodCalls: unknown[]) => {
    const res = await doFetch(session.apiUrl, { method: "POST", headers, body: JSON.stringify({ using, methodCalls }) });
    if (!res.ok) throw new Error(`JMAP API: HTTP ${res.status}`);
    return ((await res.json()) as { methodResponses: [string, Record<string, unknown>, string][] }).methodResponses;
  };

  const first = await call([
    ["Identity/get", { accountId }, "i"],
    ["Mailbox/query", { accountId, filter: { role: "sent" } }, "m"],
  ]);
  const identities = (first.find((r) => r[2] === "i")?.[1].list ?? []) as { id: string; email: string }[];
  const identity = identities.find((i) => i.email.toLowerCase() === cfg.jmapUser!.toLowerCase()) ?? identities[0];
  const sentId = ((first.find((r) => r[2] === "m")?.[1].ids ?? []) as string[])[0];
  if (!identity) throw new Error("JMAP account has no identity");
  if (!sentId) throw new Error("JMAP account has no Sent mailbox");

  const second = await call([
    [
      "Email/set",
      {
        accountId,
        create: {
          alert: {
            mailboxIds: { [sentId]: true },
            keywords: { $seen: true },
            from: [{ name: "Platzeo Status", email: identity.email }],
            to: [{ email: to }],
            subject,
            bodyValues: { body: { value: text } },
            textBody: [{ partId: "body", type: "text/plain" }],
          },
        },
      },
      "e",
    ],
    ["EmailSubmission/set", { accountId, create: { send: { identityId: identity.id, emailId: "#alert" } } }, "s"],
  ]);
  for (const [name, args] of second) {
    if (name === "error") throw new Error(`JMAP error: ${JSON.stringify(args)}`);
    if (args.notCreated && Object.keys(args.notCreated as object).length) {
      throw new Error(`JMAP ${name}: ${JSON.stringify(args.notCreated)}`);
    }
  }
}

export class Alerter {
  private pending: AlertEvent[] = [];
  private timer: NodeJS.Timeout | null = null;
  cfg: AlertConfig;
  doFetch: Fetch;

  constructor(cfg: AlertConfig, doFetch: Fetch = fetch) {
    this.cfg = cfg;
    this.doFetch = doFetch;
  }

  get enabled(): boolean {
    return Boolean((this.cfg.jmapUser && this.cfg.jmapPassword && this.cfg.alertTo) || this.cfg.webhook);
  }

  push(e: AlertEvent): void {
    if (!this.enabled) return;
    this.pending.push(e);
    this.timer ??= setTimeout(() => void this.flush(), this.cfg.batchMs);
  }

  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const events = this.pending.splice(0);
    if (!events.length) return;
    const { subject, text } = composeAlert(events);
    const jobs: Promise<void>[] = [];
    if (this.cfg.jmapUser && this.cfg.jmapPassword && this.cfg.alertTo) {
      jobs.push(sendJmapMail(this.cfg, this.cfg.alertTo, subject, text, this.doFetch));
    }
    if (this.cfg.webhook) {
      jobs.push(
        this.doFetch(this.cfg.webhook, {
          method: "POST",
          headers: { "content-type": "application/json", "user-agent": USER_AGENT },
          body: JSON.stringify({ content: `**${subject}**\n${text}`.slice(0, 1900), subject, text }),
        }).then((r) => {
          if (!r.ok) throw new Error(`webhook: HTTP ${r.status}`);
        }),
      );
    }
    for (const r of await Promise.allSettled(jobs)) {
      if (r.status === "rejected") console.error("alert failed:", r.reason instanceof Error ? r.reason.message : r.reason);
    }
  }
}
