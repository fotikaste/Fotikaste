/**
 * Anfrageablauf (seit 2026-11-27, ADR-035): Kunden senden nur eine Anfrage mit unverbindlichem Richtpreis.
 * Die Verfügbarkeit bleibt öffentlich unsichtbar; eine Anfrage belegt keinen Tag. Erst die Bestätigung im Admin
 * belegt die Tage fest. Doppelbuchungen verhindert die Datenbank selbst: `allocation_days` hat
 * UNIQUE(resource_id, day, slot), die Bestätigung läuft als atomarer batch().
 * Preise werden ausschliesslich hier berechnet.
 */
import type { Env } from "../env";
import { brand } from "../../src/config/brand";
import { heuteZurich, istTag, plusTage, tageVonBis, tageZwischen } from "./datum";
import { zufallsId } from "./id";
import { anlassTitel, type Karte, leseKarte, leseLogo, speichereLogo } from "./karte";
import { mailEinreihen, type Mail } from "./mail";
import { chf, fahrtRappen, findeZone, geschaetzteKm, luftlinieKm, position, summe, zusatztage, type Position, type Zone } from "./preis";

export interface Wahl {
  paket: string;
  event: string;
  start: string;
  ende: string;
  lieferung: boolean;
  plz: string | null;
  stornierbar: boolean;
}

export interface Belegung {
  resource_id: string;
  day: string;
}

export interface Angebot {
  wahl: Wahl;
  paketName: string;
  positionen: Position[];
  total_rappen: number;
  preisFix: boolean;
  /** Interner Hinweis für den Inhaber (z. B. kurzfristig, ausserhalb Liefergebiet). Nie an Kunden. */
  grund: string | null;
  zoneId: number | null;
  km: number | null;
  ort: string | null;
  stornoBis: string | null;
  belegung: Belegung[];
  frei: boolean;
  belegteTage: string[];
}

export type Fehler = { status: number; code: string; text: string };
const f = (status: number, code: string, text: string): Fehler => ({ status, code, text });
export const istFehler = (x: unknown): x is Fehler => typeof x === "object" && x !== null && "code" in x && "status" in x;

const iso = (d: Date) => d.toISOString();
export const datumCh = (tag: string) => `${tag.slice(8, 10)}.${tag.slice(5, 7)}.${tag.slice(0, 4)}`;

/** Alle Einstellungen als Objekt (JSON-Werte). */
export async function einstellungen(env: Env): Promise<Record<string, unknown>> {
  const r = await env.DB.prepare("SELECT key, value FROM settings").all<{ key: string; value: string }>();
  return Object.fromEntries(r.results.map((x) => [x.key, JSON.parse(x.value)]));
}
const zahl = (s: Record<string, unknown>, k: string, std: number) => (typeof s[k] === "number" ? (s[k] as number) : std);

async function zonen(env: Env): Promise<Zone[]> {
  const r = await env.DB.prepare("SELECT * FROM delivery_zones WHERE active = 1 ORDER BY sort, id").all<Zone & { cantons: string; plz_ranges: string }>();
  return r.results.map((z) => ({ ...z, cantons: JSON.parse(z.cantons as unknown as string), plz_ranges: JSON.parse(z.plz_ranges as unknown as string) }));
}

async function ortVon(env: Env, plz: string) {
  return env.DB.prepare("SELECT plz, ort, kanton, lat, lon FROM postal_codes WHERE plz = ?1 ORDER BY ort LIMIT 1").bind(plz).first<{ plz: string; ort: string; kanton: string; lat: number; lon: number }>();
}

/** Eingabe prüfen und normalisieren. Unbekannte Felder werden ignoriert. */
export function leseWahl(x: unknown): Wahl | Fehler {
  const o = (x ?? {}) as Record<string, unknown>;
  if (typeof o.paket !== "string" || !/^[a-z]{2,20}$/.test(o.paket)) return f(400, "paket", "Bitte ein Paket wählen.");
  for (const k of ["event", "start", "ende"] as const) if (!istTag(o[k])) return f(400, "datum", "Bitte gültige Daten wählen.");
  const lieferung = o.lieferung === true;
  const plz = typeof o.plz === "string" ? o.plz.trim() : "";
  if (lieferung && !/^\d{4}$/.test(plz)) return f(400, "plz", "Bitte eine vierstellige Postleitzahl angeben.");
  return { paket: o.paket, event: o.event as string, start: o.start as string, ende: o.ende as string, lieferung, plz: lieferung ? plz : null, stornierbar: o.stornierbar === true };
}

