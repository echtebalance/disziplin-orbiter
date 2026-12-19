# Changelog

Alle wichtigen Änderungen am **BΛLΛNCΣ - Orbiter**. Neueste Version oben.
All notable changes to **BΛLΛNCΣ - Orbiter**. Newest first.

## Unveröffentlicht

### Geändert
- Anmeldung im Browser (nur mit der Webseite): Nach „✅ Ja, das bin ich“ sagt der Bot passend, wie es zurück zur Seite geht – im Browser, im Browser von Instagram oder in der App vom Homebildschirm – und schickt einen Code zum Abtippen mit, falls die Seite nicht von selbst weitergeht. Ältere Knöpfe funktionieren weiter.
- „🌐 Jetzt reinkommen“ nach dem Reinlassen führt über die Anmeldeseite.
- Der Wochenbericht endet wieder wie vorher, ohne Link zu GitHub.
- `/hilfe` zeigt neben der neuesten Version auch einen Link zum Changelog.

## [1.0.2] – 2026-12-18

### Neu
- Der Wochenbericht endet mit einem Link zur neuesten Version auf GitHub.
- `/hilfe` und Wochenbericht nutzen dieselbe Adresse (`RELEASE_URL` in `apps/bot/src/texts.ts`).

Keine neuen Datenbank-Migrationen.

## [1.0.1] – 2026-12-18

### Neu
- `/hilfe` zeigt unter „Allgemein“ einen Link zur neuesten Version auf GitHub.

Keine neuen Datenbank-Migrationen.

## [1.0.0] – 2026-12-18

Erste offizielle Version.

### Neu seit dem ersten Stand
- **Habits:** Ziele je Aufgabe, freie Tage, Vorlagen
- **Termine:** eintragen, Erinnerung davor, Tages- und Wochenberichte
- **Urlaub und freie Tage**, die die Quote nicht drücken
- **Training:** Kraftsätze, Übungskatalog mit Erklärung (`/uebung`), Trainingsvorschläge
- **Instagram:** Tracker, neue Follower, Schutzliste, Tageslimit beim Entfolgen
- `packages/website`: Platzhalter für die Webseite, die nicht Teil dieses Repos ist

### Datenbank
- 6 neue Migrationen: 020, 030, 051, 052, 057, 063 (`npm run db:migrate`)

## [0.1.0] – 2026-11-24

Erster öffentlicher Stand als **Jarvis**: Habits, Training mit Plänen, Instagram-Export, Instagram-Tracker über die Meta-API und KI-Antwortvorschläge.

[1.0.2]: https://github.com/echtebalance/disziplin-orbiter/releases/tag/v1.0.2
[1.0.1]: https://github.com/echtebalance/disziplin-orbiter/releases/tag/v1.0.1
[1.0.0]: https://github.com/echtebalance/disziplin-orbiter/releases/tag/v1.0.0
[0.1.0]: https://github.com/echtebalance/disziplin-orbiter/commit/6a48fed
