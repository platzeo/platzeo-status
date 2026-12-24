import type { Group, Monitor } from "./types.ts";
import { httpProbe, json } from "./probes/http.ts";
import { pingProbe } from "./probes/ping.ts";
import { dnsProbe } from "./probes/dns.ts";
import { tlsProbe } from "./probes/tls.ts";

/**
 * Everything the status page watches. To add a check, add an entry here;
 * the id is stored with every result, so never rename one that is live.
 *
 * The restaurant used for the booking checks is the public demo restaurant.
 * The checks only read; nothing here creates a booking.
 */

const WEB_V4 = "62.176.249.203";
const WEB_V6 = "2a01:584:3e::10";
const MAIL_V4 = "62.176.249.204";
const DEMO = "bella-italia-mitte";

export const GROUPS: Group[] = [
  {
    id: "web",
    name: "Website und Buchung",
    description: "Website, Buchungsseiten und Verwaltungsbereich.",
  },
  {
    id: "api",
    name: "Schnittstellen",
    description: "Öffentliche API, OAuth-Anmeldung und MCP-Server.",
  },
  {
    id: "mail",
    name: "E-Mail",
    description: "Versand von Buchungsbestätigungen und Erinnerungen.",
  },
  {
    id: "network",
    name: "Netzwerk und Zertifikate",
    description: "Erreichbarkeit der Server, DNS und TLS-Zertifikate.",
  },
];

function berlinYearMonth(): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "numeric" }).formatToParts(new Date());
  return {
    year: Number(parts.find((p) => p.type === "year")!.value),
    month: Number(parts.find((p) => p.type === "month")!.value),
  };
}

function hasHtml(marker: RegExp, what: string) {
  return (res: { body: string }) => (marker.test(res.body) ? null : `${what} fehlt in der Antwort.`);
}

