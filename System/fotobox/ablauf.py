"""Sitzungsablauf: das «Gehirn» der Fotobox.

Hier wird entschieden, was erlaubt ist – unabhängig von der Oberfläche:
  * immer nur eine aktive Sitzung und eine laufende Aufnahme
  * höchstens N Wiederholungen und M Abzüge
  * pro Sitzung höchstens EIN Druckauftrag (auch bei Doppeldruck oder Neustart)
  * Fotos der Gäste sind nur während ihrer eigenen Sitzung abrufbar
"""
from __future__ import annotations

import json
import logging
from datetime import datetime
import secrets
import shutil
import threading
import time
from pathlib import Path

from . import bild
from .drucker import SimulierterDrucker, freier_speicher_mb
from .galerie import GalerieFehler, PlattformGalerie, R2Galerie, SimulierteGalerie
from .kamera import KameraFehler, SimulierteKamera, erstelle_kamera, mit_zeitlimit
from .store import Store, jetzt as _jetzt
from .themen import THEMEN

log = logging.getLogger("fotobox")

KAMERA_ZEITLIMIT_S = 30  # muss grösser sein als das eigene Zeitlimit der echten Kamera (25 s)
DRUCK_ZEITLIMIT_S = 120
MIN_FREIER_SPEICHER_MB = 300
UPLOAD_INTERVALL_S = 15      # so oft versucht die Fotobox, wartende Fotos hochzuladen
EVENTS_INTERVALL_S = 600     # so oft holt die Fotobox die kommenden Events von der Webseite (wenn Internet da ist)
MAX_UPLOAD_VERSUCHE = 200    # danach «fehlgeschlagen» (bei 15 s Abstand ca. 50 Minuten)


class FotoboxFehler(Exception):
    """code wird von der Oberfläche in eine freundliche Meldung übersetzt."""

    def __init__(self, code: str, text: str = ""):
        super().__init__(text or code)
        self.code = code


