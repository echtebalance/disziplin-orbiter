# BΛLΛNCΣ - Orbiter

![BODY · GAME · HUSTLE · MIND](docs/banner.gif)

**Telegram-Bot für Disziplin: Habits, Training und Instagram.**
Von [echte BΛLΛNCΣ](https://echtebalance.at) · [Instagram](https://instagram.com/echte_balance) · *Body · Game · Hustle · Mind*

[Deutsch](#deutsch) · [English](#english) · [📋 Changelog](CHANGELOG.md) · [💜 Unterstützen / Support](https://paypal.me/counting)

---

## Deutsch

Der Orbiter ist ein Telegram-Bot, der dir hilft, jeden Tag dranzubleiben. Er läuft bei uns auf einem Raspberry Pi und ist hier offen einsehbar, damit jeder nachprüfen kann, was er tut und was er speichert.

### Funktionen

| Bereich | Was der Orbiter macht | Befehle |
|---|---|---|
| **Habits** | Tägliche Aufgaben abhaken, Zeiten eintragen, Ziele je Aufgabe, Erinnerungen zur Uhrzeit | `/hustle` `/log` `/habit` `/time` `/reset` |
| **Termine** | Termine eintragen, Erinnerung davor, Tages- und Wochenberichte | `/termin` `/termine` `/erinnerung` |
| **Urlaub & freie Tage** | Pausen, die die Quote nicht drücken | `/urlaub` `/frei` |
| **Training** | Geführte Einheit Übung für Übung, letzte Werte und Bestwerte, Supersätze, Kraftsätze, Übungen mit Erklärung | `/training` `/verlauf` `/uebung` `/add` |
| **Trainingsplan** | Pläne im Zyklus (z. B. 3 Tage Training, 1 Pause), Vorgaben je Übung, Import als `.txt` | `/plan` `/modus` |
| **Gewicht & Statistik** | Körpergewicht, Wochen- und Monatsquote, Wochenbericht | `/gewicht` `/stats` `/stunden` |
| **Instagram-Export** | Instagram-Datenexport hochladen: wer dir nicht zurückfolgt, Entfolgen-Liste mit Tageslimit und Pausen, Unfollower, neue Follower, geschützte Accounts, Listen als CSV | `/insta` `/nichtfolger` `/entfolgen` `/unfollower` `/neuefollower` `/igexport` |
| **Instagram-Tracker** *(Extra)* | Über die offizielle Meta-API: aktive Kommentierer, neue Leute, offene Kommentare, wen du vergessen hast | `/status` `/neu` `/unbeantwortet` `/vergessen` |
| **KI-Antwortvorschläge** *(Extra)* | Fünf Antworten auf offene Kommentare, mit eigenem Gratis-Schlüssel (GroqCloud oder Google Gemini) | `/ki` `/antworten` |

Dein Konto aktivierst du nach `/start` selbst mit einem Knopf. Extras werden einzeln vom Admin freigeschaltet (`/freischaltung`, Admin: `/anfragen`).

### Datenschutz und Meta

- **Nur offizielle Meta-API**, nur das eigene Konto wird gelesen. Kein Scraping, kein automatisches Liken, Folgen oder Kommentieren.
- **Sparsam:** wenige Anfragen pro Tag, die Auslastung laut Meta zeigt `/apicalls`.
- **Verschlüsselt:** Meta-Tokens und KI-Schlüssel werden mit AES-256-GCM gespeichert (`packages/core/src/crypto.ts`). Nachrichten mit Tokens löscht der Bot sofort aus dem Chat.
- **Löschen:** `/loeschen` entfernt das Konto mit allen Daten. Was gespeichert wird, zeigt `/datenschutz`.

### Technik

- Node.js ≥ 22.18 mit TypeScript ohne Build-Schritt (Type Stripping), [grammY](https://grammy.dev), PostgreSQL
- npm-Workspaces: `apps/bot` (Bot) und `packages/*` (core, db, instagram, planner, training, website)
- Tests mit `node --test`. Die Datenbank-Tests laufen gegen eine lokale Datenbank, jeder in einer Transaktion, die zurückgerollt wird; ohne Datenbank werden sie übersprungen.

### Was nicht in diesem Repo ist

Zu echte BΛLΛNCΣ gehören auch eine Webseite, ein Chat und das Spiel Zwielande. Ihr Code ist nicht öffentlich. `packages/website` enthält dafür nur Platzhalter, damit der Bot ohne sie läuft. Ausgeschaltet sind darum: Anmelden auf der Webseite per Telegram, Zugangscodes, Postfach, News und Rundschreiben (`/news`, `/rundschreiben`) sowie Anmeldungen per E-Mail. Alles andere oben funktioniert.

### Selbst betreiben

1. PostgreSQL einrichten (Windows: [docs/postgres-windows.md](docs/postgres-windows.md)).
2. Bot bei [@BotFather](https://t.me/BotFather) anlegen.
3. `.env.example` nach `.env` kopieren und ausfüllen (Datenbank, Bot-Token, deine Telegram-ID, Schlüssel für die Verschlüsselung).
4. Installieren, Datenbank anlegen, starten:
   ```bash
   npm install
   npm run db:migrate
   npm run bot:dev
   ```
5. Prüfen: `npm run typecheck` und `npm test`.

Für einen Raspberry Pi gibt es `scripts/deploy-pi.sh` und systemd-Dateien in `scripts/pi/` (Platzhalter `PI_USER` ersetzen).

Die Texte im Bot (`apps/bot/src/texts.ts`) sind auf echte BΛLΛNCΣ zugeschnitten. Für einen eigenen Bot dort Namen und Texte anpassen.

### Mehr von echte BΛLΛNCΣ

- **[echtebalance.at](https://echtebalance.at)** ist die Homepage zum Orbiter, mit Chat, Habit-Kalender und Trainingsplänen.
- **[Zwielande](https://echtebalance.at/zwielande)** ist unser kostenloses Rollenspiel im Browser, auf Deutsch und ganz ohne Download. Für den Einstieg gibt es [Anfängertipps](https://echtebalance.at/zwielande/anfaenger).

### Unterstützen

Der Orbiter ist kostenlos und ohne Werbung. Wenn er dir hilft, freuen wir uns über eine Spende, damit Server und Weiterentwicklung laufen können:

**[💜 Jetzt unterstützen (PayPal)](https://paypal.me/counting)**

Im Bot geht das auch mit `/unterstuetzen`.

### Lizenz

Der Code steht unter der **GNU AGPL-3.0** (siehe `LICENSE`). Wer den Bot verändert und als Dienst für andere betreibt, muss den geänderten Quellcode ebenfalls offenlegen.

Name, Logo und Bilder von **echte BΛLΛNCΣ** und **BΛLΛNCΣ - Orbiter** sind nicht Teil der Lizenz und dürfen ohne Erlaubnis nicht verwendet werden.

---

## English

Orbiter is a Telegram bot that helps you stay disciplined every day. We run it on a Raspberry Pi and publish the code so anyone can check what it does and what it stores. The bot itself speaks German.

### Features

| Area | What Orbiter does | Commands |
|---|---|---|
| **Habits** | Check off daily tasks, log time, goals per task, reminders at a set time | `/hustle` `/log` `/habit` `/time` |
| **Appointments** | Add appointments, reminders before, daily and weekly reports | `/termin` `/termine` `/erinnerung` |
| **Holidays & days off** | Breaks that don't lower your score | `/urlaub` `/frei` |
| **Training** | Guided session exercise by exercise, last and best values, supersets, power sets, exercises explained | `/training` `/verlauf` `/uebung` `/add` |
| **Training plan** | Cycle-based plans (e.g. 3 days on, 1 off), targets per exercise, `.txt` import | `/plan` `/modus` |
| **Weight & stats** | Body weight, weekly and monthly score, weekly report | `/gewicht` `/stats` |
| **Instagram export** | Upload your Instagram data export: who doesn't follow back, unfollow list with daily limit and pauses, unfollowers, new followers, protected accounts, CSV lists | `/insta` `/entfolgen` `/neuefollower` |
| **Instagram tracker** *(extra)* | Via the official Meta API: active commenters, new people, open comments | `/status` `/neu` `/unbeantwortet` |
| **AI reply suggestions** *(extra)* | Five replies to open comments, using your own free key (GroqCloud or Google Gemini) | `/ki` `/antworten` |

### Privacy and Meta

- **Official Meta API only**, reading only your own account. No scraping, no automated liking, following or commenting.
- **Encrypted:** Meta tokens and AI keys are stored with AES-256-GCM. Messages containing tokens are deleted from the chat right away.
- `/loeschen` deletes the account and all data.

### Running it yourself

Requires Node.js ≥ 22.18 and PostgreSQL. The website and chat of echte BΛLΛNCΣ are not part of this repo; `packages/website` only holds placeholders, so website login, access codes, inbox, news and broadcasts are switched off.

Copy `.env.example` to `.env`, fill it in, then run `npm install`, `npm run db:migrate` and `npm run bot:dev`. Check with `npm run typecheck` and `npm test`.

### More from echte BΛLΛNCΣ

- **[echtebalance.at](https://echtebalance.at)** is the website behind Orbiter, with a chat, a habit calendar and workout plans.
- **[Zwielande](https://echtebalance.at/zwielande)** is our free browser role-playing game. No download needed, currently in German only.

### Support

Orbiter is free and has no ads. If it helps you, a donation keeps the server and development going:

**[💜 Support Orbiter (PayPal)](https://paypal.me/counting)**

### License

Code: **GNU AGPL-3.0** (see `LICENSE`). If you modify the bot and run it as a service for others, you must publish your modified source code too.

The names, logo and images of **echte BΛLΛNCΣ** and **BΛLΛNCΣ - Orbiter** are not covered by the license and may not be used without permission.
