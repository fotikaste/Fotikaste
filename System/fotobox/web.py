"""Webserver: verbindet die Oberfläche im Browser mit dem Sitzungsablauf.

Gäste:     /            (Vollbild-Oberfläche)
Betreiber: /betrieb     (mit PIN geschützt)
Schnittstelle (API = «Programmierschnittstelle»): /api/...
"""
from __future__ import annotations

import logging
import os
import secrets

import segno
import time
from pathlib import Path

from flask import Flask, jsonify, request, send_file, send_from_directory, session

from .ablauf import Fotobox, FotoboxFehler
from .bild import RAHMEN, ausschnitt, karte_zeichnen, kartentexte, logo_laden
from .galerie import GalerieFehler, R2Galerie
from .store import STANDARD_EINSTELLUNGEN
from .themen import THEMEN, thema
from .usb import auf_stick_schreiben_abschliessen, usb_sticks
from .wlan import WlanFehler, erstelle_wlan

STATIC = Path(__file__).parent / "static"
log = logging.getLogger("fotobox")

# Diese Einstellungen darf der Betreiber über die Betriebsseite ändern (mit Typ).
# Die PIN gehört nicht dazu – sie hat eine eigene Funktion, die die alte PIN verlangt.
GEHEIM = {"betreiber_pin", "r2_geheimnis", "plattform_token"}   # werden nie an den Browser zurückgegeben
NUR_INTERN = {"plattform_event_id", "plattform_event_name", "plattform_url",
              "plattform_events", "plattform_events_stand", "plattform_start_offen"}   # nur über eigene Prüfungen änderbar
AENDERBAR = {k: type(v) for k, v in STANDARD_EINSTELLUNGEN.items() if k not in GEHEIM | NUR_INTERN}
ABMELDEN_NACH_S = 15 * 60  # automatische Abmeldung nach 15 Minuten ohne Aktivität


def lies_verknuepfung(d: dict) -> tuple[str, str] | str:
    """Auftragsnummer der Webseite (z. B. FK-2026-0012) und Plattform-Event-Kennung prüfen.
    Rückgabe (nummer, event_id) oder ein Fehlertext."""
    nummer = str(d.get("auftragsnummer", "") or "").strip().upper()
    event = str(d.get("plattform_event_id", "") or "").strip().lower()
    if nummer and not (len(nummer) <= 30 and all(c.isalnum() or c == "-" for c in nummer)):
        return "Auftragsnummer: nur Buchstaben, Ziffern und Bindestrich (z. B. FK-2026-0012)"
    if event and not (len(event) == 32 and all(c in "0123456789abcdef" for c in event)):
        return "Plattform-Event ungültig"
    return nummer, event


