"""Erzeugt aus der Fotobox-Software (System/fotobox) die Auswahl für das Kundenkonto:
  - src/data/karte-optionen.json  (Rahmen, Farben, Anlässe – dieselben Kennungen wie auf der Fotobox)
  - public/karten/*.jpg           (Vorschaubilder, gezeichnet mit derselben Funktion wie die echte Postkarte)

Aufruf (im Ordner Plattform):  ..\\System\\.venv\\Scripts\\python.exe tools\\kartenvorschau.py
Nach Änderungen an Rahmen oder Farben auf der Fotobox erneut ausführen (ein Test auf der Fotobox prüft das).
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

PLATTFORM = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PLATTFORM.parent / "System"))

from PIL import Image, ImageDraw, ImageFont  # noqa: E402

from fotobox.bild import LOGO_MODI, LOGO_POSITIONEN, RAHMEN, karte_zeichnen  # noqa: E402
from fotobox.themen import THEMEN  # noqa: E402

# Vorschläge für die Überschrift (der Kunde kann auch selbst etwas eingeben). Passt die Eingabe genau,
# werden Rahmen und Farben vorgeschlagen. Die Überschrift erscheint klein oben auf dem Startbildschirm.
ANLAESSE = [
    {"id": "hochzeit", "titel": "Hochzeit", "rahmen": "bluetenranke", "thema": "elegant"},
    {"id": "geburtstag", "titel": "Geburtstag", "rahmen": "geburtstag", "thema": "sommer"},
    {"id": "firmenanlass", "titel": "Firmenanlass", "rahmen": "klassisch", "thema": "minimal"},
    {"id": "party", "titel": "Party", "rahmen": "konfetti", "thema": "elegant"},
    {"id": "weihnachten", "titel": "Weihnachtsfeier", "rahmen": "winterzauber", "thema": "winter"},
    {"id": "jubilaeum", "titel": "Jubiläum", "rahmen": "passepartout", "thema": "elegant"},
    {"id": "silvester", "titel": "Silvester", "rahmen": "sternennacht", "thema": "winter"},
]
BREITE, HOEHE = 900, 600


def beispielfoto() -> Image.Image:
    """Neutraler Platzhalter statt eines echten Gästefotos (keine fremden Gesichter auf der Webseite)."""
    bild = Image.linear_gradient("L").rotate(90).resize((1500, 1000)).convert("RGB")
    bild = Image.blend(bild, Image.new("RGB", bild.size, (176, 150, 124)), 0.55)
    d = ImageDraw.Draw(bild)
    schrift = ImageFont.truetype(str(PLATTFORM.parent / "System/fotobox/static/fonts/Inter.ttf"), 80)
    d.text((750, 500), "Ihr Foto", fill=(255, 255, 255), anchor="mm", font=schrift)
    return bild


def main():
    ziel = PLATTFORM / "public" / "karten"
    ziel.mkdir(parents=True, exist_ok=True)
    for alt in ziel.glob("*.jpg"):
        if not alt.name.startswith("start-"):   # Startbildschirm-Bilder macht tools/startbildschirm.mjs
            alt.unlink()
    foto = beispielfoto()
    bilder = 0
    for rid, r in RAHMEN.items():
        # Motiv-Rahmen und «Ohne Rahmen» sehen in jedem Farbthema gleich aus → ein Bild
        themen = list(THEMEN) if r["gruppe"] != "motiv" and rid != "nur_foto" else [None]
        for tid in themen:
            karte = karte_zeichnen(foto, breite=BREITE, hoehe=HOEHE, thema_name=tid or "elegant",
                                   zeile1="Lea & Noah", zeile2="14. Juni 2027", rahmen=rid)
            karte.save(ziel / (f"{rid}-{tid}.jpg" if tid else f"{rid}.jpg"), "JPEG", quality=80, optimize=True)
            bilder += 1
    optionen = {
        "hinweis": "Automatisch erzeugt mit tools/kartenvorschau.py aus der Fotobox-Software – nicht von Hand ändern.",
        "aenderbar_bis_tage_vorher": 2,
        "rahmen": [{"id": k, "titel": v["titel"], "text": v["text"], "gruppe": v["gruppe"],
                    "farbwahl": v["gruppe"] != "motiv" and k != "nur_foto"} for k, v in RAHMEN.items()],
        "themen": [{"id": k, "titel": v["titel"]} for k, v in THEMEN.items()],
        "anlaesse": ANLAESSE,
        "logo_positionen": [{"id": k, "titel": v} for k, v in LOGO_POSITIONEN.items()],
        "logo_modi": [{"id": k, "titel": v} for k, v in LOGO_MODI.items()],
        "logo_max_bytes": 2_000_000,
    }
    (PLATTFORM / "src" / "data" / "karte-optionen.json").write_text(
        json.dumps(optionen, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"{bilder} Vorschaubilder, {len(RAHMEN)} Rahmen, {len(THEMEN)} Farben, {len(ANLAESSE)} Anlässe")


if __name__ == "__main__":
    main()
