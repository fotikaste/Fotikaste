# Fotikaste – Technischer Überblick

Stand 29.11.2026 · Tim Jones · Online-Fassung: https://claude.ai/artifact/U85VQp6yQdBgp86mTBZbUk

## Zweck und Ausgangslage

Fotikaste vermietet eine selbst gebaute Fotobox (Raspberry Pi, Spiegelreflexkamera, Sofortdruck 10 × 15 cm) in der Ostschweiz und im Raum Zürich. Die Plattform unter fotikaste.ch ist seit dem 29.11.2026 öffentlich: Webseite, Anfrageformular mit Richtpreis, Kundenkonto, private Foto-Galerien und ein Admin für den Betrieb.

Die Software wurde in sieben Phasen zusammen mit einem KI-Assistenten (Claude Code) gebaut. Ich bin Anfänger: Der Code stammt vom Assistenten, die Entscheide (Preise, Ablauf, Rechtliches, Freigaben) habe ich getroffen. Dieses Dokument soll einer Fachperson zeigen, wie vorgegangen wurde, damit sie beurteilen kann, was sie gleich oder anders machen würde.

| Rahmenbedingung | Festlegung |
| --- | --- |
| Laufende Kosten | CHF 0 pro Monat, nur Gratisstufen (Domain jährlich separat) |
| Zahlungen | Keine Onlinezahlung, keine Rechnungen, keine Bankdaten in der Plattform |
| Buchung | Nur Anfragen, keine öffentliche Verfügbarkeit; erst die Bestätigung im Admin belegt den Termin |
| Fotobox | Muss ohne Internet voll funktionieren; Cloud ist nur Zusatz (Galerie) |
| Sprache und Recht | Deutsch (de-CH), Schweizer Datenschutzgesetz (DSG), Daten möglichst in der EU |
| Code | Privates GitHub-Repository, Ordner `Plattform/` (Webseite) und `System/` (Fotobox-Software) |

## Architektur auf einen Blick

![Architektur: Ein Worker bei Cloudflare verbindet Webseite, Admin und Fotobox](bilder/architektur.png)

Die öffentlichen Seiten sind fertige HTML-Dateien; nur Formulare, Admin, Gäste-Links und die Fotobox sprechen mit dem Worker. Der Worker allein greift auf Datenbank und Fotospeicher zu, Mails gehen über Resend, und veröffentlicht wird nur über GitHub.

## Vorgehen Schritt für Schritt

Gebaut wurde vom 25. bis 29.11.2026 in Phasen. Jede Phase endete mit grünen Tests, einem Bericht in `docs/` und einem Commit. Veröffentlicht wurde erst in Phase 7.

