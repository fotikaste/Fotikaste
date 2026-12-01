-- 2026-12-01: Fotokarte schon in der Anfrage (Pflicht, vorausgefüllt) und optional ein Firmenlogo.
-- Die Karte steht zuerst bei der Anfrage (bookings) und wird beim Bestätigen ins Event übernommen.
-- Das Logo gehört zur Buchung (privater Speicher R2, logos/<buchung>), Position/Modus zur Karte.
ALTER TABLE bookings ADD COLUMN anlass TEXT NOT NULL DEFAULT '';
ALTER TABLE bookings ADD COLUMN karte_zeile1 TEXT NOT NULL DEFAULT '';
ALTER TABLE bookings ADD COLUMN karte_zeile2 TEXT NOT NULL DEFAULT '';
ALTER TABLE bookings ADD COLUMN karte_zeile2_aus INTEGER NOT NULL DEFAULT 0 CHECK (karte_zeile2_aus IN (0, 1));
ALTER TABLE bookings ADD COLUMN rahmen TEXT NOT NULL DEFAULT 'klassisch';
ALTER TABLE bookings ADD COLUMN thema TEXT NOT NULL DEFAULT 'elegant';
ALTER TABLE bookings ADD COLUMN logo_position TEXT NOT NULL DEFAULT 'unten_rechts';
ALTER TABLE bookings ADD COLUMN logo_modus TEXT NOT NULL DEFAULT 'logo_text';
ALTER TABLE bookings ADD COLUMN logo_key TEXT;                    -- NULL = kein Logo
ALTER TABLE bookings ADD COLUMN logo_typ TEXT;                    -- image/png | image/jpeg
ALTER TABLE bookings ADD COLUMN logo_bytes INTEGER;
ALTER TABLE bookings ADD COLUMN logo_sha256 TEXT;                 -- Fotobox erkennt ein neues Logo

ALTER TABLE events ADD COLUMN logo_position TEXT NOT NULL DEFAULT 'unten_rechts';
ALTER TABLE events ADD COLUMN logo_modus TEXT NOT NULL DEFAULT 'logo_text';
