-- Seit 2026-11-27 nur noch Anfragen (ADR-035): keine Direktbuchung, keine öffentliche Verfügbarkeit.
-- Texte nur ändern, wenn sie noch im Originalwortlaut stehen (im Admin angepasste Texte bleiben unberührt).

UPDATE faqs
SET question = 'Wie funktioniert die Anfrage?',
    answer = 'Sie wählen Paket, Wunschtermin und Lieferung und sehen sofort einen unverbindlichen Richtpreis. Dann senden Sie uns Ihre Anfrage. Wir prüfen sie und melden uns so schnell wie möglich. Verbindlich wird die Miete erst mit unserer Bestätigung per E-Mail. Online wird nichts bezahlt – die Zahlung vereinbaren wir danach per E-Mail oder persönlich.'
WHERE question = 'Wie funktioniert die Buchung?'
  AND answer = 'Sie wählen Ihr Eventdatum, sehen sofort die Verfügbarkeit, wählen Paket und Extras und buchen verbindlich online. Sie erhalten die Bestätigung sofort per E-Mail. Online wird nichts bezahlt – die Zahlung vereinbaren wir danach per E-Mail oder persönlich.';

UPDATE faqs
SET answer = 'In der Ostschweiz und im Kanton Zürich: Thurgau, St. Gallen, beide Appenzell, Schaffhausen, Glarus und Zürich. Die Lieferkosten richten sich nach der Entfernung und werden schon im Anfrageformular angezeigt.'
WHERE answer = 'In der Ostschweiz und im Kanton Zürich: Thurgau, St. Gallen, beide Appenzell, Schaffhausen, Glarus und Zürich. Die Lieferkosten richten sich nach der Entfernung und werden vor der Buchung angezeigt.';

-- Neue AGB-Fassung (Anfrage statt Buchung, gestaffelte Absage, ohne Entwurfsvermerk)
UPDATE settings SET value = '"2026-11-27"', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key = 'terms_version';

-- Neue Inhalte → «Webseite aktualisieren» zeigt «geändert»
UPDATE settings SET value = json_quote(strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE key = 'content_changed_at';