1. **Phase 0 – Analyse.** Anforderungen, Wettbewerb, Markenprüfung, drei Designvorschläge. Ein erster Plan mit Vercel und Supabase wurde verworfen, weil er nicht dauerhaft gratis ist. Ersatz: Cloudflare-Gratisstufen.
2. **Phase 1 – Webseite.** Statische Astro-Seiten mit Tailwind, eigenem Designsystem, lokalen Schriften, SEO-Grundlagen (Sitemap, robots.txt, strukturierte Daten). Platzhalterseiten bekommen `noindex`. Lighthouse 94–100.
3. **Phase 2 – Datenbank und Sicherheit.** Cloudflare Worker nur für `/api/*` und `/admin`, D1-Datenbank, Admin-Schutz über Cloudflare Access plus eigene Token-Prüfung, Rollen, Protokoll, Anfragebegrenzung, Turnstile, Verbrauchszähler mit Sperre ab 90 % der Gratisgrenzen.
4. **Phase 3 – Buchung.** Pakete, Liefergebiete (amtliches PLZ-Verzeichnis, 3190 PLZ), serverseitige Preisberechnung, Doppelbuchungsschutz, Kundenkonto per Magic Link, Mail-Ausgang (Outbox).
5. **Phase 4 – Administration.** Buchungen, Kalender mit Sperren, Kunden, Preise, Inhalte (FAQ, Produktangaben), Einstellungen. Inhalte liegen in D1; der Knopf «Webseite aktualisieren» baut die statische Seite neu.
6. **Phase 5 – Fotobox-Anbindung.** Geräte mit Token, Events, Upload der Web-Versionen durch den Worker in einen privaten R2-Speicher, Gäste-Link `/f/…`, Löschung nach 30 Tagen. Nur am Laptop getestet, der Pi ist noch nicht umgestellt.
7. **Phase 6 – Finanzen.** Keine Zahlungsfunktion. Erfasst werden von Hand: Zahlungseingang, Aufwand, Ausgaben, Anschaffungen, Fixkosten. Daraus: Wirtschaftlichkeit, Break-even, CSV für die Treuhand.
8. **Phase 7 – Veröffentlichung.** GitHub-Repository mit CI/CD, Domain fotikaste.ch, Cloudflare (D1, R2, Access, Turnstile), Resend für Mails. Zuerst alles hinter einem «Bauzaun» (Access für die ganze Domain) getestet, mit echten Testanfragen und Mails im Testmodus.
9. **Umbau auf «nur Anfragen» (27.11.).** Nach Gesprächen mit Partnern: keine Direktbuchung, kein öffentlicher Kalender. Eine Anfrage belegt nichts; erst die Bestätigung im Admin belegt die Tage.
10. **Go-live (29.11.).** Telefonnummer und private Mail von der Seite entfernt (Weiterleitung `info@fotikaste.ch`), Kundenmails eingeschaltet, Bauzaun auf `/admin` und `/api/admin` verkleinert, Testdaten gelöscht, Google Search Console und Bing eingerichtet.

## Wichtige technische Entscheide

Alle Entscheide stehen mit Begründung in `Plattform/docs/DECISIONS.md` (ADR-001 bis ADR-036). Die wichtigsten, mit der naheliegenden Alternative:

| Entscheid | Warum | Alternative, die verworfen wurde |
| --- | --- | --- |
| Cloudflare-Gratisstufen (Workers, D1, R2, Access, Turnstile) – ADR-009 | Dauerhaft CHF 0, alles bei einem Anbieter, EU-Speicherort für R2 | Vercel + Supabase (Gratisstufe pausiert, später kostenpflichtig) |
| Astro statt Next.js, Webseite rein statisch – ADR-010, ADR-030 | Schnell, gut für SEO, kein Server für öffentliche Seiten; Inhalte aus D1 werden beim Build eingelesen | Next.js mit serverseitigem Rendern |
| Worker getrennt von Astro, nur `/api/*`, `/admin`, `/f/*` – ADR-024 | Kleine Angriffsfläche, statische Seiten unabhängig vom Code | Eine Vollstack-App für alles |
| Admin-Seiten serverseitig im Worker als HTML erzeugt | Kein separates Frontend-Framework, wenig Abhängigkeiten | React-Admin (SPA) |
| Doppelbuchungsschutz über Tabelle `allocation_days` mit UNIQUE(resource, day, slot) + atomarem `batch()` – ADR-011 | D1 (SQLite) hat keine Ausschlussregeln wie Postgres; UNIQUE ist einfach und testbar (50 gleichzeitige Versuche → genau 1) | Postgres-Exclusion-Constraint, Sperren in der App |
| Admin-Login über Cloudflare Access + eigene JWT-Prüfung mit WebCrypto – ADR-012, ADR-025 | Kein eigenes Passwortsystem; doppelte Absicherung, falls Access falsch konfiguriert ist | Eigene Benutzerverwaltung mit Passwörtern |
| Kunden-Login per Magic Link (Einmal-Link per Mail) | Keine Passwörter zu speichern | Passwort-Konten |
| Mails nur über eine Outbox-Tabelle mit `dedupe_key` | Keine doppelten Mails bei Wiederholungen, Fehler nachvollziehbar, Testmodus zentral | Direkter Versand im Request |
| Nur Anfragen, keine öffentliche Verfügbarkeit – ADR-035 | Wunsch der Partner: persönlicher Kontakt, Flexibilität; die Antwort verrät nicht, ob ein Tag frei ist | Direktbuchung mit Kalender |
| Keine Onlinezahlung, keine Rechnungen – ADR-029, ADR-032 | Keine Zahlungsdaten = weniger Risiko; Zahlung persönlich | Stripe/TWINT-Anbindung |
| Fotobox lädt durch den Worker hoch, keine R2-Schlüssel auf dem Gerät – ADR-031 | Gerät braucht nur ein widerrufbares Token; Originale bleiben lokal | Vorsignierte Upload-URLs |
| Rechtstexte ohne Fachprüfung – ADR-036 | Entscheid des Inhabers (Kosten) | Prüfung durch eine Juristin |

