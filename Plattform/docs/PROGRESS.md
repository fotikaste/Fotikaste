# Fortschritt

Ehrlich geführt: «erledigt» heisst umgesetzt **und** geprüft. Neueste Einträge oben.

## 2026-12-01 – Fotokarte verständlicher: wo erscheint was, Startbildschirm-Vorschau (nur lokal, nicht veröffentlicht)
- Rückmeldung Inhaber nach Test: Kunden wussten nicht, wofür die Angaben verwendet werden; «Anderer Anlass» stand dann so auf dem Startbildschirm.
- «Anlass» heisst jetzt «Überschrift» und ist frei eingebbar (Vorschläge: Hochzeit, Geburtstag, Firmenanlass, Party, Weihnachtsfeier, Jubiläum, Silvester); passt die Eingabe zu einem Vorschlag, werden Rahmen/Farben vorgeschlagen. «Anderer Anlass» entfernt.
- Formular in Blöcken (Startbildschirm · Text auf Bildschirm und Fotos · Rahmen · Logo), jedes Feld mit Marke «Startbildschirm» / «Jedes Foto» und kurzer Erklärung; Zusammenfassung zeigt Startbildschirm und gedrucktes Foto nebeneinander mit dem eigenen Text.
- `tools/startbildschirm.mjs`: fotografiert den echten Startbildschirm der Fotobox in jeder Farbe (`public/karten/start-*.jpg`), Farbwahl per Bild.
- Geprüft: Vitest 136/136, Playwright 74/74 (einmal zufällig 1 Fehler wegen lokal belegtem Zufallsdatum, ohne Bezug zur Änderung), Fotobox-Verknüpfungstests ok.

## 2026-12-01 – Fotokarte schon in der Anfrage, Firmenlogo (veröffentlicht 01.12.)
- Migration `0010_anfrage_karte_logo.sql`: Karte und Logo-Angaben bei der Anfrage (bookings), Logo-Position/-Art beim Event.
- Anfrageformular: neuer Schritt «5. Ihre Fotokarte» (Anlass und Zeile 1 Pflicht, Rahmen/Farben vorausgewählt), optional Logo (PNG/JPG ≤ 2 MB, an den Bytes geprüft), Position (oben/unten · links/Mitte/rechts) und «Logo und Text» / «Nur Logo»; Vorschau mit Logo. Gemeinsamer Baustein `src/lib/fotokarte.ts` für Anfrage und Kundenkonto.
- Logo privat in R2 (`logos/<buchung>`), mit Speicherreservierung; Admin sieht Karte und Logo schon in der Anfrage; Bestätigen übernimmt alles ins Event. Nächtliche Wartung löscht Logos nach Storno/Ablehnung, Ablauf der Galerie oder nie bestätigter Anfrage.
- Geräte-API: Logo pro Event (`/events/<id>/logo`, Prüfsumme in der Liste). Fotobox lädt, prüft und speichert es; druckt es im Foto an der gewählten Stelle (mind. ca. 6 mm vom Rand).
- Kostenlos (kein Zusatzaufwand, wenige KB pro Logo).
- Geprüft: Vitest 136/136, Playwright 74/74 (inkl. Logo-Upload und Barrierefreiheit), Fotobox 145/145; lokal Ende-zu-Ende: Anfrage mit Logo → Admin sieht Karte und Logo → bestätigen → Fotobox «Starten» → gedruckte Karte mit Logo unten links und Text.

