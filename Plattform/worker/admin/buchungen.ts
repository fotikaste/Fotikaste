/** Admin: Buchungen auflisten, Anfragen bestätigen oder ablehnen (Phase 3; voller Admin folgt in Phase 4). */
import type { Env } from "../env";
import type { AdminUser } from "../lib/auth";
import { brand } from "../../src/config/brand";
import { protokolliere } from "../lib/audit";
import { belegungDerBuchung, datumCh, waehleSlots, ZAHLUNG_TEXT, type Fehler } from "../lib/buchung";
import { zufallsId } from "../lib/id";
import { mailEinreihen } from "../lib/mail";
import { chf } from "../lib/preis";
import { aenderbarBis } from "../lib/karte";
import { eventBeimBestaetigen } from "./fotobox";

export interface BuchungZeile {
  id: string; number: string; status: string; contact_name: string; contact_email: string; event_day: string; start_day: string; end_day: string;
  delivery: number; plz: string | null; city: string | null; km_estimated: number | null; total_rappen: number; price_final: number; reason: string | null; created_at: string;
}

export async function listeBuchungen(env: Env, limit = 50): Promise<BuchungZeile[]> {
  const r = await env.DB.prepare(
    `SELECT id, number, status, contact_name, contact_email, event_day, start_day, end_day, delivery, plz, city, km_estimated, total_rappen, price_final, reason, created_at
     FROM bookings ORDER BY CASE status WHEN 'request' THEN 0 ELSE 1 END, event_day LIMIT ?1`,
  ).bind(limit).all<BuchungZeile>();
  return r.results;
}

export async function listeOutbox(env: Env, limit = 20) {
  const r = await env.DB.prepare("SELECT id, to_email, subject, status, test_mode, created_at FROM outbox ORDER BY id DESC LIMIT ?1").bind(limit).all();
  return r.results;
}

const NICHT_ANFRAGE: Fehler = { status: 409, code: "status", text: "Diese Buchung ist keine offene Anfrage (mehr)." };
const BELEGT: Fehler = { status: 409, code: "belegt", text: "Mindestens ein Tag dieser Anfrage ist schon belegt (siehe «Termin prüfen»). Es wurde nichts bestätigt – Termin ändern oder Anfrage ablehnen." };

/** Was belegt die Tage dieser Anfrage schon, und welche anderen offenen Anfragen überschneiden sich? (nur für den Inhaber) */
export async function konflikte(env: Env, b: { id: string; start_day: string; end_day: string; delivery: number; zone_id: number | null }) {
  const belegung = await belegungDerBuchung(env, b);
  const tage = [...new Set(belegung.map((x) => x.day))].sort();
  const belegt = tage.length === 0 ? [] : (await env.DB.prepare(
    `SELECT DISTINCT d.day, a.type, a.note, bk.id AS bid, bk.number, bk.contact_name FROM allocation_days d
     JOIN allocations a ON a.id = d.allocation_id LEFT JOIN bookings bk ON bk.id = a.booking_id
     WHERE d.day BETWEEN ?1 AND ?2 AND NOT (a.type = 'hold' AND a.expires_at <= ?3) AND COALESCE(a.booking_id, '') != ?4 ORDER BY d.day`,
  ).bind(tage[0], tage.at(-1), new Date().toISOString(), b.id).all<{ day: string; type: string; note: string | null; bid: string | null; number: string | null; contact_name: string | null }>())
    .results.filter((x) => belegung.some((y) => y.day === x.day));
  const anfragen = (await env.DB.prepare(
    "SELECT id, number, contact_name, event_day, start_day, end_day FROM bookings WHERE status = 'request' AND id != ?1 AND start_day <= ?3 AND end_day >= ?2 ORDER BY created_at",
  ).bind(b.id, b.start_day, b.end_day).all<{ id: string; number: string; contact_name: string; event_day: string; start_day: string; end_day: string }>()).results;
  return { belegt, anfragen };
}