class Fotobox:
    def __init__(self, daten: Path, kamera=None, drucker=None, galerie=None,
                 sim_galerie_url="http://127.0.0.1:8080/galerie-sim"):
        self.daten = daten
        daten.mkdir(parents=True, exist_ok=True)
        self.store = Store(daten / "fotobox.db")
        self._feste_kamera = kamera
        self._sim_kamera = SimulierteKamera(lambda: self.store.einstellung("sim_kamera_verhalten"))
        self._echte_kameras = {}
        self._fester_drucker = drucker
        self._echte_drucker = {}
        self._sim_drucker = SimulierterDrucker(
            daten / "druck_simulation",
            verhalten=lambda: self.store.einstellung("sim_drucker_verhalten"),
            verhalten_zuruecksetzen=lambda: self.store.setze_einstellung("sim_drucker_verhalten", "ok"),
            dauer=lambda: self.store.einstellung("sim_druck_dauer_s"),
        )
        self._lock = threading.Lock()
        self._aktiv: str | None = None
        self._start_anfrage: str | None = None
        self._aufnahme_laeuft = False
        self._livebild_an = False
        self._livebild_zuletzt = 0.0
        self.speicher_mb = lambda: freier_speicher_mb(self.daten)
        self._feste_galerie = galerie
        self._sim_galerie = SimulierteGalerie(
            daten / "galerie_simulation", sim_galerie_url,
            verhalten=lambda: self.store.einstellung("sim_galerie_verhalten"))
        self._upload_lock = threading.Lock()
        threading.Thread(target=self._galerie_arbeiter, daemon=True).start()

        # Kamera-Prüfung im Hintergrund (dauert bei echter Kamera ca. 3 s), damit der
        # Gast beim Start nicht warten muss: status() liest dann nur den Zwischenspeicher.
        if kamera is None:
            threading.Thread(target=self._kamera_beobachten, daemon=True).start()

        # Aufräumen nach einem Neustart
        self.store.offene_sitzungen_beenden("neustart")
        n = self.store.unterbrochene_auftraege_markieren()
        if n:
            log.warning("%d Druckauftrag/-aufträge nach Neustart auf «unbekannt» gesetzt", n)

    @property
    def galerie(self):
        """Welche Galerie gilt, entscheidet «galerie_anbieter» – umschaltbar ohne Neustart."""
        if self._feste_galerie:
            return self._feste_galerie
        e = self.store.einstellungen()
        if e["galerie_anbieter"] == "plattform":
            schluessel = (e["plattform_url"], e["plattform_token"])
            if getattr(self, "_plattform", None) is None or self._plattform[0] != schluessel:
                # eine Instanz behalten, damit der Verbindungsstatus zwischengespeichert bleibt
                self._plattform = (schluessel, PlattformGalerie(e["plattform_url"], e["plattform_token"],
                                                               merken=self.store.setze_einstellung,
                                                               erinnern=lambda k: self.store.einstellung(k),
                                                               event_fuer=self._plattform_event_von))
            return self._plattform[1]
        if e["galerie_anbieter"] == "r2":
            return R2Galerie(e["r2_konto_id"], e["r2_bucket"], e["r2_zugangs_id"], e["r2_geheimnis"],
                             e["r2_oeffentliche_url"], eu=bool(e["r2_eu"]))
        return self._sim_galerie

    @property
    def drucker(self):
        """Welcher Drucker gilt, entscheidet «drucker_modus» (simuliert | cups) – umschaltbar ohne Neustart."""
        if self._fester_drucker:
            return self._fester_drucker
        if self.e("drucker_modus") != "cups":
            return self._sim_drucker
        schluessel = (self.e("drucker_name"), self.e("druck_medium"))
        if schluessel not in self._echte_drucker:
            from .drucker_cups import CupsDrucker  # noqa: PLC0415
            self._echte_drucker[schluessel] = CupsDrucker(druckername=schluessel[0], medium=schluessel[1])
        return self._echte_drucker[schluessel]

    @property
    def kamera(self):
        """Welche Kamera gilt, entscheidet die Einstellung «kamera_modus» – umschaltbar ohne Neustart."""
        if self._feste_kamera:
            return self._feste_kamera
        modus = self.e("kamera_modus")
        if modus == "simuliert":
            return self._sim_kamera
        if modus not in self._echte_kameras:
            self._echte_kameras[modus] = erstelle_kamera(modus, None, lambda: bool(self.e("kamera_autofokus")))
        return self._echte_kameras[modus]

    def _kamera_beobachten(self):
        while True:
            try:
                # Livebild-Wächter: Holt niemand mehr Bilder ab (z. B. Browser geschlossen),
                # wird das Livebild gestoppt – schont Akku und Sensor.
                if self._livebild_an and time.monotonic() - self._livebild_zuletzt > 10:
                    log.info("Livebild gestoppt (keine Abrufe mehr)")
                    self.livebild_stoppen()
                k = self.kamera
                if not k.simuliert:
                    k.status(frisch=True)  # frische Prüfung, Ergebnis landet im Zwischenspeicher
            except Exception:  # noqa: BLE001 – z. B. Datenbank geschlossen beim Beenden
                return
            time.sleep(6)

    # ---------- Hilfen ----------
    def e(self, schluessel):
        return self.store.einstellung(schluessel)

    def _plattform_event_von(self, vid: str) -> str:
        v = self.store.veranstaltung(vid)
        return (v or {}).get("plattform_event_id") or ""

    def veranstaltungsordner(self, vid: str) -> Path:
        """Eigener Ordner pro Veranstaltung (mit Auftragsnummer und Name); ältere heissen wie ihre Kennung."""
        v = self.store.veranstaltung(vid)
        return self.daten / "veranstaltungen" / ((v or {}).get("ordner") or vid)

    def ordner(self, vid: str, art: str) -> Path:
        return self.veranstaltungsordner(vid) / art

    def logo_datei(self, v: dict) -> Path | None:
        """Logo der Veranstaltung (logo.png im Ordner), nur wenn eine Position gesetzt ist."""
        if not (v and v.get("logo_position")):
            return None
        pfad = self.veranstaltungsordner(v["id"]) / "logo.png"
        return pfad if pfad.exists() else None

    def _logo_zwischenspeicher(self, event_id: str) -> Path:
        return self.daten / "logos" / f"{event_id}.png"

    def _logos_holen(self, events: list[dict]):
        """Logos der kommenden Events herunterladen (nur neue oder geänderte), geprüft und als PNG gespeichert."""
        import hashlib
        for ev in events:
            logo = (ev.get("karte") or {}).get("logo")
            if not logo:
                continue
            ziel = self._logo_zwischenspeicher(ev["id"])
            merk = ziel.with_suffix(".sha256")
            if ziel.exists() and merk.exists() and merk.read_text() == str(logo.get("sha256") or ""):
                continue
            try:
                roh = self._plattform_galerie().logo(ev["id"])
            except GalerieFehler as e:
                log.warning("Logo für Event %s nicht geladen: %s", ev["id"], e)
                continue
            if logo.get("sha256") and hashlib.sha256(roh).hexdigest() != logo["sha256"]:
                log.warning("Logo für Event %s: Prüfsumme stimmt nicht", ev["id"])
                continue
            ziel.parent.mkdir(parents=True, exist_ok=True)
            tmp = ziel.with_suffix(".roh")
            tmp.write_bytes(roh)
            bildlogo = bild.logo_laden(tmp)
            tmp.unlink(missing_ok=True)
            if bildlogo is None:
                log.warning("Logo für Event %s ist kein gültiges PNG/JPG", ev["id"])
                continue
            bildlogo.save(ziel, "PNG")
            merk.write_text(str(logo.get("sha256") or ""))
            log.info("Logo für Event %s gespeichert", ev["id"])

    def _pruefe_aktiv(self, sid):
        if sid != self._aktiv:
            raise FotoboxFehler("sitzung_ungueltig", "Sitzung ist nicht (mehr) aktiv")
        s = self.store.sitzung(sid)
        if not s or s["status"] != "aktiv":
            raise FotoboxFehler("sitzung_ungueltig")
        return s

    def kontingent(self) -> dict:
        v = self.store.aktive_veranstaltung()
        z = self.store.zaehler(v["id"])
        modus_sim = self.drucker.simuliert
        verbraucht = z["simuliert"] if modus_sim else z["echt"]
        gesamt = int(self.e("druckkontingent"))
        return {"gesamt": gesamt, "verbraucht": verbraucht, "reserviert": z["reserviert"],
                "verbleibend": max(0, gesamt - verbraucht - z["reserviert"]), "modus_simuliert": modus_sim,
                "echt": z["echt"], "simuliert": z["simuliert"], "fehlgeschlagen": z["fehlgeschlagen"]}

    # ---------- Gästeablauf ----------
    def sitzung_starten(self, anfrage_id: str | None = None) -> dict:
        with self._lock:
            # Doppeldruck auf «Start»: dieselbe Anfrage liefert dieselbe Sitzung
            if anfrage_id and anfrage_id == self._start_anfrage and self._aktiv:
                return self.store.sitzung(self._aktiv)
            if self._aufnahme_laeuft:
                raise FotoboxFehler("beschaeftigt")
            if self.speicher_mb() < MIN_FREIER_SPEICHER_MB:
                log.error("Zu wenig freier Speicher: %.0f MB", self.speicher_mb())
                raise FotoboxFehler("speicher_voll")
            if not self.kamera.status()["bereit"]:
                log.error("Sitzung nicht gestartet: Kamera nicht bereit (%s)", self.kamera.status()["text"])
                raise FotoboxFehler("kamera_nicht_bereit")
            vorherige = self._aktiv
            if self._aktiv:
                self.store.aktualisiere_sitzung(self._aktiv, status="abgebrochen", beendet=_jetzt())
            v = self.store.aktive_veranstaltung()
            s = self.store.neue_sitzung(v["id"])
            self._aktiv, self._start_anfrage = s["id"], anfrage_id
            log.info("Sitzung %s gestartet", s["id"])
        if vorherige:
            self._alle_fotos_hochladen(vorherige)   # abgebrochene Sitzung mit Foto zählt auch
        return s

    def aufnehmen(self, sid: str) -> dict:
        with self._lock:
            s = self._pruefe_aktiv(sid)
            if self._aufnahme_laeuft:
                raise FotoboxFehler("beschaeftigt")
            if s["aufnahmen"] >= 1 + int(self.e("max_wiederholungen")):
                raise FotoboxFehler("keine_wiederholung")
            self._aufnahme_laeuft = True
        try:
            v = self.store.veranstaltung(s["veranstaltung_id"])
            nr = s["aufnahmen"] + 1
            original = self.ordner(v["id"], "originale") / f"{sid}_{nr}.jpg"
            karte = self.ordner(v["id"], "karten") / f"{sid}.jpg"
            vorschau = self.ordner(v["id"], "vorschau") / f"{sid}.jpg"
            t0 = time.monotonic()
            try:
                mit_zeitlimit(lambda: self.kamera.aufnehmen(original), KAMERA_ZEITLIMIT_S)
            except KameraFehler as e:
                log.error("Kamerafehler in %s: %s (%s)", sid, e, e.code)
                raise FotoboxFehler("kamera_" + e.code) from e
            t1 = time.monotonic()
            try:
                vorschau.parent.mkdir(parents=True, exist_ok=True)
                zeile1, zeile2 = bild.kartentexte(v)
                logo = self.logo_datei(v)
                if logo and v.get("logo_modus") == "nur_logo":
                    zeile1 = zeile2 = ""   # Kunde wollte nur das Logo, ohne Text
                bild.postkarte(original, karte, breite=int(self.e("druck_breite_px")),
                               hoehe=int(self.e("druck_hoehe_px")), dpi=int(self.e("druck_dpi")),
                               thema_name=v["thema"], namen=zeile1, datum_text=zeile2, rahmen=v.get("rahmen") or "klassisch",
                               logo=logo, logo_position=v.get("logo_position") or bild.STANDARD_LOGO_POSITION)
                bild.vorschau(karte, vorschau)
            except OSError as e:
                log.exception("Speichern fehlgeschlagen in %s", sid)
                raise FotoboxFehler("speichern", str(e)) from e
            log.info("Aufnahme %s #%d: Kamera %.1fs, Bild %.1fs", sid, nr, t1 - t0, time.monotonic() - t1)
            self.store.aktualisiere_sitzung(sid, aufnahmen=nr, original=str(original),
                                            karte=str(karte), vorschau=str(vorschau))
            return {"aufnahme": nr, "wiederholungen_uebrig": 1 + int(self.e("max_wiederholungen")) - nr}
        finally:
            with self._lock:
                self._aufnahme_laeuft = False
            self.livebild_stoppen()  # nach dem Foto wird kein Livebild mehr gebraucht

    # ---------- Livebild ----------
    def livebild_starten(self, sid: str) -> bool:
        """True = Livebild läuft. False = kein Livebild (ausgeschaltet oder Kamera kann es nicht);
        der Ablauf funktioniert dann einfach ohne."""
        with self._lock:
            self._pruefe_aktiv(sid)
        if not self.e("livebild"):
            return False
        try:
            self.kamera.livebild_start()
        except KameraFehler as e:
            log.warning("Livebild nicht verfügbar: %s", e)
            return False
        self._livebild_an = True
        self._livebild_zuletzt = time.monotonic()
        return True

    def livebild_bild(self, sid: str) -> bytes:
        with self._lock:
            self._pruefe_aktiv(sid)          # Livebild nur für die laufende Sitzung
        if not self._livebild_an:
            raise FotoboxFehler("kein_livebild")
        self._livebild_zuletzt = time.monotonic()
        try:
            return self.kamera.livebild_bild()
        except KameraFehler as e:
            raise FotoboxFehler("kein_livebild", str(e)) from e

    def vorfokussieren(self, sid: str) -> bool:
        """Beim Start des Countdowns: Kamera schon scharfstellen lassen (nur mit laufendem Livebild)."""
        with self._lock:
            self._pruefe_aktiv(sid)
        if not self._livebild_an:
            return False
        try:
            self.kamera.vorfokussieren()
            return True
        except Exception:  # noqa: BLE001 – ohne Vorfokus stellt die Kamera beim Auslösen selbst scharf
            log.exception("Vorfokussieren fehlgeschlagen")
            return False

    def livebild_stoppen(self):
        if self._livebild_an:
            self._livebild_an = False
            try:
                self.kamera.livebild_stop()
            except Exception:  # noqa: BLE001 – Stoppen darf nie den Ablauf stören
                log.exception("Livebild stoppen fehlgeschlagen")

    def vorschau_datei(self, sid: str) -> Path:
        with self._lock:
            s = self._pruefe_aktiv(sid)
        if not s["vorschau"]:
            raise FotoboxFehler("keine_aufnahme")
        return Path(s["vorschau"])

    def drucken(self, sid: str, abzuege: int) -> dict:
        with self._lock:
            s = self._pruefe_aktiv(sid)
            if not s["karte"]:
                raise FotoboxFehler("keine_aufnahme")
            if not 1 <= abzuege <= int(self.e("max_abzuege_pro_sitzung")):
                raise FotoboxFehler("abzuege_ungueltig")
            vorhanden = [a for a in self.store.druckauftraege(limit=1000) if a["sitzung_id"] == sid]
            if not vorhanden and abzuege > self.kontingent()["verbleibend"]:
                raise FotoboxFehler("kontingent")
            auftrag, neu = self.store.neuer_druckauftrag(
                sid, s["veranstaltung_id"], abzuege, self.drucker.simuliert, s["karte"])
        if neu:
            self._einreichen(auftrag)
        else:
            log.info("Doppelter Druckwunsch für %s ignoriert (Auftrag %s)", sid, auftrag["id"])
        return self.store.druckauftrag(auftrag["id"])

    def _einreichen(self, auftrag: dict):
        did = auftrag["id"]
        drucker = self.drucker  # derselbe Drucker auch fürs Beobachten, selbst wenn umgeschaltet wird
        try:
            drucker.einreichen(did, Path(auftrag["datei"]), auftrag["abzuege"])
        except Exception as e:  # noqa: BLE001
            log.exception("Druckauftrag %s konnte nicht übergeben werden", did)
            self.store.setze_druckstatus(did, "fehlgeschlagen", f"Übergabe fehlgeschlagen: {e}")
            return
        self.store.setze_druckstatus(did, "warteschlange")
        log.info("Druckauftrag %s übergeben (%d Abzug/Abzüge)", did, auftrag["abzuege"])
        threading.Thread(target=self._druck_beobachten, args=(did, drucker), daemon=True).start()

    def _druck_beobachten(self, did: str, drucker=None):
        drucker = drucker or self.drucker
        ende = time.monotonic() + DRUCK_ZEITLIMIT_S
        while time.monotonic() < ende:
            erg = drucker.ergebnis(did)
            if erg != "warteschlange":
                meldung = {"fehlgeschlagen": "Drucker meldet Fehler",
                           "unbekannt": "Drucker liefert keinen eindeutigen Status"}.get(erg)
                self.store.setze_druckstatus(did, erg, meldung)
                (log.info if erg == "erfolgreich" else log.error)("Druckauftrag %s: %s", did, erg)
                return
            time.sleep(0.3)
        self.store.setze_druckstatus(did, "unbekannt", "Zeitüberschreitung beim Warten auf den Drucker")
        log.error("Druckauftrag %s: Zeitüberschreitung", did)

    def druckstatus(self, did: str) -> str:
        a = self.store.druckauftrag(did)
        if not a:
            raise FotoboxFehler("auftrag_unbekannt")
        return a["status"]

    def sitzung_beenden(self, sid: str, grund: str = "beendet"):
        with self._lock:
            if sid == self._aktiv:
                self.store.aktualisiere_sitzung(sid, status=grund if grund in ("beendet", "abgebrochen", "inaktiv") else "beendet",
                                                beendet=_jetzt())
                self._aktiv = None
                self._start_anfrage = None
                log.info("Sitzung %s: %s", sid, grund)
        self._alle_fotos_hochladen(sid)
        self.livebild_stoppen()  # nach Sitzungsende nie ein Livebild weiterlaufen lassen

    # ---------- Betreiber ----------
    def nachdrucken(self, did: str) -> dict:
        with self._lock:
            alt = self.store.druckauftrag(did)
            if not alt or alt["status"] != "fehlgeschlagen":
                raise FotoboxFehler("aktion_ungueltig", "Nur fehlgeschlagene Aufträge können nachgedruckt werden")
            nr = 1 + sum(1 for a in self.store.druckauftraege(limit=10000) if a["nachdruck_von"] == did)
            neu, _ = self.store.neuer_druckauftrag(f"{alt['sitzung_id']}#nachdruck{nr}", alt["veranstaltung_id"],
                                                   alt["abzuege"], self.drucker.simuliert, alt["datei"], nachdruck_von=did)
            self.store.setze_druckstatus(did, "ersetzt", f"Nachdruck: {neu['id']}")
        log.info("Betreiber: Nachdruck %s für %s", neu["id"], did)
        self._einreichen(neu)
        return self.store.druckauftrag(neu["id"])

    def auftrag_entscheiden(self, did: str, entscheidung: str):
        a = self.store.druckauftrag(did)
        if not a:
            raise FotoboxFehler("auftrag_unbekannt")
        erlaubt = {"unbekannt": {"wurde_gedruckt": "erfolgreich", "nicht_gedruckt": "fehlgeschlagen"},
                   "fehlgeschlagen": {"verwerfen": "verworfen"}}
        neu = erlaubt.get(a["status"], {}).get(entscheidung)
        if not neu:
            raise FotoboxFehler("aktion_ungueltig")
        self.store.setze_druckstatus(did, neu, f"Entscheid Betreiber: {entscheidung}")
        log.info("Betreiber: Auftrag %s %s -> %s", did, a["status"], neu)

    # ---------- Veranstaltungen (Betreiber) ----------
    def veranstaltung_anlegen(self, anlass, namen, datum_text, thema, aktivieren=False,
                              auftragsnummer="", plattform_event_id="") -> dict:
        with self._lock:
            if aktivieren and (self._aktiv or self._aufnahme_laeuft):
                raise FotoboxFehler("sitzung_laeuft", "Bitte warten, bis die laufende Gästesitzung beendet ist")
            v = self.store.neue_veranstaltung(anlass, namen, datum_text, thema, aktiv=aktivieren,
                                              auftragsnummer=auftragsnummer, plattform_event_id=plattform_event_id)
        log.info("Betreiber: Veranstaltung angelegt %s (%s %s)%s", v["id"], anlass, namen, " und aktiviert" if aktivieren else "")
        return v

    def veranstaltung_aktivieren(self, vid: str):
        with self._lock:
            if self._aktiv or self._aufnahme_laeuft:
                raise FotoboxFehler("sitzung_laeuft", "Bitte warten, bis die laufende Gästesitzung beendet ist")
            v = self.store.veranstaltung(vid)
            if not v:
                raise FotoboxFehler("veranstaltung_unbekannt")
            if v["bilder_status"] != "vorhanden":
                raise FotoboxFehler("aktion_ungueltig", "Bilder dieser Veranstaltung liegen im Papierkorb")
            self.store.aktiviere_veranstaltung(vid)
        log.info("Betreiber: Veranstaltung %s aktiviert", vid)

    def exportieren(self, vid: str, basis: Path) -> dict:
        """Kopiert Originale und Postkarten in einen Exportordner. Kopieren, nicht verschieben:
        Die Fotobox behält ihre Dateien. Bereits vorhandene Dateien werden übersprungen."""
        v = self.store.veranstaltung(vid)
        if not v:
            raise FotoboxFehler("veranstaltung_unbekannt")
        name = "".join(c if c.isalnum() or c in " -_&" else "_" for c in f"{v['anlass']} {v['namen']}").strip()
        nummer = "".join(c for c in (v.get("auftragsnummer") or "") if c.isalnum() or c == "-")
        ziel = basis / f"{nummer + ' ' if nummer else ''}{name} ({v['erstellt'][:10]})"
        anzahl = {"originale": 0, "postkarten": 0}
        try:
            for art, unterordner in (("originale", "Originale"), ("karten", "Postkarten")):
                quelle = self.ordner(vid, art)
                if not quelle.exists():
                    continue
                (ziel / unterordner).mkdir(parents=True, exist_ok=True)
                for datei in sorted(quelle.glob("*.jpg")):
                    if "_FALSCHE_KAMERA" in datei.name:
                        continue
                    z = ziel / unterordner / datei.name
                    if not (z.exists() and z.stat().st_size == datei.stat().st_size):
                        shutil.copy2(datei, z)
                    anzahl["originale" if art == "originale" else "postkarten"] += 1
        except OSError as e:
            log.exception("Export fehlgeschlagen")
            raise FotoboxFehler("export", str(e)) from e
        log.info("Betreiber: Export %s nach %s (%s)", vid, ziel, anzahl)
        return {"ordner": str(ziel), **anzahl}

    def bilder_in_papierkorb(self, vid: str, bestaetigung: str):
        """Löscht NICHT endgültig, sondern verschiebt die Bilder in daten/papierkorb.
        Von dort kann man sie im Explorer zurückholen oder endgültig löschen."""
        if bestaetigung != "LÖSCHEN":
            raise FotoboxFehler("bestaetigung_fehlt", "Zum Bestätigen LÖSCHEN eingeben")
        with self._lock:
            v = self.store.veranstaltung(vid)
            if not v:
                raise FotoboxFehler("veranstaltung_unbekannt")
            if v["aktiv"]:
                raise FotoboxFehler("aktion_ungueltig", "Die aktive Veranstaltung kann nicht gelöscht werden – zuerst eine andere aktivieren")
            quelle = self.veranstaltungsordner(vid)
            if quelle.exists():
                ziel = self.daten / "papierkorb" / f"{quelle.name}_{time.strftime('%Y%m%d-%H%M%S')}"
                ziel.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(quelle), str(ziel))
            self.store.setze_bilder_status(vid, "im_papierkorb")
        log.warning("Betreiber: Bilder der Veranstaltung %s in den Papierkorb verschoben", vid)

    # ---------- Online-Galerie ----------
    def galerie_freigeben(self, sid: str) -> dict:
        """Gast möchte sein Foto aufs Handy: Upload-Auftrag anlegen und die Adresse für den
        QR-Code sofort zurückgeben – auch wenn gerade kein Internet da ist."""
        with self._lock:
            s = self._pruefe_aktiv(sid)
        if self.e("galerie_modus") == "aus":
            raise FotoboxFehler("galerie_aus")
        if not s["karte"]:
            raise FotoboxFehler("keine_aufnahme")
        u = self._upload_einreihen(s)
        log.info("Sitzung %s: Foto für die Online-Galerie freigegeben", sid)
        return {"url": u["url"], "status": u["status"], "tage": int(self.e("galerie_tage"))}

    def _upload_einreihen(self, s: dict) -> dict:
        """Upload-Auftrag für eine Sitzung (höchstens einer – ein zweiter Aufruf liefert den bestehenden)."""
        galerie = self.galerie
        # Lange Zufallskennung: Die Adresse lässt sich nicht erraten (ca. 128 Bit)
        schluessel = galerie.neuer_schluessel(s["veranstaltung_id"])
        # Foto ohne Rahmen nur zur Plattform (für den Veranstalter); das Original selbst bleibt unverändert
        original = (s.get("original") or "") if isinstance(galerie, PlattformGalerie) else ""
        u = self.store.upload_anlegen(s["id"], s["veranstaltung_id"], s["karte"], schluessel,
                                      galerie.url(schluessel), original)
        threading.Thread(target=self.galerie_abarbeiten, daemon=True).start()  # sofort versuchen
        return u

    def _alle_fotos_hochladen(self, sid: str):
        """Nach der Sitzung: Bei der Plattform jedes Foto hochladen (Kundenkonto des Veranstalters),
        auch wenn der Gast nicht «Aufs Handy» gewählt hat. Fehler hier stören den Gästeablauf nie."""
        try:
            if not (self.e("galerie_alle_fotos") and self.e("galerie_modus") != "aus"
                    and self.e("galerie_anbieter") == "plattform"):
                return
            s = self.store.sitzung(sid)
            if s and s["karte"]:
                self._upload_einreihen(s)
        except Exception:  # noqa: BLE001
            log.exception("Sitzung %s: Upload für den Veranstalter konnte nicht eingereiht werden", sid)

    def galerie_abarbeiten(self, warten: bool = False) -> int:
        """Lädt alle wartenden Fotos hoch. Fehler (z. B. kein Internet) -> später erneut versuchen.
        warten=False: läuft schon ein Durchgang, sofort zurückkehren (Hintergrund-Arbeiter)."""
        if not self._upload_lock.acquire(blocking=warten, timeout=30 if warten else -1):
            return 0  # läuft schon
        hochgeladen = 0
        try:
            for u in self.store.uploads("wartend"):
                try:
                    self.galerie.hochladen(Path(u["datei"]), u["schluessel"],
                                           Path(u["original"]) if u.get("original") else None)
                except (GalerieFehler, OSError) as e:
                    endgueltig = u["versuche"] + 1 >= MAX_UPLOAD_VERSUCHE
                    self.store.upload_ergebnis(u["id"], "fehlgeschlagen" if endgueltig else "wartend", str(e)[:300])
                    if endgueltig:
                        log.error("Upload %s endgültig fehlgeschlagen: %s", u["id"], e)
                    break  # ohne Internet die übrigen gar nicht erst versuchen
                self.store.upload_ergebnis(u["id"], "online")
                hochgeladen += 1
        finally:
            self._upload_lock.release()
        if hochgeladen:
            log.info("Online-Galerie: %d Foto(s) hochgeladen", hochgeladen)
        return hochgeladen

    def _galerie_arbeiter(self):
        zuletzt_events = 0.0
        while True:
            time.sleep(UPLOAD_INTERVALL_S)
            try:
                self.galerie_abarbeiten()
            except Exception:  # noqa: BLE001 – z. B. Datenbank geschlossen beim Beenden
                return
            try:
                if self.e("galerie_anbieter") == "plattform":
                    self._start_nachholen()
                    if time.monotonic() - zuletzt_events > EVENTS_INTERVALL_S:
                        zuletzt_events = time.monotonic()
                        self.plattform_events_holen()
            except GalerieFehler:
                pass   # kein Internet – später erneut
            except Exception:  # noqa: BLE001
                log.exception("Events von der Webseite: unerwarteter Fehler")

    # ---------- Events von der Webseite (Fotokarte des Kunden) ----------
    def _plattform_galerie(self) -> PlattformGalerie:
        g = self.galerie
        if not isinstance(g, PlattformGalerie):
            raise FotoboxFehler("plattform_aus", "Online-Speicher ist nicht «Fotikaste-Plattform»")
        return g

    def plattform_events_holen(self) -> list[dict]:
        """Kommende Events holen und speichern (wirft GalerieFehler ohne Internet)."""
        events = self._plattform_galerie().events()
        self.store.setze_einstellung("plattform_events", json.dumps(events, ensure_ascii=False))
        self._logos_holen(events)
        self.store.setze_einstellung("plattform_events_stand", _jetzt())
        log.info("Events von der Webseite geholt: %d", len(events))
        return events

    def plattform_events(self) -> dict:
        """Gespeicherte Liste (auch offline) mit Hinweis, was davon schon auf der Fotobox läuft."""
        try:
            events = json.loads(self.e("plattform_events") or "[]")
        except ValueError:
            events = []
        aktiv = self.store.aktive_veranstaltung()
        for ev in events:
            v = self.store.veranstaltung_von_event(ev["id"])
            ev["lokal"] = {"veranstaltung": v["id"], "aktiv": bool(aktiv and aktiv["id"] == v["id"]),
                           "neue_angaben": int(ev.get("karte", {}).get("version", 0)) > int(v.get("karte_version") or 0)} if v else None
            ev["logo_bereit"] = self._logo_zwischenspeicher(ev["id"]).exists() if (ev.get("karte") or {}).get("logo") else None
        return {"events": events, "stand": self.e("plattform_events_stand"), "start_offen": self.e("plattform_start_offen")}

    def plattform_event_starten(self, event_id: str) -> dict:
        """Ein Knopfdruck: Veranstaltung mit der Fotokarte des Kunden anlegen (oder aktualisieren) und aktivieren.
        Funktioniert mit der gespeicherten Liste auch ohne Internet; der Start wird der Webseite gemeldet bzw. nachgeholt."""
        ev = next((e for e in self.plattform_events()["events"] if e["id"] == event_id), None)
        if not ev:
            raise FotoboxFehler("event_unbekannt", "Event nicht in der Liste – bitte «Aktualisieren»")
        k = ev.get("karte") or {}
        rahmen = k.get("rahmen") if k.get("rahmen") in bild.RAHMEN else "klassisch"
        thema = k.get("thema") if k.get("thema") in THEMEN else self.e("thema")
        anlass = str(k.get("anlass_titel") or "")[:40]
        namen = str(k.get("zeile1") or ev.get("name") or "")[:80]
        datum_text = str(k.get("zeile2") or "")[:80]
        with self._lock:
            if self._aktiv or self._aufnahme_laeuft:
                raise FotoboxFehler("sitzung_laeuft", "Bitte warten, bis die laufende Gästesitzung beendet ist")
            v = self.store.veranstaltung_von_event(event_id)
            if v:
                self.store.aendere_veranstaltung(v["id"], anlass, namen, datum_text, thema)
                self.store.aktiviere_veranstaltung(v["id"])
            else:
                v = self.store.neue_veranstaltung(anlass, namen, datum_text, thema, aktiv=True,
                                                  auftragsnummer=str(ev.get("auftragsnummer") or "")[:30],
                                                  plattform_event_id=event_id)
            self.store.setze_karte(v["id"], rahmen, "", "", bool(k.get("zeile2_aus")))
            self.store.setze_karte_version(v["id"], int(k.get("version") or 0))
            # Firmenlogo: aus dem Zwischenspeicher in den Ordner der Veranstaltung (Druck geht auch offline)
            logo, ziel = k.get("logo"), self.veranstaltungsordner(v["id"]) / "logo.png"
            quelle = self._logo_zwischenspeicher(event_id)
            if logo and quelle.exists():
                ziel.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(quelle, ziel)
                self.store.setze_logo(v["id"], logo.get("position") if logo.get("position") in bild.LOGO_POSITIONEN
                                      else bild.STANDARD_LOGO_POSITION, "nur_logo" if logo.get("modus") == "nur_logo" else "logo_text")
            else:
                ziel.unlink(missing_ok=True)
                self.store.setze_logo(v["id"], "", "")
        logo_fehlt = bool(logo) and not quelle.exists()
        if logo_fehlt:
            log.warning("Event %s: Logo noch nicht geladen – Karten werden ohne Logo gedruckt", event_id)
        log.info("Event von der Webseite gestartet: %s (%s) → Veranstaltung %s", ev.get("name"), event_id, v["id"])
        self.store.setze_einstellung("plattform_start_offen", event_id)
        gemeldet = self._start_nachholen()
        return {"veranstaltung": self.store.veranstaltung(v["id"]), "webseite_gemeldet": gemeldet, "logo_fehlt": logo_fehlt}

    def _start_nachholen(self) -> bool:
        """Offenen Start an die Webseite melden. True = gemeldet (oder nichts offen)."""
        offen = self.e("plattform_start_offen")
        if not offen:
            return True
        try:
            self._plattform_galerie().event_starten(offen)
        except (GalerieFehler, FotoboxFehler) as e:
            log.warning("Start von Event %s noch nicht gemeldet: %s", offen, e)
            return False
        if self.e("plattform_start_offen") == offen:
            self.store.setze_einstellung("plattform_start_offen", "")
        log.info("Webseite: Event %s ist aktiv", offen)
        return True

    # ---------- Papierrolle ----------
    def rolle(self) -> dict:
        """Wie viele Bilder sind noch auf der Rolle? Eigener Zähler: Stand beim Einlegen minus echt gedruckte
        Abzüge seither. Fehlgeschlagene und simulierte Drucke zählen nicht. Ist eine Schätzung – bei Papierstau
        oder Testdrucken am Drucker selbst kann er abweichen; dann auf der Betriebsseite korrigieren."""
        kapazitaet = int(self.e("rolle_kapazitaet"))
        grenze = max(20, kapazitaet // 20)
        erg: dict = {"kapazitaet": kapazitaet, "grenze": grenze}

        # 1. Eigener Zähler
        start = str(self.e("rolle_start") or "")
        zaehler = None
        if start:
            gedruckt = self.store.echte_abzuege_seit(start)
            zaehler = max(0, int(self.e("rolle_start_rest")) - gedruckt)
            erg.update(zaehler=zaehler, gedruckt_seit=gedruckt, seit=start)

        # 2. Meldung des Druckers (nur echter Drucker; Status ist 10 s zwischengespeichert)
        st = {} if self.drucker.simuliert else self.drucker.status()
        anzahl = st.get("rest_laut_drucker")                # genaue Anzahl, falls der Treiber sie meldet
        prozent = st.get("fuellstand_prozent")              # Füllstand in %
        if anzahl is not None:
            erg["laut_drucker"] = int(anzahl)
        if prozent is not None:
            # Der DS620 rundet ab (nach 1 Druck von 400: «99 %»): Rest liegt zwischen p % und p+1 % der Kapazität
            von, bis = prozent * kapazitaet // 100, min(kapazitaet, (prozent + 1) * kapazitaet // 100)
            erg.update(prozent=int(prozent), prozent_von=von, prozent_bis=bis)

        # 3. Was wird angezeigt? Genaue Druckerzahl vor eigenem Zähler vor Prozent-Schätzung
        if anzahl is not None:
            erg.update(rest=int(anzahl), quelle="drucker")
        elif zaehler is not None:
            erg.update(rest=zaehler, quelle="zaehler")
        elif prozent is not None:
            erg.update(rest=erg["prozent_von"], quelle="prozent")
        erg["eingerichtet"] = "rest" in erg
        if not erg["eingerichtet"]:
            return erg

        # 4. Passen Zähler und Drucker zusammen? (Toleranz 5 Bilder)
        if zaehler is not None and anzahl is not None:
            erg["abweichung"] = abs(zaehler - int(anzahl)) > 5
            erg["vorschlag"] = int(anzahl)
        elif zaehler is not None and prozent is not None:
            erg["abweichung"] = not (erg["prozent_von"] - 5 <= zaehler <= erg["prozent_bis"] + 5)
            erg["vorschlag"] = (erg["prozent_von"] + erg["prozent_bis"]) // 2
        else:
            erg["abweichung"] = False
        # Warnen, sobald IRGENDEINE Quelle knapp meldet – lieber einmal zu früh als ein leerer Drucker am Fest
        schaetzungen = [x for x in (zaehler, anzahl, erg.get("prozent_von")) if x is not None]
        erg["knapp"] = min(schaetzungen) <= grenze
        return erg

    def rolle_setzen(self, rest: int, kapazitaet: int | None = None):
        if kapazitaet is not None:
            self.store.setze_einstellung("rolle_kapazitaet", int(kapazitaet))
        # auf Mikrosekunden genau: Drucke aus derselben Sekunde VOR dem Setzen zählen so nicht mit
        self.store.setze_einstellung("rolle_start", datetime.now().isoformat(timespec="microseconds"))
        self.store.setze_einstellung("rolle_start_rest", int(rest))
        log.info("Betreiber: Papierrolle auf %d Bilder gesetzt", rest)

    def geraetestatus(self) -> dict:
        return {"kamera": {"name": self.kamera.name, "simuliert": self.kamera.simuliert, **self.kamera.status()},
                "drucker": {"name": self.drucker.name, "simuliert": self.drucker.simuliert, **self.drucker.status()},
                "galerie": {"name": self.galerie.name, "simuliert": self.galerie.simuliert, **self.galerie.status(),
                            **self.store.upload_zaehler()},
                "speicher_frei_mb": round(self.speicher_mb())}