/** Angebot berechnen und Verfügbarkeit prüfen (schreibt nichts). */
export async function berechneAngebot(env: Env, wahl: Wahl, jetzt = new Date()): Promise<Angebot | Fehler> {
  const s = await einstellungen(env);
  const heute = heuteZurich(jetzt);
  const { event, start, ende } = wahl;
  if (!(start <= event && event <= ende)) return f(400, "datum", "Der Eventtag muss innerhalb der Mietdauer liegen.");
  const mietTage = tageZwischen(start, ende) + 1;
  if (mietTage > zahl(s, "booking_max_days", 7)) return f(400, "dauer", `Online sind höchstens ${zahl(s, "booking_max_days", 7)} Miettage möglich. Für längere Mieten bitte Kontakt aufnehmen.`);
  const vorlauf = tageZwischen(heute, start);
  if (vorlauf < 1) return f(400, "kurzfristig", "Der Mietbeginn muss frühestens morgen sein.");
  if (tageZwischen(heute, ende) > zahl(s, "booking_horizon_days", 550)) return f(400, "zu_weit", "So weit im Voraus ist noch keine Buchung möglich.");

  const paket = await env.DB.prepare("SELECT slug, name, price_rappen, prints FROM packages WHERE slug = ?1 AND visible = 1").bind(wahl.paket).first<{ slug: string; name: string; price_rappen: number; prints: number | null }>();
  if (!paket) return f(400, "paket", "Dieses Paket gibt es nicht.");

  const positionen: Position[] = [position("paket", `Paket ${paket.name}${paket.prints ? ` (${paket.prints} Abzüge inbegriffen)` : " (ohne Drucker)"}`, 1, paket.price_rappen)];
  const inbegriffen = zahl(s, "booking_included_days", 2);
  const extra = zusatztage(mietTage, inbegriffen);
  if (extra > 0) positionen.push(position("zusatztag", `Zusätzlicher Miettag (über ${inbegriffen} Tage)`, extra, zahl(s, "booking_extra_day_rappen", 4500)));

  let grund: string | null = null;
  let preisFix = true;
  let zone: Zone | null = null;
  let km: number | null = null;
  let ort: string | null = null;
  let minVorlauf = zahl(s, "booking_min_lead_days", 7);

  if (wahl.lieferung) {
    const ziel = await ortVon(env, wahl.plz!);
    const herkunft = await ortVon(env, String(s.delivery_origin_plz ?? ""));
    ort = ziel?.ort ?? null;
    zone = findeZone(await zonen(env), wahl.plz!, ziel?.kanton ?? null);
    if (ziel && herkunft) km = geschaetzteKm(luftlinieKm(herkunft, ziel), zahl(s, "delivery_detour_factor", 1.3));
    if (zone && zone.max_km !== null && km !== null && km > zone.max_km) zone = null;
    if (!zone || km === null) {
      preisFix = false;
      grund = !ziel ? "Postleitzahl nicht im Verzeichnis – Fahrtkosten offen" : "ausserhalb des Liefergebiets – Fahrtkosten offen";
    } else {
      positionen.push(position("fahrt", `Lieferung und Abholung (${km} km ab ${herkunft!.plz} ${herkunft!.ort}, geschätzt)`, 1, fahrtRappen(km, zone)));
      minVorlauf = zone.min_lead_days;
    }
  }
  if (!grund && vorlauf < minVorlauf) grund = `kurzfristig (weniger als ${minVorlauf} Tage im Voraus)`;

  let stornoBis: string | null = null;
  if (wahl.stornierbar) {
    const tage = zahl(s, "flex_cancel_days", 28);
    if (tageZwischen(heute, event) <= tage) return f(400, "storno", `Die Option «stornierbar» ist nur mehr als ${tage} Tage vor dem Event buchbar.`);
    stornoBis = plusTage(event, -tage);
    positionen.push(position("storno", `Option «stornierbar» (kostenlose Absage bis ${datumCh(stornoBis)})`, 1, zahl(s, "flex_cancel_rappen", 2000)));
  }

  const belegung = belegungVon(start, ende, wahl.lieferung, zone?.buffer_days_before ?? 0, zone?.buffer_days_after ?? 0);
  const belegteTage = await belegt(env, belegung, jetzt);

  return {
    wahl, paketName: paket.name, positionen, total_rappen: summe(positionen), preisFix, grund,
    zoneId: zone?.id ?? null, km, ort, stornoBis, belegung, frei: belegteTage.length === 0, belegteTage,
  };
}