/** Anfrage bestätigen: belegt die Tage fest (atomar, UNIQUE verhindert Doppelbuchung). Ist der Preis offen (Fahrtkosten), muss der Betrag angegeben werden. */
export async function bestaetige(env: Env, u: AdminUser, id: string, fahrtRappen: unknown, origin: string): Promise<{ status: string } | Fehler> {
  const b = await env.DB.prepare("SELECT * FROM bookings WHERE id = ?1").bind(id).first<BuchungZeile & { event_day: string; zone_id: number | null; contact_company: string | null }>();
  if (!b || b.status !== "request") return NICHT_ANFRAGE;
  let total = b.total_rappen;
  const stmts: D1PreparedStatement[] = [];
  const NOCH_ANFRAGE = "EXISTS (SELECT 1 FROM bookings WHERE id = ?99 AND status = 'request')";
  const mit = (sql: string, p: unknown[]) => env.DB.prepare(`${sql} WHERE ${NOCH_ANFRAGE}`).bind(...p, ...Array(98 - p.length).fill(null), id);
  // Tage fest belegen. Ältere Anfragen (vor ADR-035) haben schon eine Belegung → dann nichts Neues anlegen.
  const jetzt = new Date().toISOString();
  const belegung = await belegungDerBuchung(env, b);
  const slots = await waehleSlots(env, belegung);
  if (!slots) return BELEGT;
  const alloc = zufallsId();
  stmts.push(
    env.DB.prepare("DELETE FROM allocations WHERE type = 'hold' AND expires_at <= ?1").bind(jetzt),
    env.DB.prepare("INSERT INTO allocations (id, type, booking_id) SELECT ?1, 'booking', ?2 WHERE EXISTS (SELECT 1 FROM bookings WHERE id = ?2 AND status = 'request') AND NOT EXISTS (SELECT 1 FROM allocations WHERE booking_id = ?2)")
      .bind(alloc, id),
    // Ist ein Tag schon belegt, verletzt das UNIQUE → der ganze batch (inkl. Statuswechsel) wird zurückgerollt.
    ...belegung.map((x, i) => env.DB.prepare("INSERT INTO allocation_days (allocation_id, resource_id, day, slot) SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM allocations WHERE id = ?1)")
      .bind(alloc, x.resource_id, x.day, slots[i])),
  );
  if (!b.price_final) {
    if (!(Number.isInteger(fahrtRappen) && (fahrtRappen as number) >= 0 && (fahrtRappen as number) <= 100_000)) return { status: 400, code: "fahrt", text: "Bitte die Fahrtkosten in Rappen angeben (0 bis 100000)." };
    total += fahrtRappen as number;
    stmts.push(mit("INSERT INTO booking_items (booking_id, pos, code, text, qty, unit_rappen, total_rappen) SELECT ?99, (SELECT COALESCE(MAX(pos), 0) + 1 FROM booking_items WHERE booking_id = ?99), 'fahrt', ?1, 1, ?2, ?2",
      [`Lieferung und Abholung (bestätigt)`, fahrtRappen]));
  }
  stmts.push(
    // Galerie-Event gleich mit anlegen (geplant) – der Inhaber muss es am Anlass nur noch aktivieren
    await eventBeimBestaetigen(env, b),
    mit("INSERT INTO booking_history (booking_id, actor, field, old_value, new_value) SELECT ?99, ?1, 'status', 'request', 'confirmed'", [u.email]),
    mailEinreihen(env, {
      dedupeKey: `buchung:${id}:bestaetigt`, to: b.contact_email, subject: `Buchungsbestätigung ${b.number} – ${brand.name}`,
      text: `Guten Tag ${b.contact_name}\n\nIhre Anfrage ${b.number} für den ${datumCh(b.event_day)} ist bestätigt.\nTotal: ${chf(total)}\n\n${ZAHLUNG_TEXT}\nDetails im Kundenkonto: ${origin}/konto\n\nIhre Fotokarte: Im Kundenkonto wählen Sie Text, Rahmen und Farben der gedruckten Fotos – bis ${datumCh(aenderbarBis(b.event_day))}. Danach richten wir alles für Ihren Anlass ein.\n\nFreundliche Grüsse\n${brand.name}`,
    }, "EXISTS (SELECT 1 FROM bookings WHERE id = ?6 AND status = 'request')", id),
    env.DB.prepare("UPDATE bookings SET status = 'confirmed', total_rappen = ?2, price_final = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1 AND status = 'request'").bind(id, total),
  );
  let r: D1Result[];
  try {
    r = await env.DB.batch(stmts);
  } catch (e) {
    if (String(e).includes("UNIQUE")) return BELEGT;
    throw e;
  }
  if ((r.at(-1)?.meta.changes ?? 0) !== 1) return NICHT_ANFRAGE;
  await protokolliere(env, u.email, "buchung.bestaetigt", b.number, { total_rappen: total });
  return { status: "confirmed" };
}

/** Anfrage ablehnen: Tage werden wieder frei. */
export async function lehneAb(env: Env, u: AdminUser, id: string): Promise<{ status: string } | Fehler> {
  const b = await env.DB.prepare("SELECT number, status, contact_name, contact_email, event_day FROM bookings WHERE id = ?1").bind(id).first<BuchungZeile>();
  if (!b || b.status !== "request") return NICHT_ANFRAGE;
  const NOCH = "EXISTS (SELECT 1 FROM bookings WHERE id = ?1 AND status = 'request')";
  const r = await env.DB.batch([
    env.DB.prepare(`INSERT INTO booking_history (booking_id, actor, field, old_value, new_value) SELECT ?1, ?2, 'status', 'request', 'declined' WHERE ${NOCH}`).bind(id, u.email),
    mailEinreihen(env, {
      dedupeKey: `buchung:${id}:abgelehnt`, to: b.contact_email, subject: `Ihre Anfrage ${b.number} – ${brand.name}`,
      text: `Guten Tag ${b.contact_name}\n\nLeider können wir Ihre Anfrage ${b.number} für den ${datumCh(b.event_day)} nicht bestätigen. Es entstehen Ihnen keine Kosten.\n\nFreundliche Grüsse\n${brand.name}`,
    }, "EXISTS (SELECT 1 FROM bookings WHERE id = ?6 AND status = 'request')", id),
    env.DB.prepare(`DELETE FROM allocations WHERE booking_id = ?1 AND ${NOCH}`).bind(id),
    env.DB.prepare("UPDATE bookings SET status = 'declined', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1 AND status = 'request'").bind(id),
  ]);
  if ((r.at(-1)?.meta.changes ?? 0) !== 1) return NICHT_ANFRAGE;
  await protokolliere(env, u.email, "buchung.abgelehnt", b.number);
  return { status: "declined" };
}