## 2026-12-01 – Fotokarte: Kunde gestaltet, Fotobox startet per Knopfdruck (nur lokal, nicht veröffentlicht)
- Migration `0009_fotokarte.sql`: Event bekommt Anlass, Zeile 1/2, Zeile 2 aus, Rahmen, Farben, Version, wer/wann geändert.
- `tools/kartenvorschau.py` erzeugt aus der Fotobox-Software `src/data/karte-optionen.json` und 27 Vorschaubilder (`public/karten/`); ein Fotobox-Test prüft, dass die Listen übereinstimmen.
- Kundenkonto: Formular «Ihre Fotokarte» (Anlass schlägt Rahmen/Farben vor), änderbar bis 2 Tage vor dem Event und solange die Fotobox nicht gestartet hat; danach nur noch Anzeige. Bestätigungsmail weist darauf hin.
- Admin: Fotokarte im Event ansehen und jederzeit ändern (Stand «vom Kunden» / «durch uns»).
- Geräte-API: `GET /events` (kommende Events mit fertiger Karte), `POST /events/<id>/start` (aktiv, vorheriges abgeschlossen).
- Fotobox: Liste «Events von der Webseite» (gespeichert, auch offline), «Starten» legt die Veranstaltung mit allen Angaben an und aktiviert sie; Start wird gemeldet bzw. nachgeholt; «Neue Angaben übernehmen», wenn der Kunde danach noch ändert.
- Geprüft: Vitest 134/134, Playwright 74/74, Fotobox 142/142; lokal Ende-zu-Ende: Kunde wählt Hochzeit/Blütenranke → Fotobox «Starten» → Veranstaltung «Hochzeit · Anna & Tom», Rahmen Blütenranke, Ordner mit Auftragsnummer; Event auf der Webseite aktiv.

## 2026-11-30 – Event entsteht beim Bestätigen (veröffentlicht 30.11.)
- «Anfrage bestätigen» legt im selben atomaren `batch()` das Galerie-Event an (Status «geplant», Name = Firma oder Kontaktname, Eventtag, Löschdatum). Genau eine aktive Fotobox → gleich zugewiesen; sonst Auswahl direkt in der Buchung.
- Buchungsseite zeigt das Event mit Knopf «Aktivieren (Uploads an)». Aktivieren schliesst ein bisher aktives Event derselben Fotobox ab (statt Fehlermeldung); offline entstandene Fotos dürfen dort weiter ankommen.
- Termin verschieben zieht ein geplantes Event mit; Storno entfernt ein geplantes Event ohne Fotos.
- Geprüft: Vitest 132/132, Playwright 74/74, Build ok; lokal im Admin: bestätigen → Event «geplant» → Fotobox zuweisen → Aktivieren → vorheriges Event «abgeschlossen».

## 2026-11-30 – Kundenkonto: alle Fotos, mit und ohne Rahmen (veröffentlicht 30.11., Pi umgestellt)
- Migration `0008_foto_art.sql`: Spalte `photos.art` (`karte` | `foto`). Pro Fotobox-Sitzung zwei Bilder: Postkarte (Gäste-Link, Hash des Tokens) und Foto ohne Rahmen (Hash von Token + `:foto`).
- `/api/device/v1/config` liefert zusätzlich `auftragsnummer` (Nummer der Buchung des aktiven Events) → die Fotobox benennt ihren Event-Ordner damit.
- Gäste-Seite `/f/<token>` zeigt beide Bilder (`/bild`, `/foto`); Kundenkonto zeigt «Postkarten» und «Fotos ohne Rahmen» getrennt.
- Geprüft: Vitest 131/131, Playwright 74/74, `npm run build` ok; lokal Ende-zu-Ende mit Laptop-Fotobox (simulierte Kamera) → lokale Plattform → Kundenkonto per Magic Link (Mail im Testmodus) → beide Bilder sichtbar.
- **Nicht** online: Push/Deploy und Umstellung des Pi nur nach Freigabe des Inhabers.

