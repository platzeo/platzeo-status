# Platzeo status

The status page at https://status.platzeo.de. It checks every part of
platzeo.de from outside, stores the results and shows current state,
response times and 90 days of uptime, and sends an alert when a check goes
down or comes back.

Part of Platzeo. The overview of all repositories and how they fit together
is in [platzeo-infra](https://github.com/platzeo/platzeo-infra).

It runs on `netcup1` (185.244.195.75), a VPS at netcup, so it sees the colo
from where guests see it. The same box runs Uptime Kuma for status.rath.li
and status.bulwarkmail.org.

## What is checked

All checks are in `src/monitors.ts`. Each one has a kind:

- **HTTPS**: the website, the apex redirect, `/api/health` (app and
  database), a restaurant's booking page and widget, the availability API,
  the login page, the public API (expects 401), OAuth discovery, and the MCP
  server (expects 401 pointing at OAuth). Each request opens a fresh
  connection and records DNS, connect, TLS, server and transfer time.
- **Jobs** (only with `STATUS_MONITOR_SECRET`): `/api/health/jobs` of the app,
  which answers 503 when a cron job is late or a queue is stuck.
- **Ping**: the web server over IPv4 and IPv6, and the mail server. Five
  packets; round trip, jitter and loss.
- **DNS**: asks the three INWX name servers directly for the platzeo.de
  records and the MX.
- **TLS**: certificate validity, the names it covers and days left, for
  platzeo.de (restaurant subdomains, oauth, mcp) and www; IMAPS on
  mail.rath.li with its greeting.
- **JMAP** (only with credentials): logs in as the sending mailbox.

A failure is retried after five seconds before it counts. If this server
itself can't reach 1.1.1.1, 9.9.9.9 or 8.8.8.8, failures are dropped,
because then the problem is here and not at Platzeo.

To add a check, add an entry to the list. Never rename the id of a live
check: results are stored under it.

## Notices

Maintenance announcements and incident reports are Markdown files in
`notices/`, see `notices/README.md`. Pushing one publishes it.

## Running it

Node 24 runs the TypeScript directly; there are no runtime dependencies
(SQLite is `node:sqlite`).

```sh
npm ci
npm run check   # tsc
npm test
STATUS_DATA_DIR=.data node src/server.ts    # http://127.0.0.1:3080
```

Ping only works on Linux.

Pages and endpoints: `/`, `/check/<id>?range=24h|7d|30d`, `/api/status`,
`/api/checks/<id>?range=...`, `/feed.xml`, `/badge.svg`, `/healthz`.

## Deploy

Every push to master runs the tests and, when they pass, deploys
(`.github/workflows/deploy.yml`). The workflow uploads the release to
`/opt/platzeo-status/releases/<sha>` as `statusdeploy` and runs
`deploy/activate.sh`, which points `current` at it, restarts the service
and rolls back if `/healthz` doesn't report the new release within 20 s.
`statusdeploy` may only run `systemctl restart platzeo-status` with sudo.

Repository settings: secrets `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS`;
variables `DEPLOY_HOST`, `DEPLOY_USER`.

## Server

- systemd unit `platzeo-status` (`deploy/platzeo-status.service`), user
  `platzeo-status`, listens on 127.0.0.1:3080, only `CAP_NET_RAW` (for
  ping).
- Data: `/var/lib/platzeo-status/status.db`. Raw results 14 days, hourly
  rollups 100 days, daily rollups 400 days.
- nginx vhost `/etc/nginx/sites-available/status.platzeo.de` (copy in
  `deploy/`), Let's Encrypt cert by webroot; renewals reload nginx through
  `/etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh`.
- DNS: A/AAAA `status.platzeo.de` at INWX, pointing at netcup1.
- Settings that are not in git go into `/etc/platzeo-status.env`
  (root:platzeo-status, 640), then `systemctl restart platzeo-status`:

```sh
# Absender-Konto check and alert mails. netcup blocks outgoing SMTP, so
# mail goes out through Stalwart's JMAP API over HTTPS.
STATUS_JMAP_USER=noreply@platzeo.de
STATUS_JMAP_PASSWORD=...
STATUS_ALERT_TO=...
# optional: POST JSON ({"content": ...}, Discord-compatible) on every alert
STATUS_ALERT_WEBHOOK=https://...
```

## Licence

[AGPL-3.0](LICENSE). The name and logo of platzeo are not part of it.
