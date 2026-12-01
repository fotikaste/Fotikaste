/**
 * Bildschirmfotos des Fotobox-Startbildschirms in jeder Farbe (Thema) – für die Vorschau in Anfrage und Kundenkonto.
 * Startet die echte Fotobox-Software (Simulation, eigener Testordner) und fotografiert die Gästeansicht.
 * Aufruf im Ordner Plattform:  node tools/startbildschirm.mjs
 * Ergebnis: public/karten/start-<thema>.jpg
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const PLATTFORM = resolve(import.meta.dirname, "..");
const SYSTEM = resolve(PLATTFORM, "../System");
const PYTHON = join(SYSTEM, process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python");
const PORT = 8097;
const basis = `http://127.0.0.1:${PORT}`;
const optionen = JSON.parse(readFileSync(join(PLATTFORM, "src/data/karte-optionen.json"), "utf8"));

const daten = mkdtempSync(join(tmpdir(), "fotobox-start-"));
const fotobox = spawn(PYTHON, ["-m", "fotobox", "--port", String(PORT), "--daten", daten, "--kein-browser"], { cwd: SYSTEM, stdio: "ignore" });
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(basis)).ok) break; } catch { /* startet noch */ }
    if (i > 60) throw new Error("Fotobox startet nicht");
    await new Promise((r) => setTimeout(r, 500));
  }
  const browser = await chromium.launch();
  const seite = await browser.newPage({ viewport: { width: 1280, height: 720 } });   // Seitenverhältnis des 14″-Touchscreens (16:9)
  await seite.goto(`${basis}/betrieb`);
  const api = (pfad, daten) => seite.evaluate(async ([p, d]) => (await fetch(p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(d) })).status, [pfad, daten]);
  if ((await api("/api/betrieb/anmelden", { pin: "1234" })) !== 200) throw new Error("Anmeldung an der Test-Fotobox fehlgeschlagen");
  for (const t of optionen.themen) {
    await api("/api/betrieb/veranstaltung", { anlass: "Hochzeit", namen: "Lea & Noah", datum_text: "14. Juni 2027", thema: t.id });
    await seite.goto(basis);
    await seite.waitForSelector('[data-feld="namen"]:not(:empty)');
    await seite.waitForTimeout(1200);   // Schriften und Dekoration fertig zeichnen lassen
    await seite.screenshot({ path: join(PLATTFORM, "public/karten", `start-${t.id}.jpg`), type: "jpeg", quality: 80 });
    console.log(`start-${t.id}.jpg`);
  }
  await browser.close();
} finally {
  fotobox.kill();
  setTimeout(() => rmSync(daten, { recursive: true, force: true }), 1500);
}