export function buildMonitors(env: NodeJS.ProcessEnv = process.env): Monitor[] {
  const monitors: Monitor[] = [
    // Website und Buchung
    {
      id: "website",
      name: "Website",
      group: "web",
      kind: "http",
      target: "https://www.platzeo.de/",
      description: "",
      intervalSec: 60,
      run: () =>
        httpProbe({
          url: "https://www.platzeo.de/",
          expectStatus: [200],
          slowMs: 1500,
          validate: hasHtml(/<title>[^<]*platzeo/i, "Der Seitentitel"),
        }),
    },
    {
      id: "apex-redirect",
      name: "Weiterleitung von platzeo.de",
      group: "web",
      kind: "http",
      target: "https://platzeo.de/",
      description: "Weiterleitung von platzeo.de auf www.platzeo.de.",
      intervalSec: 120,
      run: () =>
        httpProbe({
          url: "https://platzeo.de/",
          expectStatus: [301, 308],
          slowMs: 1000,
          validate: (res) =>
            String(res.headers.location ?? "").startsWith("https://www.platzeo.de/")
              ? null
              : `Weiterleitung zeigt auf ${res.headers.location ?? "nichts"}.`,
        }),
    },
    {
      id: "app-health",
      name: "App-Server und Datenbank",
      group: "web",
      kind: "http",
      target: "https://www.platzeo.de/api/health",
      description: "Zustand des App-Servers und Verbindung zur Datenbank.",
      intervalSec: 30,
      run: () =>
        httpProbe({
          url: "https://www.platzeo.de/api/health",
          expectStatus: [200],
          slowMs: 800,
          validate: (res) => ((json(res.body) as { ok?: unknown } | null)?.ok === true ? null : "Keine Antwort von der Datenbank."),
        }),
    },
    {
      id: "booking-page",
      name: "Buchungsseiten",
      group: "web",
      kind: "http",
      target: `https://${DEMO}.platzeo.de/`,
      description: "Buchungsseite des Demo-Restaurants unter seiner Subdomain.",
      intervalSec: 60,
      run: () =>
        httpProbe({
          url: `https://${DEMO}.platzeo.de/`,
          expectStatus: [200],
          slowMs: 2000,
          validate: hasHtml(/<html/i, "HTML"),
        }),
    },
    {
      id: "booking-widget",
      name: "Buchungs-Widget",
      group: "web",
      kind: "http",
      target: `https://${DEMO}.platzeo.de/embed`,
      description: "Widget zur Einbindung in Restaurant-Websites.",
      intervalSec: 60,
      run: () =>
        httpProbe({
          url: `https://${DEMO}.platzeo.de/embed`,
          expectStatus: [200],
          slowMs: 2000,
          validate: hasHtml(/<html/i, "HTML"),
        }),
    },
    {
      id: "availability",
      name: "Verfügbarkeitsabfrage",
      group: "web",
      kind: "http",
      target: `https://www.platzeo.de/api/booking/${DEMO}/availability`,
      description: "Buchbare Tage des laufenden Monats für zwei Personen, wie sie die Buchungsseite abfragt.",
      intervalSec: 60,
      run: () =>
        httpProbe({
          url: () => {
            const { year, month } = berlinYearMonth();
            return `https://www.platzeo.de/api/booking/${DEMO}/availability?year=${year}&month=${month}&partySize=2`;
          },
          expectStatus: [200],
          slowMs: 1500,
          validate: (res) =>
            Array.isArray((json(res.body) as { availableDays?: unknown } | null)?.availableDays)
              ? null
              : "Die Antwort enthält keine verfügbaren Tage.",
        }),
    },
    {
      id: "login",
      name: "Anmeldung",
      group: "web",
      kind: "http",
      target: "https://www.platzeo.de/login",
      description: "Anmeldeseite des Verwaltungsbereichs.",
      intervalSec: 120,
      run: () => httpProbe({ url: "https://www.platzeo.de/login", expectStatus: [200], slowMs: 1500, validate: hasHtml(/<form|<input/i, "Das Anmeldeformular") }),
    },
    {
      id: "support",
      name: "Support-System",
      group: "web",
      kind: "http",
      target: "https://support.platzeo.de/?login=password",
      // "/" sends a browser on to the sign-in with the Platzeo account (302);
      // this address skips that and loads Zammad itself.
      description: "Support-System unter support.platzeo.de.",
      intervalSec: 300,
      run: () =>
        httpProbe({
          url: "https://support.platzeo.de/?login=password",
          expectStatus: [200],
          slowMs: 2000,
          validate: hasHtml(/\/assets\/platzeo\/theme\.css/, "Das Platzeo-Design"),
        }),
    },

    // Schnittstellen
    {
      id: "api-v1",
      name: "Öffentliche API",
      group: "api",
      kind: "http",
      target: "https://www.platzeo.de/api/v1/restaurants",
      description: "Aufruf ohne API-Schlüssel. Erwartet wird eine Ablehnung mit HTTP 401.",
      intervalSec: 60,
      run: () =>
        httpProbe({
          url: "https://www.platzeo.de/api/v1/restaurants",
          expectStatus: [401],
          slowMs: 1000,
          validate: (res) => ((json(res.body) as { code?: unknown } | null)?.code ? null : "Die Antwort ist kein JSON."),
        }),
    },
    {
      id: "oauth",
      name: "OAuth-Server",
      group: "api",
      kind: "http",
      target: "https://oauth.platzeo.de/.well-known/oauth-authorization-server",
      description: "Metadaten des OAuth-Servers für Partner-Apps und KI-Assistenten.",
      intervalSec: 120,
      run: () =>
        httpProbe({
          url: "https://oauth.platzeo.de/.well-known/oauth-authorization-server",
          expectStatus: [200],
          slowMs: 1000,
          validate: (res) =>
            (json(res.body) as { issuer?: unknown } | null)?.issuer === "https://oauth.platzeo.de"
              ? null
              : "Die OAuth-Metadaten sind unvollständig.",
        }),
    },
    {
      id: "mcp",
      name: "MCP-Server",
      group: "api",
      kind: "http",
      target: "https://mcp.platzeo.de/",
      description: "MCP-Anfrage ohne Anmeldung. Erwartet wird HTTP 401 mit Verweis auf den OAuth-Server.",
      intervalSec: 120,
      run: () =>
        httpProbe({
          url: "https://mcp.platzeo.de/",
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
          expectStatus: [401],
          slowMs: 1000,
          validate: (res) =>
            /resource_metadata=/.test(String(res.headers["www-authenticate"] ?? ""))
              ? null
              : "Kein Verweis auf den OAuth-Server.",
        }),
    },

    // E-Mail
    {
      id: "mail-imap",
      name: "Mailserver",
      group: "mail",
      kind: "tls",
      target: "mail.rath.li:993",
      description: "Verschlüsselte IMAP-Verbindung zum Mailserver.",
      intervalSec: 120,
      run: () =>
        tlsProbe({ host: "mail.rath.li", port: 993, greeting: /^\* OK/, warnDays: 14, failDays: 3, slowMs: 1500 }),
    },
    {
      id: "dns-mx",
      name: "Mail-Zustellung (MX)",
      group: "mail",
      kind: "dns",
      target: "MX platzeo.de",
      description: "MX-Eintrag von platzeo.de.",
      intervalSec: 300,
      run: () =>
        dnsProbe({
          servers: ["ns.inwx.de", "ns2.inwx.de", "ns3.inwx.eu"],
          queries: [{ name: "platzeo.de", type: "MX", expect: ["mail.rath.li"] }],
          slowMs: 500,
        }),
    },

    // Netzwerk und Zertifikate
    {
      id: "ping-web-v4",
      name: "Webserver (IPv4)",
      group: "network",
      kind: "ping",
      target: WEB_V4,
      description: "Fünf Pings an den Webserver: Laufzeit, Schwankung und Paketverlust.",
      intervalSec: 60,
      run: () => pingProbe({ host: WEB_V4, family: 4, slowMs: 60 }),
    },
    {
      id: "ping-web-v6",
      name: "Webserver (IPv6)",
      group: "network",
      kind: "ping",
      target: WEB_V6,
      description: "Fünf Pings an den Webserver über IPv6: Laufzeit, Schwankung und Paketverlust.",
      intervalSec: 60,
      run: () => pingProbe({ host: WEB_V6, family: 6, slowMs: 60 }),
    },
    {
      id: "ping-mail",
      name: "Mailserver (IPv4)",
      group: "network",
      kind: "ping",
      target: MAIL_V4,
      description: "Fünf Pings an den Mailserver: Laufzeit, Schwankung und Paketverlust.",
      intervalSec: 60,
      run: () => pingProbe({ host: MAIL_V4, family: 4, slowMs: 60 }),
    },
    {
      id: "dns",
      name: "DNS",
      group: "network",
      kind: "dns",
      target: "ns.inwx.de, ns2.inwx.de, ns3.inwx.eu",
      description: "Einträge für platzeo.de, www.platzeo.de und eine Restaurant-Subdomain bei allen drei Nameservern.",
      intervalSec: 120,
      run: () =>
        dnsProbe({
          servers: ["ns.inwx.de", "ns2.inwx.de", "ns3.inwx.eu"],
          queries: [
            { name: "platzeo.de", type: "A", expect: [WEB_V4] },
            { name: "www.platzeo.de", type: "A", expect: [WEB_V4] },
            { name: "www.platzeo.de", type: "AAAA", expect: [WEB_V6] },
            { name: `${DEMO}.platzeo.de`, type: "A", expect: [WEB_V4] },
          ],
          slowMs: 500,
        }),
    },
    {
      id: "cert-main",
      name: "Zertifikat platzeo.de",
      group: "network",
      kind: "tls",
      target: "platzeo.de:443",
      description: "Zertifikat für platzeo.de, die Restaurant-Subdomains, oauth und mcp.",
      intervalSec: 900,
      run: () =>
        tlsProbe({
          host: "platzeo.de",
          port: 443,
          names: ["platzeo.de", `${DEMO}.platzeo.de`, "oauth.platzeo.de", "mcp.platzeo.de"],
          warnDays: 21,
          failDays: 7,
          slowMs: 1000,
        }),
    },
    {
      id: "cert-www",
      name: "Zertifikat www.platzeo.de",
      group: "network",
      kind: "tls",
      target: "www.platzeo.de:443",
      description: "Zertifikat der Website.",
      intervalSec: 900,
      run: () => tlsProbe({ host: "www.platzeo.de", port: 443, warnDays: 21, failDays: 7, slowMs: 1000 }),
    },
    {
      id: "cert-support",
      name: "Zertifikat support.platzeo.de",
      group: "network",
      kind: "tls",
      target: "support.platzeo.de:443",
      description: "Zertifikat des Support-Systems.",
      intervalSec: 900,
      run: () => tlsProbe({ host: "support.platzeo.de", port: 443, warnDays: 21, failDays: 7, slowMs: 1000 }),
    },
  ];

  // Logs in as the mailbox that sends booking mail. Only with credentials in
  // the server's env file; netcup blocks outgoing SMTP, so JMAP over HTTPS is
  // the way to see that the account itself works.
  const user = env.STATUS_JMAP_USER;
  const password = env.STATUS_JMAP_PASSWORD;
  if (user && password) {
    const auth = `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
    monitors.splice(monitors.findIndex((m) => m.id === "dns-mx"), 0, {
      id: "mail-account",
      name: "Absenderkonto",
      group: "mail",
      kind: "jmap",
      target: "https://mail.rath.li/jmap/session",
      description: "Anmeldung und Sendeberechtigung des Kontos, das Buchungsmails versendet.",
      intervalSec: 300,
      run: () =>
        httpProbe({
          url: "https://mail.rath.li/jmap/session",
          headers: { authorization: auth },
          expectStatus: [200],
          slowMs: 1500,
          validate: (res) => {
            const s = json(res.body) as { capabilities?: Record<string, unknown> } | null;
            return s?.capabilities?.["urn:ietf:params:jmap:submission"] ? null : "Das Konto darf keine Mails verschicken.";
          },
        }),
    });
  }
  // Erinnerungen, Mailversand, Abrechnung und Aufräumen laufen als Cron-Jobs in
  // der App. Bleibt einer stehen, merkt das sonst niemand.
  const monitorSecret = env.STATUS_MONITOR_SECRET;
  if (monitorSecret) {
    monitors.push({
      id: "app-jobs",
      name: "Automatische Aufgaben",
      group: "mail",
      kind: "http",
      target: "https://www.platzeo.de/api/health/jobs",
      description: "Erinnerungen, Versand wartender Nachrichten und nächtliche Aufgaben.",
      intervalSec: 120,
      run: () =>
        httpProbe({
          url: "https://www.platzeo.de/api/health/jobs",
          headers: { authorization: `Bearer ${monitorSecret}` },
          expectStatus: [200, 503],
          slowMs: 1500,
          validate: (res) => {
            const health = json(res.body) as { ok?: unknown; problems?: string[] } | null;
            if (health?.ok === true) return null;
            return `Steht oder hängt: ${health?.problems?.join(", ") || "unbekannt"}.`;
          },
        }),
    });
  }

  return monitors;
}
