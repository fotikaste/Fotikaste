# Glossar Plattform

Ergänzt `Dokumente/GLOSSAR.md` (Fotobox). Je Begriff: Was? · Wozu? · Wo bei uns?

| Begriff | Erklärung | Bei Fotikaste |
|---|---|---|
| **Astro** | Web-Framework, das Seiten beim Bauen als fertiges HTML erzeugt und nur wo nötig Server-Code ausführt | Ganze Plattform |
| **Cloudflare Worker** | Kleines Programm, das in Cloudflares Rechenzentren bei jeder Anfrage läuft | Buchung, Galerie, Admin, Geräte-API |
| **Statische Assets** | Fertige Dateien (HTML, Bilder), die ohne Rechenarbeit ausgeliefert werden | Öffentliche Seiten |
| **Cloudflare D1** | Datenbank von Cloudflare auf Basis von SQLite | Buchungen, Kunden, Rechnungen |
| **batch()** | Mehrere D1-Befehle, die ganz oder gar nicht ausgeführt werden | Doppelbuchungsschutz |
| **UNIQUE-Regel** | Datenbank verbietet doppelte Werte | ein Tag pro Fotobox nur einmal belegt |
| **Cloudflare Access** | Vorgeschaltete Anmeldung vor einer Webadresse | Admin-Bereich |
| **Turnstile** | Unsichtbare Prüfung «Mensch oder Bot» | Buchung, Magic Link |
| **Wrangler** | Werkzeug, um Worker lokal zu testen und zu veröffentlichen | Entwicklung |
| **Free Tier / Gratisstufe** | kostenloses Kontingent eines Dienstes | gesamte Plattform |
| **TypeScript** | JavaScript mit Typen – Fehler fallen vor dem Ausführen auf | Gesamter Code |
| **Tailwind CSS** | Gestaltung über kleine Klassen direkt im HTML | Designsystem |
| **Migration** | Versionierte SQL-Datei, die die DB Schritt für Schritt verändert | `migrations/` |
| **Row Level Security (RLS)** | Regeln *in* der Datenbank, welche Zeilen jemand sehen darf (D1 hat das nicht → Prüfung im Worker) | – |
| **Exclusion Constraint** | DB-Regel: zwei Einträge dürfen sich nicht überschneiden | Kein Gerät doppelt gebucht |
| **Transaktion** | Mehrere DB-Schritte gelten ganz oder gar nicht | Hold → Buchung |
| **Hold** | Kurze Reservierung (15 min) während der Kunde bucht | Buchungsstrecke |
| **Object Storage** | Speicher für Dateien (Objekte) statt Tabellen | Cloudflare R2 für Fotos |
| **Vorsignierte URL** | Zeitlich begrenzter Link mit Unterschrift, erlaubt genau eine Aktion | Upload vom Pi, Download für Gäste |
| **Token / Hash** | Token = langes Zufallswort als Schlüssel; Hash = nicht umkehrbarer Fingerabdruck davon | QR-Code-Link, Geräte-Login |
| **Magic Link** | Anmeldelink per E-Mail statt Passwort | Kundenportal |
| **2FA / TOTP** | Zweiter Faktor: 6-stelliger Code aus einer App | Admin-Login |
| **Idempotent** | Wiederholen schadet nicht | Upload, E-Mails |
| **Outbox** | Warteschlange für ausgehende Nachrichten mit eindeutigem Schlüssel | Keine Doppel-Mails |
| **Rate Limiting** | Begrenzung der Anfragen pro Zeit | Login, Buchung, Geräte-API |
| **CSRF / XSS / SQL-Injection** | Angriffe: fremde Aktion auslösen / Schadcode einschleusen / DB-Befehle einschleusen | Abwehr siehe SECURITY.md |
| **SSR / SSG** | Seite auf dem Server bei Anfrage bzw. beim Bauen erzeugt | Öffentliche Seiten (gut für Google) |
| **JSON-LD** | Maschinenlesbare Beschreibung (Schema.org) im Seitenquelltext | Unternehmen, Angebote, FAQ |
| **Core Web Vitals** | Google-Messwerte: LCP (Ladezeit Hauptinhalt), INP (Reaktionszeit), CLS (Verspringen) | Ziel ≤ 2.5 s / ≤ 200 ms / ≤ 0.1 |
| **SEO / GEO / AEO** | Optimierung für Suchmaschinen / generative KI-Suche / Antwortmaschinen | `SEO.md`, `GEO.md` |
| **Canonical URL** | Angabe der «Original»-Adresse einer Seite | Verhindert doppelte Inhalte |
| **IndexNow** | Protokoll, um Suchmaschinen (z. B. Bing) über neue Seiten zu informieren | Nach Veröffentlichung |
| **MVP** | Kleinste sinnvolle Version | V1 in ROADMAP.md |
| **Deckungsbeitrag** | Preis minus variable Kosten | Finanzmodul |
| **Break-even** | Punkt, an dem Investition wieder eingespielt ist | Wirtschaftlichkeit |
| **JWT** | Signiertes Ticket (JSON Web Token), das bestätigt, wer angemeldet ist | Cloudflare Access → Admin |
| **JWKS** | Liste öffentlicher Schlüssel, mit denen man die Signatur eines JWT prüft | Access-Prüfung im Worker |
| **Fail closed** | Im Zweifel ablehnen statt erlauben | fehlende Konfiguration, Turnstile-Fehler |
| **Trigger** | Regel in der Datenbank, die bei Änderungen automatisch ausgeführt wird | Protokoll unveränderlich |
| **Reservierung (Speicher)** | Platz wird vor dem Upload verbindlich vorgemerkt | Schutz vor Überschreiten der 8 GB |
| **run_worker_first** | Cloudflare-Einstellung: nur bestimmte Adressen laufen durch den Worker | /api, /admin |
| **Hold (Reservierung)** | Termin wird für kurze Zeit vorgemerkt, damit niemand anderes ihn während der Eingabe wegschnappt | 15 Min. bei der Buchung |
| **Snapshot** | Kopie der Werte zum Zeitpunkt der Buchung | Positionen und Preise einer Buchung ändern sich nie mehr |
| **Magic Link** | Anmeldung ohne Passwort über einen einmaligen Link per E-Mail | Kundenkonto |
| **Hash (SHA-256)** | Einweg-Fingerabdruck eines Werts; aus dem Hash kann man den Wert nicht zurückrechnen | Links und Sitzungen werden nur so gespeichert |
| **Outbox** | Warteschlange für E-Mails: erst speichern, dann senden | keine doppelten oder verlorenen Mails |
| **dedupe_key** | Eindeutiger Schlüssel pro Mail, verhindert Duplikate | z. B. «buchung:<id>:eingang» |
| **Haversine** | Formel für die Luftlinie zwischen zwei Punkten auf der Erde | Fahrtkosten-Schätzung |
| **HttpOnly-Cookie** | Cookie, das Skripte auf der Seite nicht lesen können | Sitzung im Kundenkonto |
| **Anfragebegrenzung (429)** | Zu viele Anfragen in kurzer Zeit werden abgewiesen | Schutz vor Missbrauch der Buchung |
| **Statische Seite** | Fertig erzeugte HTML-Datei, die ohne Rechenarbeit ausgeliefert wird | öffentliche Webseite; Änderungen erst nach «Webseite aktualisieren» |
| **Platzhalter** | Kürzel in geschweiften Klammern, das beim Erzeugen durch den aktuellen Wert ersetzt wird | `{preis:premium}` in FAQ-Antworten |
| **Post/Redirect/Get** | Nach dem Absenden eines Formulars leitet der Server auf eine normale Seite weiter (kein doppeltes Absenden beim Neuladen) | alle Admin-Formulare |
| **Webhook** | Adresse, die ein anderes Programm aufruft, um eine Aktion auszulösen | «Webseite aktualisieren» → Dienst/GitHub Actions |
| **Geräte-Token** | Langer Zufallsschlüssel, mit dem sich die Fotobox bei der Plattform ausweist; darf nur Fotos zum eigenen Event hochladen | Admin → Geräte, Betriebsseite der Fotobox |
| **Prüfsumme (SHA-256)** | Fingerabdruck einer Datei; ändert sich ein einziges Byte, ist er völlig anders | Server prüft jeden Upload |
| **Privater Bucket** | Speicher ohne öffentliche Adresse; Dateien nur über die Plattform mit Prüfung | `fotikaste-fotos` |
| **Cron** | Zeitplan, nach dem der Server eine Aufgabe automatisch ausführt | täglich 03:15 UTC: abgelaufene Fotos löschen |
| **Widerrufen** | Ein Token ungültig machen; wer es kennt, kommt nicht mehr hinein | bei Verlust/Diebstahl der Fotobox |
| **Deckungsbeitrag** | Umsatz minus die Kosten, die nur wegen dieser Buchung entstehen (Material, direkte Ausgaben, Fahrzeug) | muss Fixkosten, Abschreibung und deine Arbeit decken |
| **Abschreibung** | Kaufpreis eines Geräts wird auf die Nutzungsjahre verteilt | Fotobox, Kamera, Drucker |
| **Fixkosten** | Kosten, die unabhängig von der Anzahl Buchungen anfallen | Versicherung, Domain |
| **Kalkulatorische Kosten** | Kosten, für die kein Geld fliesst, die aber einen Wert haben | eigene Arbeitszeit, eigenes Auto |
| **Break-even** | Punkt, ab dem die Einnahmen alle Kosten decken | «nötige Buchungen pro Jahr» |
| **CSV** | einfache Tabellendatei, die Excel und Treuhand-Programme öffnen | Export Einnahmen/Ausgaben |
| **GitHub Actions** | Gratis-Automatik von GitHub, die bei Änderungen Befehle ausführt | Tests, Veröffentlichen, Datensicherung |
| **Repository** | Ablage des Programmcodes mit allen Versionen | privates Repository «fotikaste» auf GitHub |
| **CSP (Content Security Policy)** | Regel an den Browser, von wo Skripte und Bilder geladen werden dürfen | verhindert eingeschleusten Code |
| **Anonymisieren** | Personendaten so entfernen, dass niemand mehr erkennbar ist | Löschbegehren nach DSG |
| **Time Travel (D1)** | Cloudflare kann die Datenbank auf einen früheren Zeitpunkt zurücksetzen | Notfall-Wiederherstellung |
| **Nameserver** | Sagt dem Internet, wer für eine Domain zuständig ist | beim Registrar auf Cloudflare stellen |
| **Bekanntgabe ins Ausland** | Fachbegriff im Datenschutzgesetz: Personendaten gehen an eine Firma oder einen Server ausserhalb der Schweiz | Cloudflare, Resend und GitHub sind US-Firmen → muss in der Datenschutzerklärung stehen |
| **Data Privacy Framework (DPF)** | Abkommen Schweiz/EU–USA: eingetragene US-Firmen gelten als sicher für Personendaten | Cloudflare und GitHub eingetragen (Swiss-U.S.) |
| **Standardvertragsklauseln** | Mustervertrag mit festen Datenschutzregeln, wenn eine Firma nicht im DPF ist | Resend (im Auftragsbearbeitungsvertrag) |
| **Richtpreis** | Unverbindlicher Preis, den das Anfrageformular berechnet | verbindlich ist erst der Betrag in der Bestätigung |
| **Vormerkung** | Offene Anfrage, die im Admin sichtbar ist, aber noch keinen Tag belegt | wer zuerst bestätigt wird, erhält den Termin |
| **Reply-To** | Antwortadresse einer Mail; «Antworten» geht dorthin statt an den Absender | Kundenantworten gehen an info@fotikaste.ch (weitergeleitet) |
| **E-Mail-Weiterleitung (Email Routing)** | Adresse ohne eigenes Postfach; eingehende Mails werden an ein bestehendes Postfach weitergereicht | info@fotikaste.ch → Bluewin, gratis bei Cloudflare |
| **MX-Eintrag** | DNS-Wegweiser, der sagt, welcher Server Mails für eine Domain annimmt | fotikaste.ch → Mailserver von Cloudflare |
| **Google Search Console** | Gratis-Werkzeug von Google: Inhaberschaft bestätigen, Sitemap einreichen, sehen wie man gefunden wird | Domain fotikaste.ch, über Cloudflare bestätigt |
