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
    description: "Was Gäste und Restaurants im Browser sehen.",
  },
  {
    id: "api",
    name: "Schnittstellen",
    description: "Die API, die Anmeldung für Partner-Apps und der Zugang für KI-Assistenten.",
  },
  {
    id: "mail",
    name: "E-Mail",
    description: "Der Mailserver, über den Buchungsbestätigungen und Erinnerungen verschickt werden.",
  },
  {
    id: "network",
    name: "Netzwerk und Zertifikate",
    description: "Erreichbarkeit der Server, DNS und die Gültigkeit der TLS-Zertifikate.",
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
  return (res: { body: string }) => (marker.test(res.body) ? null : `Die Seite enthält ${what} nicht.`);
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
      description: "Lädt die Startseite und prüft, dass sie vollständig ausgeliefert wird.",
      intervalSec: 60,
      run: () =>
        httpProbe({
          url: "https://www.platzeo.de/",
          expectStatus: [200],
          slowMs: 1500,
          validate: hasHtml(/<title>[^<]*platzeo/i, "den erwarteten Titel"),
        }),
    },
    {
      id: "apex-redirect",
      name: "Weiterleitung von platzeo.de",
      group: "web",
      kind: "http",
      target: "https://platzeo.de/",
      description: "Wer platzeo.de ohne www aufruft, muss auf www.platzeo.de weitergeleitet werden.",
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
      description: "Fragt den App-Server, ob er läuft und eine Abfrage an die Datenbank beantworten kann.",
      intervalSec: 30,
      run: () =>
        httpProbe({
          url: "https://www.platzeo.de/api/health",
          expectStatus: [200],
          slowMs: 800,
          validate: (res) => ((json(res.body) as { ok?: unknown } | null)?.ok === true ? null : "Die Datenbank antwortet nicht."),
        }),
    },
    {
      id: "booking-page",
      name: "Buchungsseiten der Restaurants",
      group: "web",
      kind: "http",
      target: `https://${DEMO}.platzeo.de/`,
      description: "Lädt die Buchungsseite unseres Demo-Restaurants über seine eigene Subdomain.",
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
      description: "Lädt das Widget, das Restaurants in ihre eigene Website einbetten.",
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
      name: "Freie Tische abfragen",
      group: "web",
      kind: "http",
      target: `https://www.platzeo.de/api/booking/${DEMO}/availability`,
      description: "Berechnet die buchbaren Tage des laufenden Monats für zwei Personen, so wie es die Buchungsseite tut.",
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
              : "Die Antwort enthält keine Liste freier Tage.",
        }),
    },
    {
      id: "login",
      name: "Anmeldung für Restaurants",
      group: "web",
      kind: "http",
      target: "https://www.platzeo.de/login",
      description: "Lädt die Anmeldeseite des Verwaltungsbereichs.",
      intervalSec: 120,
      run: () => httpProbe({ url: "https://www.platzeo.de/login", expectStatus: [200], slowMs: 1500, validate: hasHtml(/<form|<input/i, "das Anmeldeformular") }),
    },
    {
      id: "support",
      name: "Support-System",
      group: "web",
      kind: "http",
      target: "https://support.platzeo.de/?login=password",
      // "/" sends a browser on to the sign-in with the Platzeo account (302);
      // this address skips that and loads Zammad itself.
      description: "Lädt das Support-System (Zammad) mit dem Platzeo-Design.",
      intervalSec: 300,
      run: () =>
        httpProbe({
          url: "https://support.platzeo.de/?login=password",
          expectStatus: [200],
          slowMs: 2000,
          validate: hasHtml(/\/assets\/platzeo\/theme\.css/, "das Platzeo-Design"),
        }),
    },

    // Schnittstellen
    {
      id: "api-v1",
      name: "Öffentliche API",
      group: "api",
      kind: "http",
      target: "https://www.platzeo.de/api/v1/restaurants",
      description: "Ruft die API ohne Schlüssel auf. Die richtige Antwort ist eine Ablehnung mit 401: Dann laufen API und Schlüsselprüfung.",
      intervalSec: 60,
      run: () =>
        httpProbe({
          url: "https://www.platzeo.de/api/v1/restaurants",
          expectStatus: [401],
          slowMs: 1000,
          validate: (res) => ((json(res.body) as { code?: unknown } | null)?.code ? null : "Die API antwortet nicht mit JSON."),
        }),
    },
    {
      id: "oauth",
      name: "OAuth-Server",
      group: "api",
      kind: "http",
      target: "https://oauth.platzeo.de/.well-known/oauth-authorization-server",
      description: "Liest die Beschreibung des OAuth-Servers, über den sich Partner-Apps und KI-Assistenten anmelden.",
      intervalSec: 120,
      run: () =>
        httpProbe({
          url: "https://oauth.platzeo.de/.well-known/oauth-authorization-server",
          expectStatus: [200],
          slowMs: 1000,
          validate: (res) =>
            (json(res.body) as { issuer?: unknown } | null)?.issuer === "https://oauth.platzeo.de"
              ? null
              : "Die OAuth-Beschreibung ist unvollständig.",
        }),
    },
    {
      id: "mcp",
      name: "MCP-Server für KI-Assistenten",
      group: "api",
      kind: "http",
      target: "https://mcp.platzeo.de/",
      description: "Schickt eine MCP-Anfrage ohne Anmeldung. Der Server muss sie mit 401 ablehnen und auf den OAuth-Server verweisen.",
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
              : "Der MCP-Server verweist nicht auf die Anmeldung.",
        }),
    },

    // E-Mail
    {
      id: "mail-imap",
      name: "Mailserver",
      group: "mail",
      kind: "tls",
      target: "mail.rath.li:993",
      description: "Baut eine verschlüsselte Verbindung zum Mailserver auf und wartet auf seine Begrüßung.",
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
      description: "Fragt die Nameserver, wohin E-Mails an @platzeo.de zugestellt werden.",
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
      name: "Server über IPv4",
      group: "network",
      kind: "ping",
      target: WEB_V4,
      description: "Schickt fünf Pings an den Server von platzeo.de und misst Laufzeit, Schwankung und Verlust.",
      intervalSec: 60,
      run: () => pingProbe({ host: WEB_V4, family: 4, slowMs: 60 }),
    },
    {
      id: "ping-web-v6",
      name: "Server über IPv6",
      group: "network",
      kind: "ping",
      target: WEB_V6,
      description: "Dasselbe über IPv6, das viele Mobilfunknetze bevorzugen.",
      intervalSec: 60,
      run: () => pingProbe({ host: WEB_V6, family: 6, slowMs: 60 }),
    },
    {
      id: "ping-mail",
      name: "Mailserver über IPv4",
      group: "network",
      kind: "ping",
      target: MAIL_V4,
      description: "Schickt fünf Pings an den Mailserver.",
      intervalSec: 60,
      run: () => pingProbe({ host: MAIL_V4, family: 4, slowMs: 60 }),
    },
    {
      id: "dns",
      name: "DNS",
      group: "network",
      kind: "dns",
      target: "ns.inwx.de, ns2.inwx.de, ns3.inwx.eu",
      description: "Fragt alle drei Nameserver nach platzeo.de, www.platzeo.de und einer Restaurant-Subdomain und vergleicht die Adressen.",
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
      name: "Zertifikat der Restaurant-Subdomains",
      group: "network",
      kind: "tls",
      target: "platzeo.de:443",
      description: "Prüft das Zertifikat für platzeo.de, die Restaurant-Subdomains, oauth und mcp: gültig, vertrauenswürdig und mehr als drei Wochen Restlaufzeit.",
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
      name: "Zertifikat von www.platzeo.de",
      group: "network",
      kind: "tls",
      target: "www.platzeo.de:443",
      description: "Prüft das Zertifikat der Hauptseite: gültig, vertrauenswürdig und mehr als drei Wochen Restlaufzeit.",
      intervalSec: 900,
      run: () => tlsProbe({ host: "www.platzeo.de", port: 443, warnDays: 21, failDays: 7, slowMs: 1000 }),
    },
    {
      id: "cert-support",
      name: "Zertifikat von support.platzeo.de",
      group: "network",
      kind: "tls",
      target: "support.platzeo.de:443",
      description: "Prüft das Zertifikat des Support-Systems: gültig, vertrauenswürdig und mehr als drei Wochen Restlaufzeit.",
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
      name: "Absender-Konto für Buchungsmails",
      group: "mail",
      kind: "jmap",
      target: "https://mail.rath.li/jmap/session",
      description: "Meldet sich mit dem Konto an, das Bestätigungen und Erinnerungen verschickt, und prüft, dass es senden darf.",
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
  return monitors;
}