## Sicherheit und Datenschutz

Der Admin ist doppelt geschützt, Geheimnisse liegen nie im Code, und jede öffentliche Schreib-Route ist begrenzt und gegen Bots geprüft.

- **Admin-Schutz.** Cloudflare Access schützt `fotikaste.ch/admin` und `fotikaste.ch/api/admin` (Einmal-PIN per Mail, nur die Adresse des Inhabers). Zusätzlich prüft der Worker das Access-JWT selbst (Signatur, Audience, Team-Domain) und jede Admin-Route verlangt ein Recht (`verlangeRecht`). Von aussen geprüft: `/admin` und `/api/admin/*` leiten ohne Anmeldung auf Access um, auch POST.
- **Geheimnisse.** Resend-Schlüssel, Turnstile-Secret, GitHub-Token und Testempfänger liegen nur als `wrangler secret` bei Cloudflare bzw. als GitHub-Secret. Lokal in `.dev.vars` (nicht in Git). In `wrangler.jsonc` stehen nur unkritische Werte.
- **Schreibende Routen.** Zentrale Herkunftsprüfung (Origin), Anfragebegrenzung pro IP (z. B. 10 Anfragen pro Stunde), Turnstile auf Anfrage und Login-Link, Grössenlimit für JSON.
- **Keine Datenbank-Zugriffsregeln (RLS) in D1.** Deshalb laufen alle Abfragen über zentrale Funktionen mit Rollen- bzw. Eigentümerprüfung, abgesichert durch Tests.
- **Preise nur serverseitig.** Der Browser bekommt nur den Richtpreis; Positionen werden als Snapshot gespeichert.
- **Mails.** Versand über Resend (EU-Region), Absender `buchung@fotikaste.ch` (eigene Subdomain `send.fotikaste.ch` mit SPF/DKIM), Antworten gehen an `info@fotikaste.ch`, eine Cloudflare-Weiterleitung ins Postfach des Inhabers. Magic Links werden nach dem Versand aus der Outbox gelöscht.
- **Kosten als Sicherheitsrisiko.** Verbrauchszähler für Mails und Speicher, Warnstufen 50/75/90 %, Sperre ab 90 % der Gratisgrenzen, atomare Speicherreservierung vor jedem Upload.
- **Datenschutz (DSG).** Datenschutzerklärung mit Bekanntgabe ins Ausland: Cloudflare und GitHub über das Swiss-U.S. Data Privacy Framework, Resend über Standardvertragsklauseln. Fotos privat, nur über unerratbare Links, Löschung nach 30 Tagen. KI-Training ist per robots.txt ausgeschlossen.

## Tests, Veröffentlichung und Betrieb

Jede Änderung läuft durch 130 Programm-Tests und 74 Browser-Tests; veröffentlicht wird nur von `main`, nach grünen Tests und nach meiner Freigabe.