## 2026-11-29 – Go-live: Webseite öffentlich
- `MAIL_TEST_MODE=false` online (Kunden erhalten ihre Mails); lokal und in den Browser-Tests bleibt der Testmodus fest an.
- Indexierbar: Start, Fotobox, Preise, FAQ, Kontakt, Impressum, Datenschutz, AGB (Sitemap 8 Seiten). Unfertig und nicht verlinkt (erreichbar, noindex): Galerie, Über uns, Anlass- und Regionsseiten; Anlass-Karten führen zur Anfrage. Leere Produktangaben ausgeblendet; Fusszeile ohne Entwicklungshinweis.
- Bauzaun abgebaut: Access-Anwendung schützt nur noch `fotikaste.ch/admin` und `fotikaste.ch/api/admin` (vom Inhaber geändert).
- Von aussen geprüft (curl): öffentliche Seiten 200, `robots` = index, `/admin` und `/api/admin/*` (auch POST) → Access-Anmeldung, `/api/verfuegbarkeit` 404.
- Roter Lauf #20/#21 (Browser-Test erwartete Testmodus, GitHub hat keine `.dev.vars`) → Testmodus im Teststart festgelegt; ohne `.dev.vars` lokal 74/74 grün; Lauf danach grün und veröffentlicht.
- Google Search Console (Sitemap erfolgreich) und Bing Webmaster Tools eingerichtet.
- Offen: echte Inhalte für die unfertigen Seiten, Produktangaben im Admin.
- Testdaten online gelöscht (auf Wunsch des Inhabers): 2 abgelehnte Testanfragen samt Positionen/Verlauf, Testkunde, 7 Testmails; Admin-Protokoll bleibt. Nummerierung zählt pro Jahr → nächste Anfrage wieder FK-2026-0001.

## 2026-11-29 – Kontaktdaten: Weiterleitung statt privater Adresse
- Telefonnummer nicht mehr veröffentlicht (keine Pflicht nach UWG; Entscheid Inhaber).
- Öffentliche Adresse und Reply-To jetzt `info@fotikaste.ch`: Cloudflare Email Routing leitet an das Postfach des Inhabers weiter (MX/SPF auf fotikaste.ch; Resend nutzt weiter `send.fotikaste.ch`).
- Online veröffentlicht (Cloudflare 2026-11-29 09:02 UTC); Testmail an info@ laut Inhaber angekommen. Build + 126 Vitest grün; Playwright nicht erneut gelaufen.

## 2026-11-27 – Nur noch Anfragen (ADR-035), Rechtstexte ohne Entwurfsvermerk (ADR-036)
- Wunsch der Partner: keine Direktbuchung, keine öffentliche Verfügbarkeit. Neues Formular `/anfrage` mit Richtpreis; `/buchen` und `/verfuegbarkeit` leiten um.
- Anfrage belegt nichts und verrät nichts (gleiche Antwort für freie und belegte Termine). Admin: «Termin prüfen» (belegt/frei, weitere vorgemerkte Anfragen), Kalender zeigt Vormerkungen.
- Bestätigen belegt die Tage atomar; zweite Bestätigung für denselben Tag → 409 «belegt», Anfrage bleibt offen.
- Mails: Eingangsbestätigung ohne Verfügbarkeitsangabe, Inhaber-Mail mit Hinweis und Link; Antworten der Kunden gehen an die Kontaktadresse (Reply-To).
- Online abgenommen (2026-11-28): Testanfrage FK-2026-0002 im Browser des Inhabers → Status Anfrage, kein Tag belegt, 2 Mails zugestellt; im Admin abgelehnt → Absage-Mail versendet.
- AGB Ziffer 2 (Vertrag erst mit Bestätigung, Richtpreis), Version 2026-11-27; FAQ per Migration 0007 angepasst. Kostenansätze sind bereits im Admin unter Einstellungen → Finanzen änderbar.

