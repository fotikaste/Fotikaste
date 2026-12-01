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


class WebEventsPlattform(FalschePlattform):
    """Nachgebaute Geräte-API mit Eventliste und Start (2026-12-01)."""

    def do_GET(self):
        if self.path.endswith("/events"):
            if not self._ok():
                return
            self._antwort(200, {"events": self.zustand.get("events", [])})
            return
        super().do_GET()

    def do_POST(self):
        if "/events/" in self.path and self.path.endswith("/start"):
            if not self._ok():
                return
            self.rfile.read(int(self.headers.get("Content-Length") or 0))
            self.zustand.setdefault("gestartet", []).append(self.path.split("/")[-2])
            self._antwort(200, {"ok": True})
            return
        super().do_POST()


def web_event(eid, version=1, **karte):
    k = {"anlass": "hochzeit", "anlass_titel": "Hochzeit", "zeile1": "Lea & Noah", "zeile2": "14. Juni 2027",
         "zeile2_aus": False, "rahmen": "bluetenranke", "thema": "sommer", "version": version, "geaendert_von": "kunde"}
    k.update(karte)
    return {"id": eid, "name": "Lea Muster", "tag": "2027-06-14", "status": "planned", "auftragsnummer": "FK-2027-0007", "karte": k}


class EventsVonDerWebseite(unittest.TestCase):
    def setUp(self):
        WebEventsPlattform.zustand = {"event": None, "events": [web_event(EVENT)]}
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), WebEventsPlattform)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.tmp = tempfile.TemporaryDirectory()
        self.box = neue_box(Path(self.tmp.name))
        self.basis = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.box.store.setze_einstellung("plattform_url", self.basis)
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

    def test_ein_knopfdruck_uebernimmt_alles_und_meldet_start(self):
        liste = self.c.post("/api/betrieb/plattform/events/aktualisieren").get_json()
        self.assertEqual([e["id"] for e in liste["events"]], [EVENT])
        self.assertIsNone(liste["events"][0]["lokal"])
        r = self.c.post(f"/api/betrieb/plattform/events/{EVENT}/starten")
        self.assertEqual(r.status_code, 200, r.get_json())
        self.assertTrue(r.get_json()["webseite_gemeldet"])
        v = self.box.store.aktive_veranstaltung()
        self.assertEqual((v["anlass"], v["namen"], v["datum_text"], v["rahmen"], v["thema"], v["auftragsnummer"], v["plattform_event_id"]),
                         ("Hochzeit", "Lea & Noah", "14. Juni 2027", "bluetenranke", "sommer", "FK-2027-0007", EVENT))
        self.assertTrue(v["ordner"].startswith("FK-2027-0007_Hochzeit-Lea-und-Noah_"))
        self.assertEqual(WebEventsPlattform.zustand["gestartet"], [EVENT])
        lokal = self.c.get("/api/betrieb/plattform/events").get_json()["events"][0]["lokal"]
        self.assertEqual((lokal["aktiv"], lokal["neue_angaben"]), (True, False))

    def test_offline_starten_und_spaeter_melden(self):
        self.box.plattform_events_holen()                                   # zu Hause mit Internet geholt
        self.box.store.setze_einstellung("plattform_url", "http://127.0.0.1:9")   # am Anlass kein Internet
        self.assertEqual(self.c.post("/api/betrieb/plattform/events/aktualisieren").status_code, 502)
        r = self.c.post(f"/api/betrieb/plattform/events/{EVENT}/starten").get_json()
        self.assertFalse(r["webseite_gemeldet"])
        self.assertEqual(self.box.store.aktive_veranstaltung()["namen"], "Lea & Noah")   # läuft trotzdem
        self.assertEqual(self.box.e("plattform_start_offen"), EVENT)
        self.box.store.setze_einstellung("plattform_url", self.basis)       # Internet wieder da
        self.assertTrue(self.box._start_nachholen())
        self.assertEqual((self.box.e("plattform_start_offen"), WebEventsPlattform.zustand["gestartet"]), ("", [EVENT]))

    def test_neue_angaben_vom_kunden_werden_uebernommen_ohne_neuen_ordner(self):
        self.box.plattform_events_holen()
        v1 = self.box.plattform_event_starten(EVENT)["veranstaltung"]
        WebEventsPlattform.zustand["events"] = [web_event(EVENT, version=2, zeile1="Lea & Noah Muster", rahmen="klassisch", zeile2_aus=True)]
        self.box.plattform_events_holen()
        self.assertTrue(self.box.plattform_events()["events"][0]["lokal"]["neue_angaben"])
        v2 = self.box.plattform_event_starten(EVENT)["veranstaltung"]
        self.assertEqual(v2["id"], v1["id"])
        self.assertEqual((v2["namen"], v2["rahmen"], v2["karte_zeile2_aus"], v2["ordner"]), ("Lea & Noah Muster", "klassisch", 1, v1["ordner"]))
        self.assertEqual(len(self.box.store.veranstaltungen()), 2)          # Standard-Veranstaltung + diese, keine dritte

    def test_unbekannte_werte_und_laufende_sitzung(self):
        WebEventsPlattform.zustand["events"] = [web_event(EVENT, rahmen="gibtsnicht", thema="neon")]
        self.box.plattform_events_holen()
        sid = sitzung_mit_foto(self.box)
        self.assertEqual(self.c.post(f"/api/betrieb/plattform/events/{EVENT}/starten").status_code, 409)   # Gast ist dran
        self.box.sitzung_beenden(sid)
        v = self.box.plattform_event_starten(EVENT)["veranstaltung"]
        self.assertEqual(v["rahmen"], "klassisch")                          # unbekannt → sicherer Standard
        self.assertEqual(self.c.post("/api/betrieb/plattform/events/" + "a" * 32 + "/starten").status_code, 400)

    def test_ohne_plattform_keine_liste(self):
        self.box.store.setze_einstellung("galerie_anbieter", "simuliert")
        self.assertEqual(self.c.post("/api/betrieb/plattform/events/aktualisieren").status_code, 400)