| Bereich | Wie | Stand 29.11.2026 |
| --- | --- | --- |
| Programm-Tests | Vitest mit Cloudflare-Workers-Umgebung (echte lokale D1): Preise, Anfrage, Bestätigen, gleichzeitige Zugriffe, Rechte, Mailversand, Datenschutz | 130 grün |
| Browser-Tests | Playwright gegen `wrangler dev`, Desktop und Handy: alle Seiten, Anfrage A–Z mit Bestätigung im Admin, Barrierefreiheit (axe, WCAG 2.2 AA), Sicherheits-Header | 74 grün |
| Fotobox-Software | Python-unittest im Ordner `System/` | grün (zuletzt Phase 5) |
| CI/CD | GitHub Actions `plattform.yml`: Tests bei jedem Push; Deploy nur von `main` mit Freigabe der Umgebung «produktion»; wendet D1-Migrationen remote an, exportiert Inhalte, baut und deployt | aktiv |
| «Webseite aktualisieren» | Admin-Knopf löst `webseite.yml` per `workflow_dispatch` aus (Token nur für Actions dieses Repos, gültig bis 26.11.2027) | aktiv |
| Datenbank-Änderungen | Nur neue Migrationsdateien (`migrations/0001` bis `0007`), bestehende werden nie geändert | 7 Migrationen |
| Datensicherung | Wöchentlich `sicherung.yml`: D1-Export als privates GitHub-Artefakt (90 Tage), zusätzlich D1 Time Travel; Fotos nicht gesichert (Originale bleiben auf der Fotobox) | aktiv |
| Zeitplan im Worker | Täglicher Cron: ausstehende Mails, abgelaufene Daten, Fotos nach 30 Tagen löschen | aktiv |
| Suchmaschinen | Google Search Console (Domain, über Cloudflare bestätigt), Sitemap mit 8 Seiten «erfolgreich»; Bing importiert | eingerichtet |

Ablauf einer Änderung: lokal entwickeln auf Branch `plattform/entwicklung` → Tests lokal → Commit → `main` nachziehen → ich pushe → GitHub testet → ich gebe den Deploy frei.

## Wie der Code entstanden ist

Der Code wurde von einem KI-Assistenten (Claude Code von Anthropic, in der Desktop-App unter Windows) geschrieben, getestet und committet; ich habe Ziele vorgegeben, entschieden und alles nach aussen Wirksame selbst freigegeben.

- **Steuerung über Regeldateien im Repository.** `CLAUDE.md` legt verbindliche Regeln fest, z. B. Budget CHF 0, keine Geheimnisse im Code, Datenbankänderungen nur über neue Migrationen, Merge nach `main` nur mit grünen Tests, nichts erfinden, deutsche Commit-Nachrichten. Entscheide stehen als ADRs in `DECISIONS.md`, der Verlauf in `PROGRESS.md`.
- **Arbeitsweise pro Phase.** Plan → Umsetzung → Tests lokal → Bericht (was, warum, Risiken, Verständnisfragen) → Commit. Der Assistent führt Befehle selbst aus (Build, Tests, `wrangler`, Datenbankabfragen) und prüft Ergebnisse von aussen (z. B. mit `curl`).
- **Was ich selbst mache.** Passwörter und Schlüssel eingeben, Konten anlegen, `git push`, Deploy-Freigabe auf GitHub, Einstellungen in Cloudflare und Google. Löschungen und Veröffentlichungen nur nach meinem ausdrücklichen Ja.
- **Review.** Kein menschliches Code-Review Zeile für Zeile. Abgesichert wird über automatische Tests, die CI auf GitHub und Prüfungen am laufenden System.
- **Fehler.** Rote CI-Läufe werden analysiert und mit Ursache in `PROGRESS.md` festgehalten. Beispiele: ein unsichtbarer Zeilenumbruch in einem Secret führte zu Resend-Fehler 422; ein Browser-Test lief bei GitHub ohne die lokale Datei `.dev.vars` und erwartete den Mail-Testmodus.
- **Git.** 104 Commits seit 09.11.2026 (Fotobox-Software und Plattform). Entwicklung auf `plattform/entwicklung`, veröffentlicht wird `main`.