## 2026-11-27 – Phase 7: Einrichtung online (hinter Bauzaun)
- GitHub-Repository `fotikaste/Fotikaste` (privat); CI grün, erste Veröffentlichung über die Umgebung `produktion` erfolgreich.
- Cloudflare: Domain fotikaste.ch, D1 (Migrationen, 3190 PLZ, Inhaber als Admin), R2 (EU), Access als Bauzaun für die ganze Domain (Einmal-PIN), Turnstile-Schlüssel.
- Resend: Domain bestätigt (EU), Sende-Schlüssel und Testempfänger als Secrets, Testmodus an.
- Abnahme online: Testbuchung FK-2026-0001 im Browser des Inhabers (Turnstile ok; im automatisierten Browser abgelehnt, Fehler 600010 – erwartet). Kurzfristig → korrekt als Anfrage. Erste Mails mit Resend 422 abgelehnt (Zeilenumbruch im Testempfänger) → behoben, Versand robuster, Fehlergrund wird gespeichert. Danach alle 4 Mails von Resend zugestellt und vom Inhaber im Bluewin-Postfach bestätigt; Testanfrage abgelehnt (Tag wieder frei).
- Impressum/Kontakt mit Inhaberangaben; Datenschutz ohne offene Stellen (DPF-Liste geprüft: Cloudflare und GitHub Swiss-U.S. DPF aktiv, Resend nur EU/UK → Standardvertragsklauseln laut DPA). Fachprüfung der Rechtstexte offen.
- Behoben: Mails aus dem Admin warteten bis zum nächtlichen Cron → werden jetzt sofort gesendet. Storno-Texte überall einheitlich (ohne Option 50 %/100 %).
- «Webseite aktualisieren»: GitHub-Token (nur Actions des Repositorys, bis 26.11.2027). Online ausgelöst: GitHub-Ablauf startet und wartet auf Freigabe `produktion`.
- AGB: Entscheide des Inhabers eingetragen. Offen: Impressum-Daten, Datenschutz (USA-Grundlage, Datum), Fachprüfung, Go-live.

## 2026-11-26 – Phase 7 lokal abgeschlossen (Veröffentlichung vorbereitet, nichts veröffentlicht)
- Entscheide: Name «Fotikaste» bleibt (ADR-033), privates GitHub-Repository (ADR-034).
- Sicherheit/Datenschutz: npm audit 0, strengere CSP, Anmeldelinks nach Versand entfernt, Aufräumen per Cron, DSG-Auskunft und Anonymisierung.
- Rechtstexte als ENTWURF mit «noch offen»-Stellen; GitHub-Abläufe (Tests/Veröffentlichung, Webseite, Sicherung); Wiederherstellung lokal geprüft (33 Tabellen).
- Tests: 124 Vitest, 76 Playwright grün. GitHub-Abläufe ungetestet (noch kein Repository) → `PHASE7_BERICHT.md`, Anleitung `DEPLOYMENT.md`.

## 2026-11-26 – Phase 6 umgesetzt (Zahlung persönlich, Wirtschaftlichkeit)
- Entscheid Inhaber (ADR-032): keine Zahlungsfunktion, keine Rechnungen/Bankdaten/Erinnerungen; Zahlungsplan entfernt (Migration 0006).
- Neu: Zahlungseingang und Aufwand im Buchungsdetail, /admin/finanzen mit Jahresrechnung, pro Buchung, Ausgaben, Anschaffungen (Abschreibung),
  Fixkosten, Break-even, CSV für Treuhand; Kosten-Ansätze in Einstellungen (km- und Stundenansatz offen) → `PHASE6_BERICHT.md`.
- Tests: 120 Vitest, 76 Playwright grün.

## 2026-11-26 – Phase 5 umgesetzt (Fotobox-Integration, nur Laptop)
- Plattform: Geräte + Token, Events (ein aktives pro Gerät), Geräte-API mit Prüfsumme und Speicherreservierung, privater Bucket (lokal simuliert),
  Gäste-Link /f/, Veranstalter-Fotos im Kundenkonto, Admin Geräte/Events, täglicher Cron (Löschung nach 30 Tagen) → `PHASE5_BERICHT.md`, ADR-031.
