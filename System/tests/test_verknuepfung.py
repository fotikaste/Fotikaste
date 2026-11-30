"""Verknüpfung mit der Webseite (2026-11-30): Auftragsnummer und Name im Ordner, Event der Plattform pro
Veranstaltung, alle Fotos hochladen (Postkarte und Foto ohne Rahmen) für das Kundenkonto des Veranstalters."""
from __future__ import annotations

import hashlib
import sqlite3
import tempfile
import threading
import time
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path

from fotobox.store import Store, ordnername
from fotobox.web import erstelle_app
from tests.test_fotobox import neue_box, sitzung_mit_foto
from tests.test_plattform import TOKEN, FalschePlattform

EVENT = "e" * 32


class Ordnernamen(unittest.TestCase):
    def test_nummer_name_kennung(self):
        self.assertEqual(ordnername("V-20261130-1-ab", "FK-2026-0012", "Hochzeit Lea & Noah"),
                         "FK-2026-0012_Hochzeit-Lea-und-Noah_V-20261130-1-ab")
        self.assertEqual(ordnername("V-1", "", "Geburtstag Zoë (50!)"), "Geburtstag-Zoë-50_V-1")
        self.assertEqual(ordnername("V-1", "", ""), "V-1")
        self.assertNotIn("/", ordnername("V-1", "../x", "a/b\\c"))


