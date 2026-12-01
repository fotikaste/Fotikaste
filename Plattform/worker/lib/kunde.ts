/**
 * Kundenportal mit Magic Link (Anmeldung ohne Passwort): Der Kunde erhält per E-Mail einen einmaligen Link (15 Min. gültig).
 * Gespeichert werden nur SHA-256-Hashes von Link und Sitzung. Jede Abfrage filtert über `verlangeKunde` auf die eigene customer_id.
 */
import type { Env } from "../env";
import { brand } from "../../src/config/brand";
import { fehler } from "./http";
import { sha256, zufallsId } from "./id";
import { aenderbarBis, datumLang, type EventKarteZeile, KARTE_SPALTEN, karteFertig, kundeDarfAendern, leseKarte, logoAntwort, speichereKarte } from "./karte";
import { mailEinreihen } from "./mail";
import { zaehle } from "./usage";

const LINK_MINUTEN = 15;
const SITZUNG_TAGE = 30;
const iso = (d: Date) => d.toISOString();

export const cookieName = (env: Env) => (env.ENVIRONMENT === "production" ? "__Host-fk_sitzung" : "fk_sitzung");

export function sitzungsCookie(env: Env, token: string, maxAgeSek: number): string {
  const sicher = env.ENVIRONMENT === "production" ? "; Secure" : "";
  return `${cookieName(env)}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSek}${sicher}`;
}

/** Link anfordern. Antwortet nach aussen immer gleich (verrät nicht, ob die E-Mail bekannt ist). */
export async function fordereLink(env: Env, email: string, origin: string, jetzt = new Date()): Promise<void> {
  const k = await env.DB.prepare("SELECT id, name FROM customers WHERE email = ?1").bind(email).first<{ id: string; name: string }>();
  if (!k) return;
  const token = zufallsId(32);
  const hash = await sha256(token);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO magic_links (token_hash, customer_id, expires_at) VALUES (?1, ?2, ?3)").bind(hash, k.id, iso(new Date(jetzt.getTime() + LINK_MINUTEN * 60_000))),
    mailEinreihen(env, {
      dedupeKey: `magic:${hash}`,
      to: email,
      subject: `Ihr Anmeldelink – ${brand.name}`,
      // Token im #-Teil: wird nicht an den Server übertragen, landet nicht in Protokollen. Erst ein Klick auf «Anmelden» löst ihn ein
      // (so verbrauchen Link-Vorschauen von Mailprogrammen den Link nicht).
      text: `Guten Tag ${k.name}\n\nMit diesem Link melden Sie sich in Ihrem Kundenkonto an (gültig ${LINK_MINUTEN} Minuten, nur einmal verwendbar):\n${origin}/konto/anmelden#${token}\n\nHaben Sie den Link nicht angefordert? Dann können Sie diese E-Mail ignorieren.\n\nFreundliche Grüsse\n${brand.name}`,
    }),
  ]);
}

/** Link einlösen → neue Sitzung. Gleichzeitiges zweites Einlösen scheitert am Bedingungs-UPDATE. */
export async function loeseEin(env: Env, token: string, jetzt = new Date()): Promise<string | null> {
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  const r = await env.DB.prepare("UPDATE magic_links SET used_at = ?2 WHERE token_hash = ?1 AND used_at IS NULL AND expires_at > ?2 RETURNING customer_id")
    .bind(await sha256(token), iso(jetzt)).first<{ customer_id: string }>();
  if (!r) return null;
  const sitzung = zufallsId(32);
  await env.DB.prepare("INSERT INTO sessions (session_hash, customer_id, expires_at) VALUES (?1, ?2, ?3)")
    .bind(await sha256(sitzung), r.customer_id, iso(new Date(jetzt.getTime() + SITZUNG_TAGE * 86_400_000))).run();
  return sitzung;
}

export const SITZUNG_SEK = SITZUNG_TAGE * 86_400;

