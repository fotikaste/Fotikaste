# Anfrage und Buchung – Technik und Bedienung

Stand: 2026-11-27 (ADR-035: nur noch Anfragen). Code: `worker/lib/buchung.ts`, `preis.ts`, `kunde.ts`, `mail.ts`, `worker/routen/oeffentlich.ts`, `worker/admin/buchungen.ts`.

## Ablauf
1. Kunde füllt `/anfrage` aus (Paket, Wunschtermin, Lieferung, Option, Kontakt) und sieht einen **unverbindlichen Richtpreis**.
2. `POST /api/anfrage` speichert eine Buchung mit Status `request`. **Es wird kein Tag belegt** und die Antwort ist für freie und belegte Termine gleich.
   Interne Hinweise (kurzfristig, ausserhalb Liefergebiet, «Kalender belegt am …») stehen nur im Feld `reason` und in der Mail an den Inhaber.
3. Kunde erhält «Ihre Anfrage FK-… – Fotikaste» (Richtpreis, keine Aussage zur Verfügbarkeit), Inhaber «Neue Anfrage …» mit Link.
4. Inhaber öffnet die Anfrage im Admin → Abschnitt **«Termin prüfen»**: belegt (mit Grund) oder frei, dazu weitere offene Anfragen im selben Zeitraum
   («vorgemerkt»). Im Admin-Kalender erscheinen offene Anfragen als «vorgemerkt».
5. **Bestätigen** belegt die Tage atomar (`allocation_days` UNIQUE + `batch()`). Ist ein Tag inzwischen belegt, wird nichts bestätigt (409 «belegt»).
   Wer zuerst bestätigt wird, erhält den Termin. Ablehnen schickt eine Absage, es entstehen keine Kosten.

## Öffentliche Endpunkte
| Methode | Pfad | Zweck | Schutz |
|---|---|---|---|
| POST | `/api/buchung/angebot` | Richtpreis (Positionen, Total, Fahrt, Storno-Frist) – nichts über Verfügbarkeit, schreibt nichts | 120/h |
| POST | `/api/anfrage` | `{wahl, kontakt, turnstile}` → `{nummer}` (201) | 10/h pro IP, Turnstile |
| POST | `/api/konto/link` | `{email, turnstile}` → immer gleiche Antwort | 20/h pro IP, 5/h pro Adresse, Turnstile |
| POST | `/api/konto/anmelden` | `{token}` → Sitzungscookie | 30/h |
| GET | `/api/konto/buchungen` | nur eigene Anfragen und Buchungen | Sitzung |
| POST | `/api/konto/abmelden` | Sitzung widerrufen | – |

Entfernt (2026-11-27): `/api/verfuegbarkeit`, `/api/buchung/halten`, `/freigeben`, `/abschliessen` (404). Alte Seiten `/buchen` und `/verfuegbarkeit` leiten auf `/anfrage` um (`public/_redirects`).

Admin (Cloudflare Access + Recht): `GET /api/admin/buchungen` (`bookings:read`), `POST /api/admin/buchungen/{id}/bestaetigen` `{fahrtRappen?}`
und `/ablehnen` (`bookings:write`); dieselben Aktionen als Formular unter `/admin/buchungen/{id}/…`. «Termin ändern» einer offenen Anfrage ändert nur das Datum.
## Einstellungen (Tabelle `settings`)
`booking_included_days` 2 · `booking_extra_day_rappen` 4500 · `booking_max_days` 7 · `booking_horizon_days` 550 · `booking_min_lead_days` 7 ·
`booking_hold_minutes` 15 · `flex_cancel_rappen` 2000 · `flex_cancel_days` 28 · `delivery_origin_plz` "8370" · `delivery_detour_factor` 1.3 ·
`deposit_percent` 0 · `security_deposit_rappen` 0 · `payment_due_days_before` null (= nach Absprache) · `terms_version` · `mail_daily_limit` 80.
Bearbeitung im Admin unter Einstellungen. ooking_hold_minutes wird seit ADR-035 nicht mehr verwendet.

## Postleitzahlen
Enthalten in Migration `0003_postleitzahlen.sql` (amtliches Ortschaftenverzeichnis, swisstopo, Stand 2026-11-01, 3190 PLZ, je Hauptort:
Zusatzziffer 00, grösster Adressenanteil). Aktualisieren (Download nur nach Freigabe):
1. `ortschaftenverzeichnis_plz_4326.csv.zip` von data.geo.admin.ch (WGS84) herunterladen und entpacken.
2. `node tools/plz-import.mjs AMTOVZ_CSV_WGS84.csv` – prüft, dass alle Koordinaten in der Schweiz liegen.
3. Ausgabe als **neue** Migration ablegen (nie die alte ändern). Quellenangabe «swisstopo» im Impressum.

## E-Mail
Ohne `MAIL_TEST_MODE=false` geht nie eine Mail an Kunden. Mit `RESEND_API_KEY`, `MAIL_FROM` und `MAIL_TEST_RECIPIENT` gehen Testmails an diese eine Adresse
(Betreff «[TEST an …]»). Ohne Schlüssel: Status «zurückgehalten». Schlüssel gibst du selbst mit `wrangler secret put` ein.

## Turnstile
Öffentlicher Schlüssel als `PUBLIC_TURNSTILE_SITE_KEY` beim Build, geheimer Schlüssel als Secret `TURNSTILE_SECRET_KEY`.
Ohne geheimen Schlüssel: lokal (localhost + development) und in Tests übersprungen, in Produktion wird jede Anfrage abgelehnt.