- Fotobox: `PlattformGalerie` zusätzlich zu Simulation/R2, Betriebsseite «Fotikaste-Plattform». Echter Durchlauf Laptop → lokale Plattform ok.
- Tests: 109 Vitest, 76 Playwright, 125 Fotobox grün. **Pi nicht verändert** (Freigabe offen, sinnvoll ab Phase 7).

## 2026-11-26 – Phase 4 umgesetzt (Administration)
- Admin mit Übersicht, Buchungen (Detail, Storno, Termin ändern, Positionen, Zahlung, Kontakt, Notizen), Kalender (Sperren), Kunden, Preise
  (Pakete, Konditionen, Liefergebiete), Inhalte (FAQ mit Platzhaltern, Leistungen, technische Angaben), Einstellungen → `PHASE4_BERICHT.md`.
- Entscheid ADR-030: Inhalte in D1, Webseite bleibt statisch, Knopf «Webseite aktualisieren» (lokal geprüft: 4 s; online ab Phase 7).
- Tests: 96 Vitest, 74 Playwright grün. Fotobox-Software unverändert.

## 2026-11-26 – Phase 3 umgesetzt (Buchung)
- Migration 0002: Pakete, Liefergebiete, PLZ-Tabelle, Ressourcen, Kunden, Buchungen mit Positions-Snapshot, Zahlungsplan, allocation_days (UNIQUE),
  Magic Links, Sitzungen, Outbox. Serverseitige Preise, Hold 15 Min., Direktbuchung + Anfrage-Weg, Admin bestätigen/ablehnen,
  Kundenportal mit Magic Link, Seiten /buchen, /verfuegbarkeit (Kalender), /konto → `PHASE3_BERICHT.md`, `BUCHUNG.md`.
- Tests: 77 Vitest (inkl. 50 gleichzeitige Reservierungen → genau 1), 70 Playwright grün (Desktop + Handy, zweimal hintereinander). Fotobox-Software unverändert.
- Nachtrag: amtliches PLZ-Verzeichnis (swisstopo, mit Freigabe heruntergeladen) als Migration 0003 – 3190 PLZ. Tests danach: 79 Vitest, 70 Playwright grün.
- Offen: Mails nur im Testmodus; Quellenangabe swisstopo im Impressum (Phase 7).

## 2026-11-26 – Preise festgelegt und auf der Webseite
- Essential 290 (ohne Drucker) · Premium 450 (300 Abzüge) · Signature 590 (600 Abzüge) · Zusatztag 45 · Fahrt 50 bis 20 km ab 8370 Sirnach, +1.20/km
  (Lieferung und Abholung zusammen) · nicht stornierbar, Option «stornierbar» +20 (bis 28 Tage) · keine Onlinezahlung → `PREISE.md`.
- Preisseite mit Zusatzleistungen und Angebots-JSON-LD (Preise = sichtbare Preise, per Test geprüft). Tests: 37 Vitest, 58 Playwright grün.
- Bestätigt: km zählen als einfache Strecke ab Sirnach.

## 2026-11-26 – Phase 2 umgesetzt (Datenbank und Sicherheit)
- Worker für `/api/*` und `/admin`, D1-Migration 0001, Access-JWT-Prüfung (WebCrypto, kein Zusatzpaket), Rollen, Protokoll, Verbrauchszähler,
  Warnstufen 50/75/90 %, Sperre ab 90 %, atomare Speicherreservierung, Anfragebegrenzung, Turnstile, Admin-Seite → `PHASE2_BERICHT.md`.
- Tests: 37 Vitest (inkl. 20 gleichzeitige Uploads → genau 9 erlaubt), 56 Playwright grün. Fotobox-Software unverändert.
- Entscheide: nur lokal; Google-Login mit 2FA; nur Inhaber; bestehendes Cloudflare-Konto (wird nur für Fotikaste genutzt).

