-- 2026-12-01: Der Kunde gestaltet seine Fotokarte im Kundenkonto (bis 2 Tage vor dem Event), die Fotobox übernimmt sie per Knopfdruck.
-- Kennungen von Rahmen, Farben und Anlass: src/data/karte-optionen.json (erzeugt aus der Fotobox-Software).
ALTER TABLE events ADD COLUMN anlass TEXT NOT NULL DEFAULT '';
ALTER TABLE events ADD COLUMN karte_zeile1 TEXT NOT NULL DEFAULT '';          -- leer = Name des Events
ALTER TABLE events ADD COLUMN karte_zeile2 TEXT NOT NULL DEFAULT '';          -- leer = Datum des Events (ausgeschrieben)
ALTER TABLE events ADD COLUMN karte_zeile2_aus INTEGER NOT NULL DEFAULT 0 CHECK (karte_zeile2_aus IN (0, 1));
ALTER TABLE events ADD COLUMN rahmen TEXT NOT NULL DEFAULT 'klassisch';
ALTER TABLE events ADD COLUMN thema TEXT NOT NULL DEFAULT 'elegant';
ALTER TABLE events ADD COLUMN karte_version INTEGER NOT NULL DEFAULT 0;       -- +1 bei jeder Änderung (Fotobox erkennt neue Angaben)
ALTER TABLE events ADD COLUMN karte_geaendert_at TEXT;
ALTER TABLE events ADD COLUMN karte_geaendert_von TEXT;                        -- 'kunde' oder E-Mail des Inhabers
