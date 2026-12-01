/**
 * Fotokarte eines Events: Text, Rahmen, Farben, Anlass. Der Kunde legt sie im Kundenkonto fest (bis 2 Tage vor dem Event),
 * der Inhaber jederzeit im Admin. Die Fotobox holt sie über die Geräte-API und übernimmt sie per Knopfdruck.
 * Erlaubte Werte stammen aus der Fotobox-Software (src/data/karte-optionen.json, erzeugt mit tools/kartenvorschau.py).
 */
import type { Env } from "../env";
import optionen from "../../src/data/karte-optionen.json";
import { heuteZurich, plusTage } from "./datum";

export const KARTE_OPTIONEN = optionen;
const RAHMEN = new Set(optionen.rahmen.map((r) => r.id));
const THEMEN = new Set(optionen.themen.map((t) => t.id));
const ANLAESSE = new Map(optionen.anlaesse.map((a) => [a.id, a.titel]));
const MONATE = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

export interface Karte { anlass: string; zeile1: string; zeile2: string; zeile2_aus: boolean; rahmen: string; thema: string }

/** 2027-06-14 → «14. Juni 2027» (Vorschlag für Zeile 2) */
export const datumLang = (tag: string) => `${Number(tag.slice(8, 10))}. ${MONATE[Number(tag.slice(5, 7)) - 1]} ${tag.slice(0, 4)}`;
export const anlassTitel = (id: string) => ANLAESSE.get(id) ?? "";

/** Bis wann darf der Kunde ändern (letzter Tag, Europe/Zurich)? */
export const aenderbarBis = (eventDay: string) => plusTage(eventDay, -optionen.aenderbar_bis_tage_vorher);

/** Darf der Kunde noch ändern? Nur vor der Frist und solange die Fotobox das Event noch nicht gestartet hat. */
export function kundeDarfAendern(e: { event_day: string; status: string }, jetzt = new Date()): boolean {
  return e.status === "planned" && heuteZurich(jetzt) <= aenderbarBis(e.event_day);
}

const text = (x: unknown, max: number) => (typeof x === "string" ? x.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "");

/** Eingabe prüfen (Kundenkonto oder Admin). Gibt die Karte oder einen Fehlertext zurück. */
export function leseKarte(o: Record<string, unknown>): Karte | string {
  const k: Karte = {
    anlass: text(o.anlass, 20), zeile1: text(o.zeile1, 60), zeile2: text(o.zeile2, 60),
    zeile2_aus: o.zeile2_aus === true || o.zeile2_aus === "on" || o.zeile2_aus === "1", rahmen: text(o.rahmen, 30), thema: text(o.thema, 30),
  };
  if (k.anlass && !ANLAESSE.has(k.anlass)) return "Bitte einen Anlass aus der Liste wählen.";
  if (!RAHMEN.has(k.rahmen)) return "Bitte einen Rahmen aus der Liste wählen.";
  if (!THEMEN.has(k.thema)) return "Bitte Farben aus der Liste wählen.";
  if (k.rahmen !== "nur_foto" && k.zeile1.length < 1) return "Bitte die erste Zeile ausfüllen (z. B. eure Namen).";
  return k;
}

/** Speichern; erhöht die Version, damit die Fotobox «neue Angaben» erkennt. bedingung: zusätzliche SQL-Bedingung (z. B. Frist). */
export async function speichereKarte(env: Env, eventId: string, k: Karte, von: string, bedingung = "1"): Promise<boolean> {
  const r = await env.DB.prepare(
    `UPDATE events SET anlass = ?2, karte_zeile1 = ?3, karte_zeile2 = ?4, karte_zeile2_aus = ?5, rahmen = ?6, thema = ?7,
       karte_version = karte_version + 1, karte_geaendert_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), karte_geaendert_von = ?8,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ?1 AND status != 'archived' AND (${bedingung})`,
  ).bind(eventId, k.anlass, k.zeile1, k.zeile2, k.zeile2_aus ? 1 : 0, k.rahmen, k.thema, von).run();
  return r.meta.changes === 1;
}

export interface EventKarteZeile {
  id: string; name: string; event_day: string; status: string; anlass: string; karte_zeile1: string; karte_zeile2: string; karte_zeile2_aus: number;
  rahmen: string; thema: string; karte_version: number; karte_geaendert_at: string | null; karte_geaendert_von: string | null;
}

/** Karte so, wie sie gedruckt wird (leere Felder → Name des Events bzw. Datum ausgeschrieben). */
export function karteFertig(e: EventKarteZeile) {
  return {
    anlass: e.anlass, anlass_titel: anlassTitel(e.anlass),
    zeile1: e.karte_zeile1 || e.name, zeile2: e.karte_zeile2 || datumLang(e.event_day), zeile2_aus: !!e.karte_zeile2_aus,
    rahmen: RAHMEN.has(e.rahmen) ? e.rahmen : "klassisch", thema: THEMEN.has(e.thema) ? e.thema : "elegant",
    version: e.karte_version, geaendert_at: e.karte_geaendert_at, geaendert_von: e.karte_geaendert_von === "kunde" ? "kunde" : e.karte_geaendert_von ? "inhaber" : null,
  };
}

export const KARTE_SPALTEN = "e.id, e.name, e.event_day, e.status, e.anlass, e.karte_zeile1, e.karte_zeile2, e.karte_zeile2_aus, e.rahmen, e.thema, e.karte_version, e.karte_geaendert_at, e.karte_geaendert_von";
