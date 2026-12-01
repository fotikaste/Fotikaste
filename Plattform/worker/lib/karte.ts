/**
 * Fotokarte: Text, Rahmen, Farben, Anlass und optional ein Firmenlogo. Der Kunde legt sie schon in der Anfrage fest
 * (Pflicht, vorausgefüllt) und kann sie im Kundenkonto bis 2 Tage vor dem Event ändern, der Inhaber jederzeit im Admin.
 * Die Fotobox holt sie über die Geräte-API und übernimmt sie per Knopfdruck.
 * Erlaubte Werte stammen aus der Fotobox-Software (src/data/karte-optionen.json, erzeugt mit tools/kartenvorschau.py).
 */
import type { Env } from "../env";
import optionen from "../../src/data/karte-optionen.json";
import { heuteZurich, plusTage } from "./datum";
import { sha256Bytes, zufallsId } from "./id";
import { bestaetige, istGesperrt, reserviere, speicherFrei, zaehle } from "./usage";

export const KARTE_OPTIONEN = optionen;
const RAHMEN = new Set(optionen.rahmen.map((r) => r.id));
const THEMEN = new Set(optionen.themen.map((t) => t.id));
const ANLAESSE = new Map(optionen.anlaesse.map((a) => [a.id, a.titel]));
const POSITIONEN = new Set(optionen.logo_positionen.map((p) => p.id));
const MODI = new Set(optionen.logo_modi.map((p) => p.id));
const MONATE = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

export interface Karte {
  anlass: string; zeile1: string; zeile2: string; zeile2_aus: boolean; rahmen: string; thema: string; logo_position: string; logo_modus: string;
}

/** 2027-06-14 → «14. Juni 2027» (Vorschlag für Zeile 2) */
export const datumLang = (tag: string) => `${Number(tag.slice(8, 10))}. ${MONATE[Number(tag.slice(5, 7)) - 1]} ${tag.slice(0, 4)}`;
/** Überschrift auf dem Startbildschirm: freie Eingabe des Kunden (ältere Einträge: Kennung aus der Vorschlagsliste). */
export const anlassTitel = (anlass: string) => ANLAESSE.get(anlass) ?? anlass;

/** Bis wann darf der Kunde ändern (letzter Tag, Europe/Zurich)? */
export const aenderbarBis = (eventDay: string) => plusTage(eventDay, -optionen.aenderbar_bis_tage_vorher);

/** Darf der Kunde noch ändern? Nur vor der Frist und solange die Fotobox das Event noch nicht gestartet hat. */
export function kundeDarfAendern(e: { event_day: string; status: string }, jetzt = new Date()): boolean {
  return e.status === "planned" && heuteZurich(jetzt) <= aenderbarBis(e.event_day);
}

const text = (x: unknown, max: number) => (typeof x === "string" ? x.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "");

/** Eingabe prüfen (Anfrage, Kundenkonto oder Admin). Gibt die Karte oder einen Fehlertext zurück. */
export function leseKarte(o: Record<string, unknown>, opt: { anlassPflicht?: boolean } = {}): Karte | string {
  const k: Karte = {
    anlass: text(o.anlass, 40), zeile1: text(o.zeile1, 60), zeile2: text(o.zeile2, 60),
    zeile2_aus: o.zeile2_aus === true || o.zeile2_aus === "on" || o.zeile2_aus === "1", rahmen: text(o.rahmen, 30), thema: text(o.thema, 30),
    logo_position: text(o.logo_position, 20) || "unten_rechts", logo_modus: text(o.logo_modus, 20) || "logo_text",
  };
  if (opt.anlassPflicht && !k.anlass) return "Bitte die Überschrift für den Startbildschirm eingeben (z. B. «Hochzeit»).";
  if (!RAHMEN.has(k.rahmen)) return "Bitte einen Rahmen aus der Liste wählen.";
  if (!THEMEN.has(k.thema)) return "Bitte Farben aus der Liste wählen.";
  if (!POSITIONEN.has(k.logo_position) || !MODI.has(k.logo_modus)) return "Bitte Position und Art des Logos aus der Liste wählen.";
  if (k.rahmen !== "nur_foto" && k.logo_modus !== "nur_logo" && k.zeile1.length < 1) return "Bitte die erste Zeile ausfüllen (z. B. eure Namen).";
  return k;
}

/** Speichern; erhöht die Version, damit die Fotobox «neue Angaben» erkennt. bedingung: zusätzliche SQL-Bedingung (z. B. Status). */
export async function speichereKarte(env: Env, eventId: string, k: Karte, von: string, bedingung = "1"): Promise<boolean> {
  const r = await env.DB.prepare(
    `UPDATE events SET anlass = ?2, karte_zeile1 = ?3, karte_zeile2 = ?4, karte_zeile2_aus = ?5, rahmen = ?6, thema = ?7, logo_position = ?9, logo_modus = ?10,
       karte_version = karte_version + 1, karte_geaendert_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), karte_geaendert_von = ?8,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ?1 AND status != 'archived' AND (${bedingung})`,
  ).bind(eventId, k.anlass, k.zeile1, k.zeile2, k.zeile2_aus ? 1 : 0, k.rahmen, k.thema, von, k.logo_position, k.logo_modus).run();
  return r.meta.changes === 1;
}