/** Belegung: Fotobox jeden Miettag (+ Puffer laut Zone), Lieferung am Liefer- und Abholtag. */
export function belegungVon(start: string, ende: string, lieferung: boolean, vor: number, nach: number): Belegung[] {
  const belegung: Belegung[] = tageVonBis(plusTage(start, -vor), plusTage(ende, nach)).map((day) => ({ resource_id: "fotobox-1", day }));
  if (lieferung) for (const day of new Set([start, ende])) belegung.push({ resource_id: "lieferung", day });
  return belegung;
}

/** Belegung einer gespeicherten Buchung (Puffer aus ihrer Lieferzone). */
export async function belegungDerBuchung(env: Env, b: { start_day: string; end_day: string; delivery: number; zone_id: number | null }): Promise<Belegung[]> {
  const z = b.zone_id ? await env.DB.prepare("SELECT buffer_days_before, buffer_days_after FROM delivery_zones WHERE id = ?1").bind(b.zone_id).first<{ buffer_days_before: number; buffer_days_after: number }>() : null;
  return belegungVon(b.start_day, b.end_day, Boolean(b.delivery), z?.buffer_days_before ?? 0, z?.buffer_days_after ?? 0);
}

/** Freien Slot je Ressource und Tag wählen (bei Kapazität 1 immer Slot 1). null = ein Tag ist voll. */
export async function waehleSlots(env: Env, belegung: Belegung[], ohneAllocation: string | null = null, jetzt = new Date()): Promise<number[] | null> {
  const res = await env.DB.prepare("SELECT id, capacity FROM resources WHERE active = 1").all<{ id: string; capacity: number }>();
  const kapazitaet = new Map(res.results.map((r) => [r.id, r.capacity]));
  const slots: number[] = [];
  for (const b of belegung) {
    const kap = kapazitaet.get(b.resource_id) ?? 1;
    if (kap === 1) {
      slots.push(1);
      continue;
    }
    const r = await env.DB.prepare("SELECT d.slot FROM allocation_days d JOIN allocations a ON a.id = d.allocation_id WHERE d.resource_id = ?1 AND d.day = ?2 AND NOT (a.type = 'hold' AND a.expires_at <= ?3) AND a.id != ?4")
      .bind(b.resource_id, b.day, iso(jetzt), ohneAllocation ?? "").all<{ slot: number }>();
    const besetzt = new Set(r.results.map((x) => x.slot));
    const frei = Array.from({ length: kap }, (_, i) => i + 1).find((x) => !besetzt.has(x));
    if (frei === undefined) return null;
    slots.push(frei);
  }
  return slots;
}

