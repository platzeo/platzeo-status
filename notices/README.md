# Notices

Each Markdown file here (except this one) is shown on status.platzeo.de:
planned maintenance and written reports on incidents. Outages the checks
find are listed on their own; a notice is for when people need words from us.

A push to master publishes it, so commit the file and the deploy does the rest.

```markdown
---
title: Wartung der Datenbank
type: maintenance
start: 2026-10-14T22:00+02:00
end: 2026-10-14T23:00+02:00
affects: app-health, booking-page, availability
---
Wir spielen ein Update der Datenbank ein. Buchungen sind in dieser Zeit
für wenige Minuten nicht möglich.

## Update 22:40

Die Wartung ist abgeschlossen.
```

- `type`: `maintenance` or `incident`.
- `start`, `end`: ISO dates with the offset (`+02:00` in summer, `+01:00` in
  winter). Leave `end` out while an incident is still going on, and add it
  once it is over.
- `affects`: check ids from `src/monitors.ts`, comma-separated. A wrong id
  fails the tests, so a typo can't reach the page.
- While a notice is running, the page shows it at the top. Planned
  maintenance shows from the moment the file is published. After that it
  stays in the history for 90 days.
- File names don't matter for the page; `2026-10-14-datenbank.md` keeps them sorted.