function leseCookie(request: Request, name: string): string | null {
  for (const teil of (request.headers.get("Cookie") ?? "").split(";")) {
    const [k, ...v] = teil.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

/** Zentrale Prüfung: gültige Sitzung → customer_id, sonst 401. */
export async function verlangeKunde(request: Request, env: Env, jetzt = new Date()): Promise<{ customerId: string; sessionHash: string } | Response> {
  const token = leseCookie(request, cookieName(env));
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return fehler(401, "nicht_angemeldet", "Bitte melden Sie sich an.");
  const hash = await sha256(token);
  const s = await env.DB.prepare("SELECT customer_id FROM sessions WHERE session_hash = ?1 AND revoked_at IS NULL AND expires_at > ?2").bind(hash, iso(jetzt)).first<{ customer_id: string }>();
  if (!s) return fehler(401, "nicht_angemeldet", "Bitte melden Sie sich an.");
  return { customerId: s.customer_id, sessionHash: hash };
}

export async function meldeAb(env: Env, sessionHash: string, jetzt = new Date()) {
  await env.DB.prepare("UPDATE sessions SET revoked_at = ?2 WHERE session_hash = ?1").bind(sessionHash, iso(jetzt)).run();
}

/** Ein Foto für den Veranstalter – nur wenn das Event zu einer Buchung dieses Kunden gehört. */
export async function kundenFoto(env: Env, customerId: string, photoId: string, variante: "web" | "thumb"): Promise<Response | null> {
  const p = await env.DB.prepare(
    `SELECT p.web_key, p.thumb_key FROM photos p JOIN events e ON e.id = p.event_id JOIN bookings b ON b.id = e.booking_id
     WHERE p.id = ?1 AND p.status = 'ready' AND e.status != 'archived' AND b.customer_id = ?2`,
  ).bind(photoId, customerId).first<{ web_key: string; thumb_key: string }>();
  if (!p) return null;
  const obj = await env.PHOTOS.get(variante === "web" ? p.web_key : p.thumb_key);
  await zaehle(env, "r2_class_b");
  return obj ? new Response(obj.body, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=3600", "X-Robots-Tag": "noindex", "X-Content-Type-Options": "nosniff" } }) : null;
}

/** Nur die Buchungen dieses Kunden – jede Abfrage mit customer_id. */
export async function buchungenVon(env: Env, customerId: string) {
  const kunde = await env.DB.prepare("SELECT name, email FROM customers WHERE id = ?1").bind(customerId).first<{ name: string; email: string }>();
  const b = await env.DB.prepare(
    `SELECT id, number, status, package_slug, event_day, start_day, end_day, delivery, street, plz, city, flex_cancel_until, total_rappen, price_final, created_at
     FROM bookings WHERE customer_id = ?1 ORDER BY event_day DESC`,
  ).bind(customerId).all<Record<string, unknown> & { id: string }>();
  const pos = await env.DB.prepare("SELECT i.booking_id, i.pos, i.text, i.qty, i.unit_rappen, i.total_rappen FROM booking_items i JOIN bookings b ON b.id = i.booking_id WHERE b.customer_id = ?1 ORDER BY i.pos")
    .bind(customerId).all<Record<string, unknown> & { booking_id: string }>();
  const bezahlt = await env.DB.prepare("SELECT z.booking_id, SUM(z.amount_rappen) AS summe FROM payments z JOIN bookings b ON b.id = z.booking_id WHERE b.customer_id = ?1 GROUP BY z.booking_id")
    .bind(customerId).all<{ booking_id: string; summe: number }>();
  const fotos = await env.DB.prepare(
    `SELECT e.booking_id, e.name, e.retention_until, p.id, p.art FROM events e JOIN bookings b ON b.id = e.booking_id
     JOIN photos p ON p.event_id = e.id AND p.status = 'ready'
     WHERE b.customer_id = ?1 AND e.status != 'archived' ORDER BY COALESCE(p.taken_at, p.created_at)`,
  ).bind(customerId).all<{ booking_id: string; name: string; retention_until: string; id: string; art: string }>();
  const karten = await env.DB.prepare(
    `SELECT e.booking_id, ${KARTE_SPALTEN} FROM events e JOIN bookings b ON b.id = e.booking_id
     WHERE b.customer_id = ?1 AND b.status IN ('confirmed', 'completed') AND e.status != 'archived'`,
  ).bind(customerId).all<EventKarteZeile & { booking_id: string }>();
  const karteVon = (bid: string) => {
    const e = karten.results.find((k) => k.booking_id === bid);
    if (!e) return null;
    const { version: _v, ...k } = karteFertig(e);
    // Eingaben wie gespeichert (leer = Vorschlag) + was gedruckt wird
    return { ...k, logo: k.logo ? { position: k.logo.position, modus: k.logo.modus } : null, logo_position: e.logo_position, logo_modus: e.logo_modus,
      zeile1_eingabe: e.karte_zeile1, zeile2_eingabe: e.karte_zeile2, datum_vorschlag: datumLang(e.event_day),
      aenderbar: kundeDarfAendern(e), aenderbar_bis: aenderbarBis(e.event_day) };
  };
  return {
    kunde,
    buchungen: b.results.map(({ id, ...x }) => ({
      karte: karteVon(id),
      galerie: (() => {
        const eigene = fotos.results.filter((f) => f.booking_id === id);
        // fotos = Postkarten (mit Rahmen), ohne_rahmen = dieselben Aufnahmen ohne Rahmen
        return eigene.length ? {
          name: eigene[0]!.name, online_bis: eigene[0]!.retention_until,
          fotos: eigene.filter((f) => f.art !== "foto").map((f) => f.id), ohne_rahmen: eigene.filter((f) => f.art === "foto").map((f) => f.id),
        } : null;
      })(),
      ...x,
      positionen: pos.results.filter((p) => p.booking_id === id).map(({ booking_id: _, ...p }) => p),
      bezahlt: bezahlt.results.find((z) => z.booking_id === id)?.summe ?? 0,
    })),
  };
}

/** Logo der eigenen Buchung anzeigen (Kundenkonto). */
export async function kundenLogo(env: Env, customerId: string, nummer: string): Promise<Response | null> {
  const b = await env.DB.prepare("SELECT logo_key FROM bookings WHERE number = ?1 AND customer_id = ?2 AND logo_key IS NOT NULL").bind(nummer, customerId).first<{ logo_key: string }>();
  return b ? logoAntwort(env, b.logo_key) : null;
}

/** Fotokarte durch den Kunden speichern – nur eigene Buchung, nur vor der Frist und bevor die Fotobox gestartet hat. */
export async function speichereKundenkarte(env: Env, customerId: string, o: Record<string, unknown>): Promise<{ ok: true } | { status: number; code: string; text: string }> {
  const nummer = typeof o.buchung === "string" ? o.buchung : "";
  const e = await env.DB.prepare(
    `SELECT e.id, e.event_day, e.status FROM events e JOIN bookings b ON b.id = e.booking_id
     WHERE b.number = ?1 AND b.customer_id = ?2 AND b.status IN ('confirmed', 'completed') AND e.status != 'archived'`,
  ).bind(nummer, customerId).first<{ id: string; event_day: string; status: string }>();
  if (!e) return { status: 404, code: "nicht_gefunden", text: "Zu dieser Buchung gibt es (noch) keine Fotokarte." };
  if (!kundeDarfAendern(e)) return { status: 409, code: "frist", text: "Die Fotokarte kann nicht mehr geändert werden. Bitte kontaktieren Sie uns." };
  const k = leseKarte(o);
  if (typeof k === "string") return { status: 400, code: "karte", text: k };
  // Frist auch in der Datenbank prüfen (falls sich zwischen Lesen und Schreiben etwas geändert hat)
  if (!(await speichereKarte(env, e.id, k, "kunde", "status = 'planned'"))) return { status: 409, code: "frist", text: "Die Fotokarte kann nicht mehr geändert werden." };
  await env.DB.prepare("INSERT INTO audit_log (actor, action, target, details) VALUES (?1, 'event.karte', ?2, ?3)")
    .bind(`kunde:${customerId}`, e.id, JSON.stringify(k)).run();
  return { ok: true };
}