/** Welche der gewünschten Tage sind schon voll? (abgelaufene Holds zählen nicht) */
async function belegt(env: Env, belegung: Belegung[], jetzt: Date): Promise<string[]> {
  if (belegung.length === 0) return [];
  const r = await env.DB.prepare(
    `SELECT d.resource_id, d.day, COUNT(*) AS n, r.capacity FROM allocation_days d
     JOIN allocations a ON a.id = d.allocation_id JOIN resources r ON r.id = d.resource_id
     WHERE d.day >= ?1 AND d.day <= ?2 AND NOT (a.type = 'hold' AND a.expires_at <= ?3)
     GROUP BY d.resource_id, d.day`,
  ).bind(belegung.reduce((m, b) => (b.day < m ? b.day : m), "9999"), belegung.reduce((m, b) => (b.day > m ? b.day : m), "0000"), iso(jetzt))
    .all<{ resource_id: string; day: string; n: number; capacity: number }>();
  const voll = new Set(r.results.filter((x) => x.n >= x.capacity).map((x) => `${x.resource_id}|${x.day}`));
  return [...new Set(belegung.filter((b) => voll.has(`${b.resource_id}|${b.day}`)).map((b) => b.day))].sort();
}

export interface Kontakt {
  name: string;
  firma: string | null;
  email: string;
  telefon: string;
  strasse: string | null;
  gaeste: number | null;
  nachricht: string | null;
}