class OptionenWieAufDerWebseite(unittest.TestCase):
    def test_rahmen_und_farben_stimmen_mit_der_webseite_ueberein(self):
        """Die Webseite (Kundenkonto) bietet genau die Rahmen und Farben dieser Fotobox an.
        Schlägt dies fehl: im Ordner Plattform «tools/kartenvorschau.py» ausführen."""
        import json
        from fotobox.bild import RAHMEN
        from fotobox.themen import THEMEN
        pfad = Path(__file__).resolve().parents[2] / "Plattform" / "src" / "data" / "karte-optionen.json"
        if not pfad.exists():
            self.skipTest("Plattform-Ordner nicht vorhanden (z. B. auf dem Pi)")
        o = json.loads(pfad.read_text(encoding="utf-8"))
        self.assertEqual([r["id"] for r in o["rahmen"]], list(RAHMEN))
        self.assertEqual([t["id"] for t in o["themen"]], list(THEMEN))
        from fotobox.bild import LOGO_MODI, LOGO_POSITIONEN
        self.assertEqual([p["id"] for p in o["logo_positionen"]], list(LOGO_POSITIONEN))
        self.assertEqual([m["id"] for m in o["logo_modi"]], list(LOGO_MODI))
        for a in o["anlaesse"]:
            self.assertIn(a["rahmen"], RAHMEN)
            self.assertIn(a["thema"], THEMEN)


def png_logo() -> bytes:
    import io
    from PIL import Image, ImageDraw
    logo = Image.new("RGBA", (400, 160), (0, 0, 0, 0))
    ImageDraw.Draw(logo).rounded_rectangle((0, 0, 399, 159), 30, fill=(200, 30, 60, 255))
    puffer = io.BytesIO()
    logo.save(puffer, "PNG")
    return puffer.getvalue()


class LogoPlattform(WebEventsPlattform):
    def do_GET(self):
        if self.path.endswith("/logo"):
            if not self._ok():
                return
            roh = self.zustand["logo"]
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(roh)))
            self.end_headers()
            self.wfile.write(roh)
            return
        super().do_GET()