## 2026-11-25 – Eigene Bilder des Benutzers eingebaut
- Canva-Bilder entfernt, 9 gelieferte Visualisierungen optimiert (WebP bis Originalbreite, nie hochskaliert; JPEG-Rückfall ≤ 1200 px) und eingebaut.
- Gekennzeichnet als «Visualisierung (KI-generiert)». Tests: 13 Unit, 48 Browser grün. Lighthouse: Start/Fotobox/Preise 94–100, LCP ≤ 2.0 s, CLS 0.

## 2026-11-25 – Design freigegeben, KI-Symbolbilder eingebaut
- Design vom Benutzer freigegeben → Phase 0–1 nach `main` übernommen.
- 6 Bilder mit Canva generiert (Vorgaben: keine Fotobox, keine erkennbaren Kunden, Farbpalette). Canva lieferte die Originale nur über ein
  automatisch erzeugtes Layout; Bilder daraus in hoher Auflösung exportiert, ausgeschnitten und begradigt. 1 Bild (Hochzeitstafel) fehlte im Export und wird nicht verwendet.
- 5 Bilder als WebP 480–1600 px + JPEG-Rückfall (zusammen 2 MB, pro Seite geladen deutlich weniger), alle als «Symbolbild (KI-generiert)» gekennzeichnet.
- Einsatz: Postkarten im Hero, «Das Erlebnis», Anlasskarten, Anlassseiten. Beispielgalerie und Produktfotos bleiben bewusst Platzhalter.
- Tests: 13 Unit, 48 Browser grün. Lighthouse: Start 99–100 überall; /fotobox und /hochzeit Desktop Performance 90, LCP 2.0 s (Ziel ≤ 2.5 s); /hochzeit SEO 69 = gewollt (noindex).
- In deinem Canva-Konto liegen dadurch 6 generierte Bilder und eine Hilfspräsentation «DAHb8ziOJCA» (kann gelöscht werden).

## 2026-11-25 – Phase 1 umgesetzt (Branch `plattform/entwicklung`)
- Entscheide E1–E6 umgesetzt (Cloudflare CHF 0, Astro, Design C+A, Originale lokal, E5 offen → nichts gelöscht, Node 24).
- Node.js 24.22.3 per winget installiert (Zustimmung vorhanden), Kompatibilität mit Astro 7.4 / Wrangler 4 / Vitest 5 geprüft.
- Bildtest mit 4 echten Canon-Fotos: 2400 px / q85 ≈ 0.39 MB (−94 %), PSNR ≥ 40 dB, SSIM ≥ 0.995, EXIF entfernt → `IMAGES.md`.
- `COST_CONTROL.md` (verhinderbar vs. nur reduzierbar, Speicherreservierung), `CLOUDFLARE_SICHERHEIT.md` (Schritt-für-Schritt, ohne Löschungen).
- Astro-Webseite mit Designsystem, Startseite, 17 Seiten, SEO-/KI-Fundament. Tests: 13 Unit, 46 Browser, Lighthouse 99–100 in allen Kategorien → `PHASE1_BERICHT.md`.
- Fotobox-Software unverändert, 116 Tests grün.
- **Nicht** gemacht: Veröffentlichung, Konten, Domain, Löschungen in Cloudflare, Merge nach `main`.

## 2026-11-25 – Phase 0, Version 2
Cloudflare-Architektur, D1-Modell, R2-Migrationsplan, Markenprüfung, Wettbewerbsanalyse, drei Designkonzepte.

## 2026-11-25 – Phase 0, Version 1 (auf `main`)
Erste Analyse (Vercel/Supabase, überholt).

## Nächster Schritt
Deine Schritte A–H in `DEPLOYMENT.md` (GitHub, Cloudflare, Domain, Access, Turnstile, Resend), Inhaberdaten und offene Punkte der Rechtstexte, Fachprüfung, dann Go-Live und Pi-Umstellung.