## Technische Eckdaten

Die Plattform ist bewusst klein gehalten: 3 Laufzeit-Abhängigkeiten, kein Framework und kein ORM im Worker, SQL direkt mit Prepared Statements.

| Thema | Stand 29.11.2026 |
| --- | --- |
| Sprachen | TypeScript (Worker, Webseite), SQL (D1/SQLite), Python (Fotobox-Software) |
| Laufzeit-Abhängigkeiten | `astro` 7.4 und zwei lokale Schriftpakete (`@fontsource`) |
| Entwicklungswerkzeuge | Node 24, TypeScript 6.0, Tailwind 4.3, Wrangler 4.168, Vitest 5.1, Playwright 1.65, axe-core, Lighthouse |
| Worker-Aufbau | Eigene Routen-Funktionen ohne Router-Bibliothek; Admin-Seiten als serverseitig erzeugtes HTML; Bindings für D1 und R2 |
| Codeumfang (Zeilen) | Worker ca. 3600, Webseite ca. 1300, Tests ca. 1850, Migrationen ca. 500 (ohne PLZ-Daten), Fotobox-Python ca. 3650 |
| Ordner | `src/` Webseite · `worker/routen`, `worker/admin`, `worker/lib` · `migrations/` · `tests/unit`, `tests/worker`, `tests/e2e` · `tools/` · `docs/` (33 Dokumente) |
| Konfiguration | `wrangler.jsonc`: Bindings, unkritische Variablen, Cron 03:15 UTC; Geheimnisse nur über `wrangler secret` |
| Lokal starten | `npm ci` · `npm run dev:worker` (lokale D1, Port 8788) · `npm test` · `npx playwright test` |

## Bekannte Schwächen und Fragen an die Fachperson

Die grössten Risiken sind fachlich, nicht technisch: ungeprüfte Rechtstexte, ein einziger Admin und eine noch nicht umgestellte Fotobox.

**Bekannte Schwächen**

- Rechtstexte (Impressum, Datenschutz, AGB) sind nicht juristisch geprüft.
- Nur ein Admin-Konto; fällt der Inhaber aus, kommt niemand in den Admin. Kein Notfallzugang dokumentiert.
- Abhängigkeit von einem Anbieter (Cloudflare) für Hosting, Datenbank, Speicher, Login und DNS.
- Fotos in R2 werden nicht gesichert (bewusst: Originale bleiben auf der Fotobox).
- Die Fotobox (Raspberry Pi) ist noch nicht an die Plattform angebunden.
- Der Code wurde fast vollständig von einer KI geschrieben und von mir nicht Zeile für Zeile verstanden; abgesichert ist er nur durch die Tests und Prüfungen von aussen.
- Einige Seiten (Galerie, Über uns, Anlass- und Regionsseiten) sind noch leer und vorerst nicht verlinkt.

**Fragen**

- [ ] Würdest du für diese Grösse auch auf Cloudflare (Workers, D1, R2) setzen, oder lieber ein klassisches Hosting?
- [ ] Reicht der Admin-Schutz (Access mit Einmal-PIN + JWT-Prüfung im Worker), oder würdest du z. B. einen Passkey/Hardware-Schlüssel verlangen?
- [ ] Ist der Doppelbuchungsschutz über eine UNIQUE-Tabelle aus deiner Sicht sauber?
- [ ] Was fehlt dir beim Betrieb: Überwachung, Fehlermeldungen, Wiederherstellung aus der Sicherung?
- [ ] Gibt es etwas, das du sofort anders lösen würdest?

Grundlagen im Repository: `Plattform/docs/DECISIONS.md` (Entscheide), `PROGRESS.md` (Verlauf), `DEPLOYMENT.md` (Einrichtung), `BUCHUNG.md` (Anfrageablauf), `GLOSSARY.md` (Begriffe), Phasenberichte `PHASE1_BERICHT.md` bis `PHASE6_BERICHT.md`.
