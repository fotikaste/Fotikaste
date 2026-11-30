-- 2026-11-30: Pro Fotobox-Sitzung zwei Bilder – die Postkarte (mit Rahmen) und das Foto ohne Rahmen.
-- Gäste-Link /f/<token>: Postkarte hat token_hash = SHA-256(token), Foto ohne Rahmen SHA-256(token + ':foto').
ALTER TABLE photos ADD COLUMN art TEXT NOT NULL DEFAULT 'karte' CHECK (art IN ('karte', 'foto'));