export interface EventKarteZeile {
  id: string; name: string; event_day: string; status: string; anlass: string; karte_zeile1: string; karte_zeile2: string; karte_zeile2_aus: number;
  rahmen: string; thema: string; karte_version: number; karte_geaendert_at: string | null; karte_geaendert_von: string | null;
  logo_position: string; logo_modus: string; logo_key: string | null; logo_sha256: string | null;
}

/** Karte so, wie sie gedruckt wird (leere Felder → Name des Events bzw. Datum ausgeschrieben). */
export function karteFertig(e: EventKarteZeile) {
  return {
    anlass: e.anlass, anlass_titel: anlassTitel(e.anlass),
    zeile1: e.karte_zeile1 || e.name, zeile2: e.karte_zeile2 || datumLang(e.event_day), zeile2_aus: !!e.karte_zeile2_aus,
    rahmen: RAHMEN.has(e.rahmen) ? e.rahmen : "klassisch", thema: THEMEN.has(e.thema) ? e.thema : "elegant",
    logo: e.logo_key ? { position: POSITIONEN.has(e.logo_position) ? e.logo_position : "unten_rechts", modus: MODI.has(e.logo_modus) ? e.logo_modus : "logo_text", sha256: e.logo_sha256 } : null,
    version: e.karte_version, geaendert_at: e.karte_geaendert_at, geaendert_von: e.karte_geaendert_von === "kunde" ? "kunde" : e.karte_geaendert_von ? "inhaber" : null,
  };
}

/** Spalten für karteFertig – Abfrage muss events e und bookings b (LEFT JOIN) enthalten. */
export const KARTE_SPALTEN = "e.id, e.name, e.event_day, e.status, e.anlass, e.karte_zeile1, e.karte_zeile2, e.karte_zeile2_aus, e.rahmen, e.thema, e.karte_version, e.karte_geaendert_at, e.karte_geaendert_von, e.logo_position, e.logo_modus, b.logo_key, b.logo_sha256";

// ---------- Firmenlogo ----------
export interface Logo { daten: Uint8Array; typ: "image/png" | "image/jpeg" }

/** Logo aus der Anfrage: { daten: Base64, typ }. Nur PNG/JPG (an den ersten Bytes erkannt, nicht am Namen), höchstens 2 MB. */
export function leseLogo(x: unknown): Logo | null | string {
  if (x === undefined || x === null || x === "") return null;
  const o = x as { daten?: unknown };
  if (typeof o.daten !== "string" || o.daten.length > Math.ceil(optionen.logo_max_bytes / 3) * 4 + 4) return "Das Logo ist zu gross (höchstens 2 MB).";
  let daten: Uint8Array;
  try {
    daten = Uint8Array.from(atob(o.daten), (c) => c.charCodeAt(0));
  } catch {
    return "Das Logo konnte nicht gelesen werden.";
  }
  if (daten.byteLength < 100 || daten.byteLength > optionen.logo_max_bytes) return "Das Logo ist zu gross oder leer (höchstens 2 MB).";
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => daten[i] === b);
  const jpg = daten[0] === 0xff && daten[1] === 0xd8 && daten[2] === 0xff;
  if (!png && !jpg) return "Bitte das Logo als PNG oder JPG hochladen.";
  return { daten, typ: png ? "image/png" : "image/jpeg" };
}

/** Logo privat speichern (mit Kostenschutz). Gibt die Metadaten für die Buchung zurück oder einen Fehlertext. */
export async function speichereLogo(env: Env, bookingId: string, logo: Logo): Promise<{ key: string; typ: string; bytes: number; sha256: string } | string> {
  if (await istGesperrt(env, "r2_class_a")) return "Das Logo kann gerade nicht gespeichert werden. Bitte ohne Logo senden und es uns per E-Mail schicken.";
  const res = zufallsId();
  if (!(await reserviere(env, res, logo.daten.byteLength))) return "Speicher voll – bitte ohne Logo senden und es uns per E-Mail schicken.";
  const key = `logos/${bookingId}`;
  await env.PHOTOS.put(key, logo.daten, { httpMetadata: { contentType: logo.typ } });
  await zaehle(env, "r2_class_a");
  await bestaetige(env, res, logo.daten.byteLength);
  return { key, typ: logo.typ, bytes: logo.daten.byteLength, sha256: await sha256Bytes(logo.daten) };
}

/** Logo löschen (Storno, Ablehnung, Ablauf der Galerie). */
export async function loescheLogo(env: Env, bookingId: string): Promise<void> {
  const b = await env.DB.prepare("SELECT logo_key, logo_bytes FROM bookings WHERE id = ?1 AND logo_key IS NOT NULL").bind(bookingId).first<{ logo_key: string; logo_bytes: number | null }>();
  if (!b) return;
  await env.PHOTOS.delete(b.logo_key);
  await env.DB.prepare("UPDATE bookings SET logo_key = NULL, logo_typ = NULL, logo_bytes = NULL, logo_sha256 = NULL WHERE id = ?1").bind(bookingId).run();
  if (b.logo_bytes) await speicherFrei(env, b.logo_bytes);
}

/** Logo ausliefern (nur nach Prüfung durch den Aufrufer). */
export async function logoAntwort(env: Env, key: string): Promise<Response | null> {
  const obj = await env.PHOTOS.get(key);
  await zaehle(env, "r2_class_b");
  if (!obj) return null;
  return new Response(obj.body, { headers: { "Content-Type": obj.httpMetadata?.contentType ?? "application/octet-stream", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex" } });
}
