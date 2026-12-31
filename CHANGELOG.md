# Changelog

Alle wichtigen Änderungen am **BΛLΛNCΣ - Orbiter**. Neueste Version oben.
All notable changes to **BΛLΛNCΣ - Orbiter**. Newest first.

## [1.0.4] – 2026-12-31

### Neu
- **Entfolgen in kleinen Schritten**: höchstens 5 in Folge, dann zwei Stunden Pause, weiter höchstens 20 am Tag. Mit verbundenem Instagram auch zwei Stunden Abstand zum eigenen Beitrag.
- **Erinnerungen ans Entfolgen**, bis zu viermal am Tag: `/entfolgen an` und `/entfolgen aus` (Standard: aus).
- **Personen ignorieren**: 🙈 in `/unbeantwortet` blendet alle Kommentare einer Person aus, zum Beispiel bei Bots. „✓ nur diesen“ erledigt nur den einen Kommentar. Zurückholen mit `/snoozed` oder `/unsnooze name`.
- **Älteste zuerst**: `/unbeantwortet alt` und `/antworten alt`.
- **Instagram pro Tag** in `/stats`: beantwortet, gemeldet und entfolgt, mit Tagesziel und Serie. Gespeichert werden dafür nur Prüfsummen, keine Namen.
- **KI-Modell wechseln**: `/ki modell` zeigt nur passende Modelle und nimmt nur Namen aus dieser Liste.

### Geändert
- GroqCloud nutzt jetzt `gpt-oss-120b`, das kann besser Deutsch. Wer dort ein Qwen-Modell hatte, wird mit der Migration umgestellt.
- Vorlagen für Habits kommen ohne Erinnerung. Einschalten mit `/time name an`.

### Sicherheit und Stabilität
- Fehlermeldungen im Protokoll enthalten keinen Bot-Schlüssel und keinen Nachrichtentext mehr.
- Startet die Datenbank neu, läuft der Bot weiter.
- Engere Grenze für entpackte ZIP-Dateien, und sehr lange Zeilen in Trainingsplänen werden abgelehnt.

Neue Datenbank-Migrationen: `070_insta_aktivitaet.sql`, `071_groq_gpt_oss.sql`, `072_daily_actions.sql`, `077_ignorierte_kommentierer.sql` (`npm run db:migrate`).

## [1.0.3] – 2026-12-21

### Neu
- **Training: ein Satz mit und direkt danach ohne Gewicht** bei Körpergewichtsübungen (`15x25+25`), zählt als ein Satz.
- **„Satz N bisher“**: Beim Training zeigt der Bot, was man in den letzten Trainings bei genau diesem Satz geschafft hat.
- **Körpergewichtsübungen** rechnen fürs Volumen mit dem bewegten Teil des Körpers (z. B. Situps Oberkörper, Klimmzüge fast alles, Halten zählt nicht).
- **L+R (links und rechts)**: Knopf „☐ L+R“ im Plan-Tag und `(LR)` im Textformat. Wiederholungen je Seite eintragen, fürs Volumen zählt der Satz doppelt und bleibt ein Satz. Bei Namen wie „einarmig“ oder „Seitbeugen“ ist der Haken schon gesetzt.
- **Training-Wertung wählbar** mit `/habit wertung training beides|übungen|zeit`: 100 % über alle Übungen, über die Zeit oder das Bessere von beiden (Standard). Mit der Zeit kommt man auf 100 %, auch wenn nicht jede Übung eingetragen ist.
- Neue Übung **Seitbeugen** im Katalog (`/uebung`).
- `/loeschen` löscht auch Einladungen, die für die Person waren.

Neue Datenbank-Migrationen: `066_konto_loeschen.sql`, `067_satz_ohne_gewicht.sql`, `068_links_rechts_und_wertung.sql` (`npm run db:migrate`).

### Geändert
- Unbeantwortete Instagram-Kommentare werden vollständig gezählt (bisher höchstens 50); gezeigt werden weiter die neuesten.
- Willkommenstexte nach dem Freischalten: „Antwortvorschläge“ statt „KI-Antworten“, kein Trainingsplan mehr im Chat-Shop.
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

[1.0.3]: https://github.com/echtebalance/disziplin-orbiter/releases/tag/v1.0.3
[1.0.2]: https://github.com/echtebalance/disziplin-orbiter/releases/tag/v1.0.2
[1.0.1]: https://github.com/echtebalance/disziplin-orbiter/releases/tag/v1.0.1
[1.0.0]: https://github.com/echtebalance/disziplin-orbiter/releases/tag/v1.0.0
[0.1.0]: https://github.com/echtebalance/disziplin-orbiter/commit/6a48fed