class FirmenlogoAufDerKarte(unittest.TestCase):
    def setUp(self):
        import hashlib
        self.logo = png_logo()
        ev = web_event(EVENT, rahmen="klassisch", logo={"position": "oben_links", "modus": "logo_text",
                                                        "sha256": hashlib.sha256(self.logo).hexdigest()})
        LogoPlattform.zustand = {"event": None, "events": [ev], "logo": self.logo}
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), LogoPlattform)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.tmp = tempfile.TemporaryDirectory()
        self.box = neue_box(Path(self.tmp.name))
        self.basis = f"http://127.0.0.1:{self.server.server_address[1]}"
        for k, w in {"plattform_url": self.basis, "plattform_token": TOKEN, "galerie_anbieter": "plattform"}.items():
            self.box.store.setze_einstellung(k, w)

    def tearDown(self):
        time.sleep(0.3)
        self.box.store.schliessen()
        self.server.shutdown()
        self.server.server_close()
        self.tmp.cleanup()

    def ecke_ist_rot(self, karte_pfad):
        from PIL import Image
        from fotobox.bild import layout
        with Image.open(karte_pfad) as k:
            x0, y0, x1, y1 = layout(k.width, k.height, "klassisch")["foto"]
            fw, fh = x1 - x0, y1 - y0   # Mitte des Logos: 24 % Fotobreite, Seitenverhältnis 5:2, Abstand 4 %
            r, g, b = k.getpixel((round(x0 + fh * 0.04 + fw * 0.12), round(max(y0 + fh * 0.04, k.height * 0.065) + fw * 0.048)))[:3]
        return r > 150 and g < 90 and b < 110

    def test_logo_wird_geholt_offline_gestartet_und_gedruckt(self):
        self.box.plattform_events_holen()                                    # zu Hause: Liste und Logo holen
        self.assertTrue(self.box.plattform_events()["events"][0]["logo_bereit"])
        self.box.store.setze_einstellung("plattform_url", "http://127.0.0.1:9")   # am Anlass offline
        r = self.box.plattform_event_starten(EVENT)
        self.assertFalse(r["logo_fehlt"])
        v = self.box.store.aktive_veranstaltung()
        self.assertEqual((v["logo_position"], v["logo_modus"]), ("oben_links", "logo_text"))
        self.assertTrue((self.box.veranstaltungsordner(v["id"]) / "logo.png").exists())
        sid = sitzung_mit_foto(self.box)
        self.assertTrue(self.ecke_ist_rot(self.box.store.sitzung(sid)["karte"]))   # Logo oben links im Foto

    def test_nur_logo_ohne_text_und_logo_entfernt(self):
        import hashlib
        LogoPlattform.zustand["events"][0]["karte"]["logo"]["modus"] = "nur_logo"
        self.box.plattform_events_holen()
        self.box.plattform_event_starten(EVENT)
        v = self.box.store.aktive_veranstaltung()
        self.assertEqual(v["logo_modus"], "nur_logo")
        # Kunde entfernt das Logo (neue Version ohne Logo) → Karte wieder ohne Logo
        LogoPlattform.zustand["events"] = [web_event(EVENT, version=2, rahmen="klassisch")]
        self.box.plattform_events_holen()
        self.box.plattform_event_starten(EVENT)
        v = self.box.store.aktive_veranstaltung()
        self.assertEqual(v["logo_position"], "")
        self.assertFalse((self.box.veranstaltungsordner(v["id"]) / "logo.png").exists())
        sid = sitzung_mit_foto(self.box)
        self.assertFalse(self.ecke_ist_rot(self.box.store.sitzung(sid)["karte"]))
        self.assertTrue(hashlib)   # (Import genutzt)

    def test_falsches_logo_wird_nicht_verwendet(self):
        import hashlib
        kaputt = b"\x89PNG\r\n\x1a\n" + b"x" * 500
        LogoPlattform.zustand["logo"] = kaputt
        LogoPlattform.zustand["events"][0]["karte"]["logo"]["sha256"] = hashlib.sha256(kaputt).hexdigest()
        self.box.plattform_events_holen()
        self.assertFalse(self.box.plattform_events()["events"][0]["logo_bereit"])
        self.assertTrue(self.box.plattform_event_starten(EVENT)["logo_fehlt"])