class MitPlattform(unittest.TestCase):
    def setUp(self):
        FalschePlattform.zustand = {"event": {"id": EVENT, "name": "Hochzeit Lea & Noah", "event_day": "2027-06-14",
                                              "auftragsnummer": "FK-2027-0003"}}
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), FalschePlattform)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.tmp = tempfile.TemporaryDirectory()
        self.daten = Path(self.tmp.name)
        self.box = neue_box(self.daten)
        self.box.store.setze_einstellung("plattform_url", f"http://127.0.0.1:{self.server.server_address[1]}")
        self.box.store.setze_einstellung("plattform_token", TOKEN)
        self.box.store.setze_einstellung("galerie_anbieter", "plattform")
        self.c = erstelle_app(self.box).test_client()
        self.c.post("/api/betrieb/anmelden", json={"pin": "1234"})

    def tearDown(self):
        time.sleep(0.3)
        self.box.store.schliessen()
        self.server.shutdown()
        self.server.server_close()
        self.tmp.cleanup()

    def neue(self, **extra):
        r = self.c.post("/api/betrieb/veranstaltungen", json={"anlass": "Hochzeit", "namen": "Lea & Noah",
                                                              "datum_text": "14. Juni 2027", "aktivieren": True, **extra})
        self.assertEqual(r.status_code, 200, r.get_json())
        return r.get_json()

    def test_event_von_der_webseite_holen(self):
        ev = self.c.get("/api/betrieb/plattform/event").get_json()["event"]
        self.assertEqual(ev, {"id": EVENT, "name": "Hochzeit Lea & Noah", "tag": "2027-06-14", "auftragsnummer": "FK-2027-0003"})
        FalschePlattform.zustand["event"] = None
        self.assertEqual(self.c.get("/api/betrieb/plattform/event").status_code, 404)

    def test_ordner_mit_auftragsnummer_und_name(self):
        v = self.neue(auftragsnummer="fk-2027-0003", plattform_event_id=EVENT)
        self.assertEqual((v["auftragsnummer"], v["plattform_event_id"]), ("FK-2027-0003", EVENT))
        self.assertTrue(v["ordner"].startswith("FK-2027-0003_Hochzeit-Lea-und-Noah_V-"))
        sitzung_mit_foto(self.box)
        fotos = list((self.box.daten / "veranstaltungen" / v["ordner"] / "originale").glob("*.jpg"))
        self.assertEqual(len(fotos), 1)
        erg = self.box.exportieren(v["id"], self.daten / "export")
        self.assertTrue(Path(erg["ordner"]).name.startswith("FK-2027-0003 Hochzeit Lea & Noah"))

    def test_ungueltige_angaben_abgelehnt(self):
        for falsch in ({"auftragsnummer": "FK 2027/0003"}, {"plattform_event_id": "xyz"}):
            self.assertEqual(self.c.post("/api/betrieb/veranstaltungen", json={"namen": "A", **falsch}).status_code, 400)

    def test_nachtraeglich_verknuepfen_ordner_bleibt(self):
        v = self.neue()
        r = self.c.post("/api/betrieb/veranstaltung", json={"auftragsnummer": "FK-2027-0003", "plattform_event_id": EVENT})
        self.assertEqual(r.status_code, 200)
        neu = self.box.store.veranstaltung(v["id"])
        self.assertEqual((neu["auftragsnummer"], neu["plattform_event_id"], neu["ordner"]), ("FK-2027-0003", EVENT, v["ordner"]))

    def test_alle_fotos_mit_original_ins_verknuepfte_event(self):
        self.neue(auftragsnummer="FK-2027-0003", plattform_event_id=EVENT)
        FalschePlattform.zustand["event"] = {"id": "f" * 32, "name": "Anderes Event"}   # auf der Webseite inzwischen ein anderes aktiv
        sid = sitzung_mit_foto(self.box)
        self.box.sitzung_beenden(sid)                    # Gast wollte nichts aufs Handy – Foto geht trotzdem hoch
        self.box.galerie_abarbeiten(warten=True)
        self.assertEqual(self.box.store.upload_zaehler()["online"], 1)
        anm = FalschePlattform.zustand["anmeldungen"]
        self.assertEqual([a["art"] for a in anm], ["karte", "foto"])
        self.assertEqual({a["event_id"] for a in anm}, {EVENT})               # nie ins fremde Event
        u = self.box.store.uploads()[0]
        gast = u["schluessel"].split("/", 1)[1]
        self.assertEqual(anm[0]["token_hash"], hashlib.sha256(gast.encode()).hexdigest())
        self.assertEqual(anm[1]["token_hash"], hashlib.sha256(f"{gast}:foto".encode()).hexdigest())

    def test_gast_qr_und_sitzungsende_nur_ein_upload(self):
        self.neue(plattform_event_id=EVENT)
        sid = sitzung_mit_foto(self.box)
        url = self.box.galerie_freigeben(sid)["url"]
        self.box.sitzung_beenden(sid)
        self.assertEqual(len(self.box.store.uploads()), 1)
        self.assertEqual(self.box.store.uploads()[0]["url"], url)

    def test_ausschaltbar_und_nicht_bei_r2(self):
        self.neue()
        self.assertEqual(self.c.post("/api/betrieb/einstellungen", json={"galerie_alle_fotos": False}).status_code, 200)
        self.box.sitzung_beenden(sitzung_mit_foto(self.box))
        self.box.store.setze_einstellung("galerie_alle_fotos", True)
        self.box.store.setze_einstellung("galerie_anbieter", "simuliert")
        self.box.sitzung_beenden(sitzung_mit_foto(self.box))
        self.assertEqual(self.box.store.uploads(), [])

    def test_abgebrochene_sitzung_mit_foto_zaehlt(self):
        self.neue(plattform_event_id=EVENT)
        sitzung_mit_foto(self.box)
        self.box.sitzung_starten()                      # nächster Gast, ohne dass die erste Sitzung beendet wurde
        self.assertEqual(len(self.box.store.uploads()), 1)


class AlteDatenbank(unittest.TestCase):
    def test_alte_veranstaltung_behaelt_ordner(self):
        with tempfile.TemporaryDirectory() as t:
            db = Path(t) / "fotobox.db"
            roh = sqlite3.connect(db)
            roh.executescript("""CREATE TABLE veranstaltungen (id TEXT PRIMARY KEY, anlass TEXT, namen TEXT, datum_text TEXT,
                                   erstellt TEXT NOT NULL, aktiv INTEGER NOT NULL DEFAULT 0);
                                 INSERT INTO veranstaltungen VALUES ('V-alt', 'Fest', 'A', '', '2026-11-01', 1);""")
            roh.close()
            s = Store(db)
            v = s.veranstaltung("V-alt")
            self.assertEqual((v["ordner"], v["auftragsnummer"], v["plattform_event_id"]), ("", "", ""))
            s.schliessen()


if __name__ == "__main__":
    unittest.main()