def erstelle_app(box: Fotobox, wlan=None) -> Flask:
    app = Flask(__name__, static_folder=str(STATIC), static_url_path="/static")
    app.secret_key = box.store.geheimschluessel()
    app.config["SESSION_COOKIE_SAMESITE"] = "Strict"
    wlan = wlan or erstelle_wlan()

    @app.errorhandler(FotoboxFehler)
    def fotobox_fehler(e: FotoboxFehler):
        status = 409 if e.code in ("beschaeftigt", "sitzung_ungueltig", "keine_wiederholung", "aktion_ungueltig",
                                   "sitzung_laeuft") else 503
        if e.code in ("abzuege_ungueltig", "auftrag_unbekannt", "veranstaltung_unbekannt", "bestaetigung_fehlt",
                      "event_unbekannt", "plattform_aus"):
            status = 400
        # «text» ist nur für den Betreiberbereich gedacht; die Gästeansicht zeigt eigene Texte
        return jsonify({"fehler": e.code, "text": str(e) if str(e) != e.code else ""}), status

    @app.errorhandler(Exception)
    def unerwartet(e):
        from werkzeug.exceptions import HTTPException
        if isinstance(e, HTTPException):
            return e
        log.exception("Unerwarteter Fehler")
        return jsonify({"fehler": "intern"}), 500

    @app.after_request
    def kein_cache(resp):
        # Gästefotos dürfen nicht im Browser-Zwischenspeicher liegen bleiben
        if request.path.startswith("/api/"):
            resp.headers["Cache-Control"] = "no-store"
        return resp

    # ---------------- Gäste ----------------
    @app.get("/")
    def gast():
        return send_from_directory(STATIC / "gast", "index.html")

    @app.get("/api/konfig")
    def konfig():
        e = box.store.einstellungen()
        v = box.store.aktive_veranstaltung()
        t = thema(v["thema"])
        return jsonify({
            "thema": {"name": v["thema"], "farben": t["farben"], "schrift": t["schrift"], "name_gr": t["name_gr"], "deko": t["deko"]},
            "veranstaltung": {"anlass": v["anlass"], "namen": v["namen"], "datum_text": v["datum_text"]},
            "countdown_s": e["countdown_s"], "max_abzuege": e["max_abzuege_pro_sitzung"],
            "ausloese_vorlauf_ms": e["ausloese_vorlauf_ms"],
            "inaktiv_s": e["inaktiv_s"], "inaktiv_warnung_s": e["inaktiv_warnung_s"], "abschluss_s": e["abschluss_s"],
            "druck_verbleibend": box.kontingent()["verbleibend"],
            "galerie_modus": e["galerie_modus"], "galerie_tage": e["galerie_tage"],
            "seitenverhaeltnis": e["druck_breite_px"] / e["druck_hoehe_px"],
            # Welcher Teil des Kamerabilds landet auf der Postkarte? (Anteile 0..1, mittig)
            "ausschnitt": ausschnitt(e["druck_breite_px"], e["druck_hoehe_px"], v.get("rahmen") or "klassisch"),
        })

    @app.post("/api/sitzung")
    def sitzung_start():
        anfrage = (request.get_json(silent=True) or {}).get("anfrage_id")
        s = box.sitzung_starten(anfrage)
        return jsonify({"id": s["id"]})

    @app.post("/api/sitzung/<sid>/aufnahme")
    def aufnahme(sid):
        return jsonify(box.aufnehmen(sid))

    @app.post("/api/sitzung/<sid>/livebild")
    def livebild_start(sid):
        return jsonify({"livebild": box.livebild_starten(sid)})

    @app.post("/api/sitzung/<sid>/handy")
    def handy(sid):
        """Foto für die Online-Galerie freigeben und QR-Code (als SVG-Grafik) zurückgeben."""
        erg = box.galerie_freigeben(sid)
        qr = segno.make(erg["url"], error="m")
        # omitsize: nur «viewBox» statt fester Pixelgrösse – sonst schneidet der Browser lange (grosse)
        # QR-Codes ab, statt sie in das Feld einzupassen (Fehler gefunden 2026-11-17 mit echtem R2-Link)
        return jsonify({**erg, "qr_svg": qr.svg_inline(scale=10, border=2, dark="#000", light="#fff", omitsize=True),
                        "simuliert": box.galerie.simuliert})

    @app.get("/galerie-sim/<path:pfad>")
    def galerie_simulation(pfad):
        """Nur für Tests: zeigt Fotos aus der simulierten Galerie (auf diesem PC)."""
        return send_from_directory(box.daten / "galerie_simulation", pfad)

    @app.post("/api/sitzung/<sid>/fokus")
    def fokus(sid):
        return jsonify({"vorfokus": box.vorfokussieren(sid)})

    @app.get("/api/sitzung/<sid>/livebild.jpg")
    def livebild_bild(sid):
        from flask import Response
        return Response(box.livebild_bild(sid), mimetype="image/jpeg")

    @app.get("/api/sitzung/<sid>/vorschau.jpg")
    def vorschau(sid):
        return send_file(box.vorschau_datei(sid), mimetype="image/jpeg", max_age=0)

    @app.post("/api/sitzung/<sid>/drucken")
    def drucken(sid):
        try:
            abzuege = int((request.get_json(silent=True) or {}).get("abzuege", 1))
        except (TypeError, ValueError):
            raise FotoboxFehler("abzuege_ungueltig")
        a = box.drucken(sid, abzuege)
        return jsonify({"auftrag_id": a["id"], "status": a["status"]})

    @app.get("/api/druck/<did>")
    def druckstatus(did):
        return jsonify({"status": box.druckstatus(did)})

    @app.post("/api/sitzung/<sid>/ende")
    def ende(sid):
        grund = (request.get_json(silent=True) or {}).get("grund", "beendet")
        box.sitzung_beenden(sid, grund)
        return jsonify({"ok": True})

    # ---------------- Betreiber ----------------
    def angemeldet():
        """Angemeldet bleibt man nur, solange man aktiv ist (Abmeldung nach ABMELDEN_NACH_S)."""
        if session.get("betreiber") is not True:
            return False
        if time.time() - session.get("zuletzt", 0) > ABMELDEN_NACH_S:
            session.clear()
            return False
        if request.headers.get("X-Hintergrund") != "1":  # automatisches Aktualisieren zählt nicht
            session["zuletzt"] = time.time()
        return True

    @app.get("/betrieb")
    def betrieb():
        return send_from_directory(STATIC / "betrieb", "index.html")

    @app.post("/api/betrieb/anmelden")
    def anmelden():
        pin = str((request.get_json(silent=True) or {}).get("pin", ""))
        if secrets.compare_digest(pin, str(box.e("betreiber_pin"))):
            session["betreiber"] = True
            session["zuletzt"] = time.time()
            log.info("Betreiber angemeldet")
            return jsonify({"ok": True})
        time.sleep(1)  # bremst Durchprobieren
        log.warning("Falsche Betreiber-PIN")
        return jsonify({"fehler": "pin"}), 403

    @app.post("/api/betrieb/abmelden")
    def abmelden():
        session.clear()
        return jsonify({"ok": True})

    @app.before_request
    def schutz():
        if request.path.startswith("/api/betrieb/") and request.path != "/api/betrieb/anmelden" and not angemeldet():
            return jsonify({"fehler": "nicht_angemeldet"}), 401
        if (request.path.startswith("/api/wlan/") and request.path not in ("/api/wlan/anmelden", "/api/wlan/status")
                and not (wlan_angemeldet() or angemeldet())):
            return jsonify({"fehler": "nicht_angemeldet"}), 401

    # ---------------- Internet einrichten (Kunde mit Kunden-Code oder Betreiber) ----------------
    # Der Kunden-Code erlaubt NUR die WLAN-Einrichtung – nicht Löschen, Nachdrucken oder Einstellungen.
    def wlan_angemeldet() -> bool:
        if not session.get("wlan"):
            return False
        if time.time() - session.get("wlan_zuletzt", 0) > 10 * 60:
            session.pop("wlan", None)
            return False
        session["wlan_zuletzt"] = time.time()
        return True

    @app.get("/internet")
    def internet_seite():
        return send_from_directory(STATIC / "internet", "index.html")

    @app.post("/api/wlan/anmelden")
    def wlan_anmelden():
        code = str((request.get_json(silent=True) or {}).get("code", ""))
        kunde = str(box.e("wlan_code") or "")
        if (kunde and secrets.compare_digest(code, kunde)) or secrets.compare_digest(code, str(box.e("betreiber_pin"))):
            session["wlan"] = True
            session["wlan_zuletzt"] = time.time()
            log.info("Internet einrichten: angemeldet")
            return jsonify({"ok": True})
        time.sleep(1)  # bremst Durchprobieren
        log.warning("Internet einrichten: falscher Code")
        return jsonify({"fehler": "code"}), 403

    @app.post("/api/wlan/abmelden")
    def wlan_abmelden():
        session.pop("wlan", None)
        return jsonify({"ok": True})

    @app.get("/api/wlan/status")
    def wlan_status():
        return jsonify({**wlan.status(), "simuliert": wlan.simuliert,
                        "angemeldet": wlan_angemeldet() or angemeldet()})

    @app.get("/api/wlan/netze")
    def wlan_netze():
        try:
            return jsonify({"netze": wlan.netze()})
        except WlanFehler as e:
            return jsonify({"fehler": "wlan", "text": str(e)}), 503

    @app.post("/api/wlan/verbinden")
    def wlan_verbinden():
        d = request.get_json(silent=True) or {}
        ssid, passwort = str(d.get("ssid", "")).strip(), str(d.get("passwort", ""))
        if not ssid or len(ssid) > 64 or len(passwort) > 64:
            return jsonify({"fehler": "ungueltig", "text": "WLAN-Name oder Passwort ungültig"}), 400
        try:
            wlan.verbinden(ssid, passwort)
        except WlanFehler as e:
            log.warning("Internet einrichten: Verbinden mit «%s» fehlgeschlagen: %s", ssid, e)
            return jsonify({"fehler": "wlan", "text": str(e)}), 400
        log.info("Internet einrichten: verbunden mit «%s»", ssid)
        return jsonify({"ok": True, **wlan.status()})

    @app.get("/api/betrieb/status")
    def b_status():
        v = box.store.aktive_veranstaltung()
        e = box.store.einstellungen()
        e["r2_geheimnis_gesetzt"] = bool(e.get("r2_geheimnis"))
        e["plattform_token_gesetzt"] = bool(e.get("plattform_token"))
        for k in GEHEIM:
            e.pop(k, None)
        return jsonify({
            "geraete": box.geraetestatus(),
            "veranstaltung": {**v, "sitzungen": box.store.anzahl_sitzungen(v["id"])},
            "veranstaltungen": box.store.veranstaltungen(),
            "export_basis": str(export_basis()),
            "usb_sticks": usb_sticks(),
            "ordner_oeffnen_moeglich": hasattr(os, "startfile"),
            "standard_pin": str(box.e("betreiber_pin")) == STANDARD_EINSTELLUNGEN["betreiber_pin"],
            "kontingent": box.kontingent(),
            "rolle": box.rolle(),
            "einstellungen": e,
            "themen": {k: t["titel"] for k, t in THEMEN.items()},
            "rahmen": [{"id": k, **r} for k, r in RAHMEN.items()],   # Liste: Reihenfolge bleibt
            "auftraege": box.store.druckauftraege(limit=30),
            "protokoll": protokoll_ende(box.daten / "protokoll" / "fotobox.log", 40),
        })

    @app.post("/api/betrieb/auftrag/<did>/<aktion>")
    def b_auftrag(did, aktion):
        if aktion == "nachdrucken":
            return jsonify(box.nachdrucken(did))
        box.auftrag_entscheiden(did, aktion)
        return jsonify({"ok": True})

    @app.post("/api/betrieb/einstellungen")
    def b_einstellungen():
        daten = request.get_json(silent=True) or {}
        for k, wert in daten.items():
            if k not in AENDERBAR:
                return jsonify({"fehler": f"unbekannt: {k}"}), 400
            typ = AENDERBAR[k]
            if typ is bool and not isinstance(wert, bool):
                return jsonify({"fehler": f"ungültig: {k}"}), 400
            try:
                wert = typ(wert)
            except (TypeError, ValueError):
                return jsonify({"fehler": f"ungültig: {k}"}), 400
            if k == "galerie_anbieter" and wert not in ("simuliert", "r2", "plattform"):
                return jsonify({"fehler": f"ungültig: {k}"}), 400
            if k == "thema" and wert not in THEMEN:
                return jsonify({"fehler": f"ungültig: {k}"}), 400
            if k == "ausloese_vorlauf_ms" and not 0 <= wert <= 2000:
                return jsonify({"fehler": "ungültig: ausloese_vorlauf_ms", "text": "Auslösen vorziehen: 0 bis 2000 ms"}), 400
            if k == "wlan_code" and wert and not (wert.isdigit() and 4 <= len(wert) <= 8):
                return jsonify({"fehler": "ungültig: wlan_code", "text": "Kunden-Code: 4 bis 8 Ziffern"}), 400
            if k == "wlan_code" and wert and wert == str(box.e("betreiber_pin")):
                return jsonify({"fehler": "ungültig: wlan_code", "text": "Kunden-Code darf nicht gleich wie die PIN sein"}), 400
            box.store.setze_einstellung(k, wert)
            log.info("Einstellung geändert: %s = %s", k, wert)
        return jsonify({"ok": True})

    @app.post("/api/betrieb/veranstaltung")
    def b_veranstaltung():
        """Ändert die aktive Veranstaltung (Texte und Thema)."""
        d = request.get_json(silent=True) or {}
        v = box.store.aktive_veranstaltung()
        t = d.get("thema")
        if t is not None and t not in THEMEN:
            return jsonify({"fehler": "thema_unbekannt"}), 400
        r = d.get("rahmen", v.get("rahmen") or "klassisch")
        if r not in RAHMEN:
            return jsonify({"fehler": "rahmen_unbekannt"}), 400
        if "auftragsnummer" in d or "plattform_event_id" in d:
            vk = lies_verknuepfung({"auftragsnummer": d.get("auftragsnummer", v["auftragsnummer"]),
                                    "plattform_event_id": d.get("plattform_event_id", v["plattform_event_id"])})
            if isinstance(vk, str):
                return jsonify({"fehler": "verknuepfung", "text": vk}), 400
            box.store.verknuepfe_veranstaltung(v["id"], *vk)
        box.store.aendere_veranstaltung(v["id"], d.get("anlass", v["anlass"]), d.get("namen", v["namen"]),
                                        d.get("datum_text", v["datum_text"]), t)
        box.store.setze_karte(v["id"], r, str(d.get("karte_zeile1", v["karte_zeile1"])).strip()[:80],
                              str(d.get("karte_zeile2", v["karte_zeile2"])).strip()[:80],
                              bool(d.get("karte_zeile2_aus", v["karte_zeile2_aus"])))
        log.info("Betreiber: Veranstaltung %s geändert", v["id"])
        return jsonify({"ok": True})

    _beispiel = {"pfad": None, "bild": None}

    def beispielfoto():
        """Neuestes Foto der aktiven Veranstaltung (verkleinert, zwischengespeichert), sonst ein Platzhalter."""
        from PIL import Image, ImageDraw, ImageOps
        v = box.store.aktive_veranstaltung()
        fotos = sorted(box.ordner(v["id"], "originale").glob("*.jpg"), key=lambda p: p.stat().st_mtime)
        pfad = fotos[-1] if fotos else None
        if _beispiel["bild"] is None or _beispiel["pfad"] != pfad:
            if pfad:
                with Image.open(pfad) as f:
                    bild = ImageOps.exif_transpose(f).convert("RGB")
                    bild.thumbnail((1500, 1500))
            else:
                bild = Image.linear_gradient("L").rotate(90).resize((1500, 1000)).convert("RGB")
                bild = Image.blend(bild, Image.new("RGB", bild.size, (190, 160, 130)), 0.6)
                ImageDraw.Draw(bild).text((750, 500), "Beispielfoto", fill="white", anchor="mm",
                                          font_size=90)
            _beispiel.update(pfad=pfad, bild=bild)
        return _beispiel["bild"]

    @app.get("/api/betrieb/kartenvorschau")
    def b_kartenvorschau():
        """Vorschau der Postkarte mit den Werten aus dem Formular (noch nicht gespeichert)."""
        import io
        a = request.args
        v = {**box.store.aktive_veranstaltung(), **{k: a[k] for k in
             ("namen", "datum_text", "karte_zeile1", "karte_zeile2") if k in a}}
        v["karte_zeile2_aus"] = a.get("karte_zeile2_aus") == "1"
        rahmen = a.get("rahmen") if a.get("rahmen") in RAHMEN else "klassisch"
        thema_name = a.get("thema") if a.get("thema") in THEMEN else v["thema"]
        b = min(1800, max(200, int(a.get("breite", 900)) if str(a.get("breite", "")).isdigit() else 900))
        h = round(b * box.e("druck_hoehe_px") / box.e("druck_breite_px"))
        z1, z2 = kartentexte(v)
        logo_pfad = box.logo_datei(v)
        if logo_pfad and v.get("logo_modus") == "nur_logo":
            z1 = z2 = ""
        karte = karte_zeichnen(beispielfoto(), breite=b, hoehe=h, thema_name=thema_name,
                               zeile1=z1, zeile2=z2, rahmen=rahmen,
                               logo=logo_laden(logo_pfad) if logo_pfad else None,
                               logo_position=v.get("logo_position") or "unten_rechts")
        puffer = io.BytesIO()
        karte.save(puffer, "JPEG", quality=85)
        puffer.seek(0)
        return send_file(puffer, mimetype="image/jpeg", max_age=0)

    @app.post("/api/betrieb/veranstaltungen")
    def b_neue_veranstaltung():
        d = request.get_json(silent=True) or {}
        if not str(d.get("namen", "")).strip():
            return jsonify({"fehler": "namen_fehlt", "text": "Bitte Namen eingeben"}), 400
        t = d.get("thema") or box.e("thema")
        if t not in THEMEN:
            return jsonify({"fehler": "thema_unbekannt"}), 400
        vk = lies_verknuepfung(d)
        if isinstance(vk, str):
            return jsonify({"fehler": "verknuepfung", "text": vk}), 400
        v = box.veranstaltung_anlegen(str(d.get("anlass", "")).strip(), str(d["namen"]).strip(),
                                      str(d.get("datum_text", "")).strip(), t, bool(d.get("aktivieren")),
                                      auftragsnummer=vk[0], plattform_event_id=vk[1])
        return jsonify(v)

    # Kommende Events von der Webseite (mit der Fotokarte des Kunden) – «Starten» übernimmt alles per Knopfdruck
    @app.get("/api/betrieb/plattform/events")
    def b_plattform_events():
        return jsonify(box.plattform_events())

    @app.post("/api/betrieb/plattform/events/aktualisieren")
    def b_plattform_events_holen():
        try:
            box.plattform_events_holen()
        except GalerieFehler as f:
            return jsonify({"fehler": "plattform", "text": f"Webseite nicht erreichbar – gespeicherte Liste bleibt ({str(f)[:150]})"}), 502
        return jsonify(box.plattform_events())

    @app.post("/api/betrieb/plattform/events/<eid>/starten")
    def b_plattform_event_starten(eid):
        if not (len(eid) == 32 and all(c in "0123456789abcdef" for c in eid)):
            return jsonify({"fehler": "event_unbekannt"}), 400
        return jsonify(box.plattform_event_starten(eid))

    @app.get("/api/betrieb/plattform/event")
    def b_plattform_event():
        """Aktives Event dieser Fotobox auf der Webseite holen (Auftragsnummer, Name, Datum) – zum Übernehmen
        in eine neue Veranstaltung. Braucht Internet; ohne Internet von Hand eintragen."""
        from .galerie import PlattformGalerie
        e = box.store.einstellungen()
        g = PlattformGalerie(e["plattform_url"], e["plattform_token"], merken=box.store.setze_einstellung, zeitlimit_s=10)
        if not g.eingerichtet:
            return jsonify({"fehler": "plattform", "text": "Zugang zur Plattform fehlt (Adresse und Geräte-Token unten eintragen)"}), 400
        try:
            ev = g.konfiguration().get("event")
        except GalerieFehler as f:
            return jsonify({"fehler": "plattform", "text": str(f)[:200]}), 502
        if not ev:
            return jsonify({"fehler": "kein_event", "text": "Auf der Webseite ist dieser Fotobox kein aktives Event zugewiesen"}), 404
        return jsonify({"event": {"id": ev.get("id", ""), "name": ev.get("name", ""), "tag": ev.get("event_day", ""),
                                  "auftragsnummer": ev.get("auftragsnummer") or ""}})

    @app.post("/api/betrieb/veranstaltung/<vid>/<aktion>")
    def b_veranstaltung_aktion(vid, aktion):
        d = request.get_json(silent=True) or {}
        if aktion == "aktivieren":
            box.veranstaltung_aktivieren(vid)
            return jsonify({"ok": True})
        if aktion == "exportieren":
            ziel = str(d.get("ziel") or "")
            if not ziel:
                return jsonify(box.exportieren(vid, export_basis()))
            # Nur ein gerade eingesteckter USB-Stick ist erlaubt – nie ein beliebiger Pfad
            stick = next((s for s in usb_sticks() if s["pfad"] == ziel), None)
            if not stick:
                return jsonify({"fehler": "stick_fehlt", "text": "USB-Stick nicht gefunden – eingesteckt?"}), 400
            erg = box.exportieren(vid, Path(stick["pfad"]) / "Fotobox-Export")
            auf_stick_schreiben_abschliessen()
            return jsonify({**erg, "usb": True})
        if aktion == "ordner_oeffnen":
            ordner = Path(str(d.get("ordner", "")))
            # Nur Ordner innerhalb des Exportbereichs öffnen – nie beliebige Pfade
            if not ordner.is_dir() or export_basis().resolve() not in ordner.resolve().parents:
                return jsonify({"fehler": "ordner_ungueltig"}), 400
            if not hasattr(os, "startfile"):
                return jsonify({"fehler": "nur_windows"}), 400
            os.startfile(str(ordner))  # nur Windows; öffnet den Explorer auf diesem PC
            return jsonify({"ok": True})
        if aktion == "bilder_loeschen":
            if not secrets.compare_digest(str(d.get("pin", "")), str(box.e("betreiber_pin"))):
                time.sleep(1)
                return jsonify({"fehler": "pin", "text": "PIN falsch"}), 403
            box.bilder_in_papierkorb(vid, str(d.get("bestaetigung", "")))
            return jsonify({"ok": True})
        return jsonify({"fehler": "aktion_unbekannt"}), 400

    @app.post("/api/betrieb/rolle")
    def b_rolle():
        """Papierrolle: neue Rolle eingelegt (rest = Kapazität) oder Stand korrigiert."""
        d = request.get_json(silent=True) or {}
        try:
            rest = int(d.get("rest"))
            kapazitaet = int(d["kapazitaet"]) if d.get("kapazitaet") not in (None, "") else None
        except (TypeError, ValueError):
            return jsonify({"fehler": "ungueltig", "text": "Bitte eine Zahl eingeben"}), 400
        if not 0 <= rest <= 2000 or (kapazitaet is not None and not 1 <= kapazitaet <= 2000):
            return jsonify({"fehler": "ungueltig", "text": "Zahl zwischen 0 und 2000"}), 400
        box.rolle_setzen(rest, kapazitaet)
        return jsonify(box.rolle())

    @app.post("/api/betrieb/r2")
    def b_r2():
        """Zugangsdaten für Cloudflare R2 speichern. Ein leeres Geheimnis-Feld lässt das bisherige stehen."""
        d = request.get_json(silent=True) or {}
        # Häufige Verwechslungen beim Kopieren sofort und verständlich melden (Formate laut Cloudflare R2)
        import re
        werte = {k: str(d.get(k, "")).strip() for k in ("r2_konto_id", "r2_bucket", "r2_zugangs_id", "r2_geheimnis")}
        if werte["r2_konto_id"] and not re.fullmatch(r"[0-9a-f]{32}", werte["r2_konto_id"]):
            return jsonify({"fehler": "r2_format", "text": "Konto-ID: 32 Zeichen (0–9, a–f), steht in der Cloudflare-Adresszeile"}), 400
        if werte["r2_bucket"] and not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,61}[a-z0-9]", werte["r2_bucket"]):
            return jsonify({"fehler": "r2_format", "text": "Bucket-Name: nur Kleinbuchstaben, Zahlen und Bindestriche"}), 400
        if werte["r2_zugangs_id"] and len(werte["r2_zugangs_id"]) != 32:
            return jsonify({"fehler": "r2_format", "text": f"Access Key ID muss 32 Zeichen haben (eingegeben: {len(werte['r2_zugangs_id'])}). "
                            "Das ist der kürzere der beiden Schlüssel"}), 400
        if werte["r2_geheimnis"] and len(werte["r2_geheimnis"]) != 64:
            return jsonify({"fehler": "r2_format", "text": f"Secret Access Key muss 64 Zeichen haben (eingegeben: {len(werte['r2_geheimnis'])})"}), 400
        for k in ("r2_konto_id", "r2_bucket", "r2_oeffentliche_url", "r2_zugangs_id"):
            if k in d:
                box.store.setze_einstellung(k, str(d[k]).strip())
        if "r2_eu" in d:
            box.store.setze_einstellung("r2_eu", bool(d["r2_eu"]))
        if str(d.get("r2_geheimnis", "")).strip():
            box.store.setze_einstellung("r2_geheimnis", str(d["r2_geheimnis"]).strip())
        log.info("Betreiber: Zugangsdaten Cloudflare R2 gespeichert")
        return jsonify({"ok": True})

    @app.post("/api/betrieb/plattform")
    def b_plattform():
        """Adresse der Plattform und Geräte-Token speichern. Leeres Token-Feld lässt das bisherige stehen."""
        import re
        from urllib.parse import urlsplit
        d = request.get_json(silent=True) or {}
        url = str(d.get("plattform_url", "")).strip().rstrip("/")
        token = str(d.get("plattform_token", "")).strip()
        teile = urlsplit(url) if url else None
        lokal = bool(teile and (teile.hostname in ("127.0.0.1", "localhost") or re.fullmatch(r"(10|192\.168|172\.(1[6-9]|2\d|3[01]))\..*", teile.hostname or "")))
        if url and not (teile and teile.hostname and (teile.scheme == "https" or (teile.scheme == "http" and lokal)) and not teile.path):
            return jsonify({"fehler": "plattform_format", "text": "Adresse: https://… ohne Pfad (http nur für Tests im eigenen Netz)"}), 400
        if token and not re.fullmatch(r"[0-9a-f]{64}", token):
            return jsonify({"fehler": "plattform_format", "text": f"Geräte-Token: 64 Zeichen 0–9 und a–f (eingegeben: {len(token)})"}), 400
        if "plattform_url" in d:
            box.store.setze_einstellung("plattform_url", url)
        if token:
            box.store.setze_einstellung("plattform_token", token)
        log.info("Betreiber: Zugang Fotikaste-Plattform gespeichert")
        return jsonify({"ok": True})

    @app.post("/api/betrieb/plattform/testen")
    def b_plattform_testen():
        from .galerie import PlattformGalerie
        e = box.store.einstellungen()
        g = PlattformGalerie(e["plattform_url"], e["plattform_token"], merken=box.store.setze_einstellung, zeitlimit_s=10)
        if not g.eingerichtet:
            return jsonify({"ok": False, "schritte": ["Adresse oder Geräte-Token fehlt"]})
        try:
            k = g.konfiguration()
        except GalerieFehler as f:
            log.warning("Plattform-Verbindungstest fehlgeschlagen: %s", f)
            return jsonify({"ok": False, "schritte": [str(f)]})
        ev = k.get("event")
        schritte = [f"Verbindung: ok (Gerät «{k['geraet']['name']}»)",
                    f"Aktives Event: «{ev['name']}»" if ev else "Aktives Event: keins – im Plattform-Admin ein Event aktivieren"]
        log.info("Plattform-Verbindungstest: %s", "; ".join(schritte))
        return jsonify({"ok": bool(ev), "schritte": schritte})

    @app.post("/api/betrieb/r2/testen")
    def b_r2_testen():
        e = box.store.einstellungen()
        g = R2Galerie(e["r2_konto_id"], e["r2_bucket"], e["r2_zugangs_id"], e["r2_geheimnis"],
                      e["r2_oeffentliche_url"], eu=bool(e["r2_eu"]), zeitlimit_s=15)
        try:
            schritte = g.verbindung_testen()
        except GalerieFehler as f:
            log.warning("R2-Verbindungstest fehlgeschlagen: %s", f)
            return jsonify({"ok": False, "schritte": [str(f)]})
        ok = all("FEHLER" not in s for s in schritte)
        log.info("R2-Verbindungstest: %s", "; ".join(schritte))
        return jsonify({"ok": ok, "schritte": schritte})

    @app.post("/api/betrieb/pin")
    def b_pin():
        d = request.get_json(silent=True) or {}
        alt, neu = str(d.get("alt", "")), str(d.get("neu", ""))
        if not secrets.compare_digest(alt, str(box.e("betreiber_pin"))):
            time.sleep(1)
            return jsonify({"fehler": "pin", "text": "Bisherige PIN falsch"}), 403
        if not (neu.isdigit() and 4 <= len(neu) <= 8):
            return jsonify({"fehler": "pin_format", "text": "Neue PIN: 4 bis 8 Ziffern"}), 400
        box.store.setze_einstellung("betreiber_pin", neu)
        log.info("Betreiber-PIN geändert")
        return jsonify({"ok": True})

    return app


def export_basis() -> Path:
    """Exportziel: Ordner «Bilder\\Fotobox-Export» des Windows-Benutzers."""
    return Path.home() / "Pictures" / "Fotobox-Export"


def protokoll_ende(pfad: Path, zeilen: int) -> list[str]:
    try:
        with open(pfad, encoding="utf-8", errors="replace") as f:
            return f.readlines()[-zeilen:]
    except OSError:
        return []