export function leseKontakt(x: unknown, lieferung: boolean): Kontakt | Fehler {
  const o = (x ?? {}) as Record<string, unknown>;
  const text = (k: string, max: number) => (typeof o[k] === "string" ? (o[k] as string).trim().slice(0, max) : "");
  const name = text("name", 100);
  const email = text("email", 254).toLowerCase();
  const telefon = text("telefon", 30);
  const strasse = text("strasse", 120);
  if (name.length < 2) return f(400, "name", "Bitte Vor- und Nachnamen angeben.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return f(400, "email", "Bitte eine gültige E-Mail-Adresse angeben.");
  if (!/^\+?[\d\s()/-]{6,30}$/.test(telefon)) return f(400, "telefon", "Bitte eine gültige Telefonnummer angeben.");
  if (lieferung && strasse.length < 3) return f(400, "strasse", "Bitte Strasse und Hausnummer des Eventorts angeben.");
  const g = o.gaeste === undefined || o.gaeste === null || o.gaeste === "" ? null : Number(o.gaeste);
  if (g !== null && !(Number.isInteger(g) && g >= 1 && g <= 5000)) return f(400, "gaeste", "Bitte eine gültige Gästezahl angeben.");
  if (o.agb !== true) return f(400, "agb", "Bitte die AGB akzeptieren.");
  return { name, firma: text("firma", 100) || null, email, telefon, strasse: lieferung ? strasse : null, gaeste: g, nachricht: text("nachricht", 2000) || null };
}

/** Zahlung: immer persönlich vereinbart (Entscheid Inhaber 2026-11-26) – keine Zahlungsfunktion, keine Bankdaten, keine Erinnerungen. */
export const ZAHLUNG_TEXT = "Online wird nichts bezahlt. Wir melden uns persönlich bei Ihnen, um die Zahlung zu vereinbaren.";

const STORNO_TEXT = (stornoBis: string | null) =>
  stornoBis
    ? `Option «stornierbar»: kostenlose Absage bis ${datumCh(stornoBis)}, danach ist der ganze Mietpreis geschuldet.`
    : "Ohne Option «stornierbar» kostet eine Absage bis 28 Tage vor dem Anlass 50 % des Mietpreises, danach den ganzen Mietpreis (siehe AGB).";

/** Eingangsbestätigung an den Kunden: sagt bewusst nichts über die Verfügbarkeit. */
function anfrageText(nummer: string, a: Angebot, k: Kontakt, origin: string): string {
  const w = a.wahl;
  const zeilen = a.positionen.map((p) => `- ${p.qty > 1 ? `${p.qty} × ` : ""}${p.text}: ${chf(p.total_rappen)}`).join("\n");
  return [
    `Guten Tag ${k.name}`,
    "",
    `Vielen Dank für Ihre Anfrage ${nummer}. Wir prüfen sie und melden uns so schnell wie möglich bei Ihnen.`,
    "Verbindlich wird die Miete erst mit unserer Bestätigung. Bis dahin entstehen Ihnen keine Kosten.",
    "",
    "Ihre Angaben:",
    `Eventtag: ${datumCh(w.event)}`,
    `Miete: ${datumCh(w.start)} bis ${datumCh(w.ende)}`,
    w.lieferung ? `Lieferung an: ${k.strasse}, ${w.plz} ${a.ort ?? ""}`.trim() : "Selbstabholung (Ort und Zeit vereinbaren wir mit Ihnen)",
    "",
    "Unverbindlicher Richtpreis:",
    zeilen,
    `Total: ${chf(a.total_rappen)}${a.preisFix ? "" : " (ohne Fahrtkosten – nennen wir Ihnen in unserer Antwort)"}`,
    "",
    ZAHLUNG_TEXT,
    `Nach der Bestätigung gilt: ${STORNO_TEXT(a.stornoBis)}`,
    "",
    `Ihre Anfragen sehen Sie im Kundenkonto: ${origin}/konto`,
    "",
    "Freundliche Grüsse",
    brand.name,
  ].join("\n");
}

/**
 * Anfrage speichern (Status «request»). Belegt KEINEN Tag und verrät nichts über die Verfügbarkeit:
 * Die Antwort ist für freie und belegte Termine gleich. Interne Hinweise (kurzfristig, Kalender belegt …) sieht nur der Inhaber.
 */
export async function stelleAnfrage(env: Env, rohWahl: unknown, rohKontakt: unknown, origin: string, jetzt = new Date(), rohKarte?: unknown): Promise<{ id: string; nummer: string } | Fehler> {
  const wahl = leseWahl(rohWahl);
  if (istFehler(wahl)) return wahl;
  const a = await berechneAngebot(env, wahl, jetzt);
  if (istFehler(a)) return a;
  const k = leseKontakt(rohKontakt, wahl.lieferung);
  if (istFehler(k)) return k;
  // Fotokarte (Pflicht im Formular; ältere Aufrufe ohne Karte → Standard) und optional ein Logo
  const ko = rohKarte && typeof rohKarte === "object" ? (rohKarte as Record<string, unknown>) : null;
  const karte: Karte | string | null = ko ? leseKarte(ko, { anlassPflicht: true }) : null;
  if (typeof karte === "string") return { status: 400, code: "karte", text: karte };
  const logo = leseLogo(ko?.logo);
  if (typeof logo === "string") return { status: 400, code: "logo", text: logo };
  const s = await einstellungen(env);
  const hinweis = [a.grund, a.frei ? null : `Kalender belegt am ${a.belegteTage.map(datumCh).join(", ")}`].filter(Boolean).join(" · ") || null;
  const id = zufallsId();
  const jahr = heuteZurich(jetzt).slice(0, 4);
  const w = wahl;
  const stmts = () => [
    env.DB.prepare("INSERT OR IGNORE INTO customers (id, email, name) VALUES (?1, ?2, ?3)").bind(zufallsId(), k.email, k.name),
    env.DB.prepare(
      `INSERT INTO bookings (id, number, status, customer_id, contact_name, contact_company, contact_phone, contact_email, package_slug,
        event_day, start_day, end_day, delivery, street, plz, city, zone_id, km_estimated, guests, flex_cancel, flex_cancel_until, message,
        total_rappen, price_final, reason, terms_version)
       SELECT ?1, 'FK-' || ?2 || '-' || printf('%04d', (SELECT COUNT(*) FROM bookings WHERE number LIKE 'FK-' || ?2 || '-%') + 1), 'request',
        (SELECT id FROM customers WHERE email = ?3), ?4, ?5, ?6, ?3, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24`,
    ).bind(id, jahr, k.email, k.name, k.firma, k.telefon, w.paket, w.event, w.start, w.ende, w.lieferung ? 1 : 0, k.strasse, w.plz, a.ort,
      a.zoneId, a.km, k.gaeste, a.stornoBis ? 1 : 0, a.stornoBis, k.nachricht, a.total_rappen, a.preisFix ? 1 : 0, hinweis, String(s.terms_version ?? "")),
    ...a.positionen.map((p, i) => env.DB.prepare("INSERT INTO booking_items (booking_id, pos, code, text, qty, unit_rappen, total_rappen) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
      .bind(id, i + 1, p.code, p.text, p.qty, p.unit_rappen, p.total_rappen)),
    env.DB.prepare("INSERT INTO booking_history (booking_id, actor, field, new_value) VALUES (?1, 'kunde', 'status', 'request')").bind(id),
    ...(karte ? [env.DB.prepare(
      `UPDATE bookings SET anlass = ?2, karte_zeile1 = ?3, karte_zeile2 = ?4, karte_zeile2_aus = ?5, rahmen = ?6, thema = ?7, logo_position = ?8, logo_modus = ?9,
         logo_key = ?10, logo_typ = ?11, logo_bytes = ?12, logo_sha256 = ?13 WHERE id = ?1`,
    ).bind(id, karte.anlass, karte.zeile1, karte.zeile2, karte.zeile2_aus ? 1 : 0, karte.rahmen, karte.thema, karte.logo_position, karte.logo_modus,
      gespeichert?.key ?? null, gespeichert?.typ ?? null, gespeichert?.bytes ?? null, gespeichert?.sha256 ?? null)] : []),
  ];
  // Logo zuerst privat speichern (Kostenschutz); scheitert die Anfrage danach, wird es wieder gelöscht
  let gespeichert: { key: string; typ: string; bytes: number; sha256: string } | null = null;
  if (logo && karte) {
    const g = await speichereLogo(env, id, logo);
    if (typeof g === "string") return { status: 507, code: "logo", text: g };
    gespeichert = g;
  }
  // Zwei gleichzeitige Anfragen könnten dieselbe Nummer erhalten → UNIQUE schlägt an, der ganze batch wird zurückgerollt, neuer Versuch.
  for (let versuch = 1; ; versuch++) {
    try {
      await env.DB.batch(stmts());
      break;
    } catch (e) {
      if (!String(e).includes("UNIQUE") || versuch >= 3) {
        if (gespeichert) await env.PHOTOS.delete(gespeichert.key);
        throw e;
      }
    }
  }
  const b = await env.DB.prepare("SELECT number FROM bookings WHERE id = ?1").bind(id).first<{ number: string }>();
  const nummer = b!.number;

  const mails: Mail[] = [{ dedupeKey: `buchung:${id}:eingang`, to: k.email, subject: `Ihre Anfrage ${nummer} – ${brand.name}`, text: anfrageText(nummer, a, k, origin) }];
  const inhaber = await env.DB.prepare("SELECT email FROM admin_users WHERE role = 'owner' AND active = 1").all<{ email: string }>();
  for (const o of inhaber.results) {
    mails.push({
      dedupeKey: `buchung:${id}:inhaber:${o.email}`, to: o.email, subject: `Neue Anfrage ${nummer} (${datumCh(w.event)})`,
      text: [
        `Neue Anfrage ${nummer}`,
        `Kunde: ${k.name}${k.firma ? `, ${k.firma}` : ""} · ${k.telefon} · ${k.email}`,
        `Event: ${datumCh(w.event)} (Miete ${datumCh(w.start)}–${datumCh(w.ende)}), ${w.lieferung ? `Lieferung ${w.plz} ${a.ort ?? ""}`.trim() : "Selbstabholung"}`,
        `Richtpreis: ${chf(a.total_rappen)}${a.preisFix ? "" : " + Fahrtkosten offen"}`,
        hinweis ? `Hinweis: ${hinweis}` : "Hinweis: keiner – der Termin ist laut Kalender frei.",
        karte ? `Fotokarte: ${anlassTitel(karte.anlass)} · «${karte.zeile1}» · Rahmen ${karte.rahmen} · Farben ${karte.thema}${gespeichert ? ` · mit Logo (${karte.logo_modus === "nur_logo" ? "nur Logo" : "Logo und Text"}, ${karte.logo_position.replace("_", " ")})` : ""}` : "Fotokarte: noch offen",
        "",
        `Bitte rasch beantworten: ${origin}/admin/buchungen/${id}`,
      ].join("\n"),
    });
  }
  await env.DB.batch(mails.map((m) => mailEinreihen(env, m)));
  return { id, nummer };
}
