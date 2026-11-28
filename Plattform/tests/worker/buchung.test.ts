import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../../worker/index";
import { berechneAngebot, istFehler, leseWahl, type Wahl } from "../../worker/lib/buchung";
import { plusTage, heuteZurich } from "../../worker/lib/datum";
import { db, jwt, makeEnv, schliesse } from "./helpers";

afterAll(schliesse);

const BASE = "https://fotikaste.example";
let ipZaehler = 0;
/** Jede Anfrage mit eigener IP, damit sich die Anfragebegrenzung der Tests nicht gegenseitig stört. */
function req(pfad: string, body?: unknown, opts: { ip?: string; cookie?: string; origin?: string; token?: string } = {}) {
  const headers: Record<string, string> = { "CF-Connecting-IP": opts.ip ?? `10.0.${Math.floor(++ipZaehler / 250)}.${ipZaehler % 250}` };
  if (body !== undefined) Object.assign(headers, { "Content-Type": "application/json", Origin: opts.origin ?? BASE });
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.token) headers["Cf-Access-Jwt-Assertion"] = opts.token;
  return new Request(BASE + pfad, { method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) });
}
const wahl = (start: string, ende: string, extra: Partial<Wahl> = {}): Wahl => ({ paket: "premium", event: start, start, ende, lieferung: true, plz: "8001", stornierbar: false, ...extra });
const kontakt = (email = "kunde.a@example.ch") => ({ name: "Anna Test", email, telefon: "+41 79 000 00 00", strasse: "Testweg 1", gaeste: 80, agb: true });
const admin = (email = "inhaber@example.ch") => jwt({ email });

/** Anfrage senden → { r, id } (id = Buchungs-ID, falls erfolgreich). */
async function sende(w: Wahl, email = "kunde.a@example.ch") {
  const r = await handle(req("/api/anfrage", { wahl: w, kontakt: kontakt(email) }), await makeEnv());
  const text = await r.clone().text();
  const nummer = r.status === 201 ? (JSON.parse(text) as { nummer: string }).nummer : null;
  const id = nummer ? (await (await db()).prepare("SELECT id FROM bookings WHERE number = ?1").bind(nummer).first<{ id: string }>())!.id : null;
  return { r, text, nummer, id: id! };
}
const bestaetige = async (id: string, body: unknown = {}, email = "inhaber@example.ch") => handle(req(`/api/admin/buchungen/${id}/bestaetigen`, body, { token: await admin(email) }), await makeEnv());
const belegteTage = async (id: string) => (await (await db()).prepare(
  "SELECT d.resource_id, d.day FROM allocation_days d JOIN allocations a ON a.id = d.allocation_id WHERE a.booking_id = ?1 ORDER BY 1, 2",
).bind(id).all<{ resource_id: string; day: string }>()).results;

beforeAll(async () => {
  // TESTDATEN: Das echte Verzeichnis (Migration 0003) wird in der separaten Testdatenbank durch erfundene Koordinaten ersetzt,
  // damit die Distanzen exakt bekannt sind.
  await (await db()).batch([
    (await db()).prepare("DELETE FROM postal_codes"),
    (await db()).prepare("INSERT INTO postal_codes (plz, ort, kanton, lat, lon) VALUES ('8370', 'Startort (Test)', 'TG', 47.0, 9.0), ('8500', 'Nahort (Test)', 'TG', 47.1, 9.0), ('8001', 'Fernort (Test)', 'ZH', 47.2, 9.0), ('3000', 'Aussenort (Test)', 'BE', 47.3, 9.0)"),
  ]);
});

describe("Richtpreis (serverseitig, ohne Verfügbarkeit)", () => {
  it("Premium mit Lieferung 29 km: 450 + 50 + 9 × 1.20; nichts über Verfügbarkeit oder interne Hinweise", async () => {
    const r = await handle(req("/api/buchung/angebot", wahl("2027-03-05", "2027-03-06")), await makeEnv());
    expect(r.status).toBe(200);
    const a = (await r.json()) as Record<string, unknown> & { total_rappen: number; km: number; positionen: { code: string; total_rappen: number }[] };
    expect(a.km).toBe(29);
    expect(a.positionen.map((p) => [p.code, p.total_rappen])).toEqual([["paket", 45000], ["fahrt", 6080]]);
    expect(a.total_rappen).toBe(51080);
    for (const geheim of ["frei", "belegteTage", "belegung", "grund", "modus", "zoneId"]) expect(a).not.toHaveProperty(geheim);
  });
  it("Nahort 15 km: Pauschale; 4 Miettage = 2 Zusatztage; Option stornierbar", async () => {
    const r = await handle(req("/api/buchung/angebot", wahl("2027-03-10", "2027-03-13", { plz: "8500", stornierbar: true, paket: "essential" })), await makeEnv());
    const a = (await r.json()) as { total_rappen: number; stornoBis: string; positionen: { code: string; qty: number; total_rappen: number }[] };
    expect(a.positionen.map((p) => [p.code, p.qty, p.total_rappen])).toEqual([["paket", 1, 29000], ["zusatztag", 2, 9000], ["fahrt", 1, 5000], ["storno", 1, 2000]]);
    expect(a.total_rappen).toBe(45000);
    expect(a.stornoBis).toBe("2027-02-10");
  });
  it("Selbstabholung ohne Fahrt; Preise aus dem Browser werden ignoriert", async () => {
    const r = await handle(req("/api/buchung/angebot", { ...wahl("2027-03-15", "2027-03-16", { lieferung: false, paket: "signature" }), total_rappen: 1, preis: 1 }), await makeEnv());
    expect(((await r.json()) as { total_rappen: number }).total_rappen).toBe(59000);
  });
  it("ungültige Eingaben: 400", async () => {
    const env = await makeEnv();
    const fall = async (w: unknown) => (await handle(req("/api/buchung/angebot", w), env)).status;
    expect(await fall(wahl("2027-03-05", "2027-03-04"))).toBe(400); // Ende vor Beginn
    expect(await fall({ ...wahl("2027-03-05", "2027-03-06"), event: "2027-03-08" })).toBe(400); // Event ausserhalb
    expect(await fall(wahl("2027-03-01", "2027-03-20"))).toBe(400); // > 7 Tage
    expect(await fall(wahl("2027-03-05", "2027-03-06", { paket: "gold" }))).toBe(400);
    expect(await fall(wahl("2027-03-05", "2027-03-06", { plz: "80" }))).toBe(400);
    expect(await fall(wahl("2020-03-05", "2020-03-06"))).toBe(400); // Vergangenheit
    expect(await fall(wahl("2030-03-05", "2030-03-06"))).toBe(400); // zu weit
    const bald = plusTage(heuteZurich(), 20);
    expect(await fall(wahl(bald, bald, { stornierbar: true }))).toBe(400); // Storno-Option nur > 28 Tage vorher
  });
  it("ausserhalb Gebiet: Fahrtkosten offen; interne Hinweise nur im Server (kurzfristig, unbekannte PLZ)", async () => {
    const env = await makeEnv();
    const a2 = (await (await handle(req("/api/buchung/angebot", wahl("2027-03-05", "2027-03-06", { plz: "3000" })), env)).json()) as { preisFix: boolean; positionen: { code: string }[] };
    expect(a2.preisFix).toBe(false);
    expect(a2.positionen.map((p) => p.code)).toEqual(["paket"]);
    const intern = async (w: Wahl) => {
      const x = leseWahl(w);
      if (istFehler(x)) throw new Error(x.text);
      const a = await berechneAngebot(env, x);
      if (istFehler(a)) throw new Error(a.text);
      return a.grund;
    };
    const kurz = plusTage(heuteZurich(), 3);
    expect(await intern(wahl(kurz, kurz))).toContain("kurzfristig");
    expect(await intern(wahl("2027-03-05", "2027-03-06", { plz: "9999" }))).toContain("nicht im Verzeichnis");
  });
});

describe("Anfrage (ADR-035)", () => {
  it("wird als Anfrage gespeichert, belegt keinen Tag, Snapshot, keine Zahlungsdaten, Mails ohne Verfügbarkeit", async () => {
    const { r, nummer, id } = await sende(wahl("2027-04-02", "2027-04-03"));
    expect(r.status).toBe(201);
    expect(nummer).toMatch(/^FK-\d{4}-\d{4}$/);
    const d = await db();
    const row = await d.prepare("SELECT status, total_rappen, terms_version, reason FROM bookings WHERE id = ?1").bind(id).first<{ status: string; total_rappen: number; terms_version: string; reason: string | null }>();
    expect(row).toMatchObject({ status: "request", total_rappen: 51080, terms_version: "2026-11-27", reason: null });
    const items = await d.prepare("SELECT code, total_rappen FROM booking_items WHERE booking_id = ?1 ORDER BY pos").bind(id).all();
    expect(items.results).toEqual([{ code: "paket", total_rappen: 45000 }, { code: "fahrt", total_rappen: 6080 }]);
    expect(await belegteTage(id)).toEqual([]); // nichts belegt
    const zahlungen = await d.prepare("SELECT COUNT(*) AS n FROM payments WHERE booking_id = ?1").bind(id).first<{ n: number }>();
    expect(zahlungen?.n).toBe(0);
    const mails = await d.prepare("SELECT to_email, test_mode, subject, body_text FROM outbox WHERE dedupe_key LIKE ?1 ORDER BY id").bind(`buchung:${id}:%`).all<{ to_email: string; test_mode: number; subject: string; body_text: string }>();
    expect(mails.results.map((m) => [m.to_email, m.test_mode])).toEqual([["kunde.a@example.ch", 1], ["inhaber@example.ch", 1]]);
    const kunde = mails.results[0]!;
    expect(kunde.subject).toBe(`Ihre Anfrage ${nummer} – Fotikaste`);
    expect(kunde.body_text).toContain("Unverbindlicher Richtpreis");
    expect(kunde.body_text).toContain("CHF 510.80");
    expect(kunde.body_text).toContain("erst mit unserer Bestätigung");
    expect(kunde.body_text).toContain("Online wird nichts bezahlt. Wir melden uns persönlich");
    expect(kunde.body_text).not.toMatch(/frei|belegt|verfügbar|reserviert|IBAN|Anzahlung|Kaution|fällig/i);
    expect(mails.results[1]!.body_text).toContain("laut Kalender frei");
    expect(mails.results[1]!.body_text).toContain(`/admin/buchungen/${id}`);
  });

  it("die Antwort verrät nicht, ob der Termin belegt ist", async () => {
    const d = await db();
    await d.batch([
      d.prepare("INSERT INTO allocations (id, type, note) VALUES ('sperre-test-anfrage', 'block', 'Testsperre Anfrage')"),
      d.prepare("INSERT INTO allocation_days (allocation_id, resource_id, day, slot) VALUES ('sperre-test-anfrage', 'fotobox-1', '2027-04-20', 1)"),
    ]);
    const belegt = await sende(wahl("2027-04-20", "2027-04-20"));
    const frei = await sende(wahl("2027-04-21", "2027-04-21"));
    expect([belegt.r.status, frei.r.status]).toEqual([201, 201]);
    expect(Object.keys(JSON.parse(belegt.text))).toEqual(Object.keys(JSON.parse(frei.text)));
    expect(belegt.text.replace(/FK-\d{4}-\d{4}/, "")).toBe(frei.text.replace(/FK-\d{4}-\d{4}/, ""));
    // … aber der Inhaber sieht es
    const grund = await d.prepare("SELECT reason FROM bookings WHERE id = ?1").bind(belegt.id).first<{ reason: string }>();
    expect(grund?.reason).toContain("Kalender belegt am 20.04.2027");
    const kundenmail = await d.prepare("SELECT body_text FROM outbox WHERE dedupe_key = ?1").bind(`buchung:${belegt.id}:eingang`).first<{ body_text: string }>();
    expect(kundenmail?.body_text).not.toMatch(/belegt|frei/i);
  });

  it("alte Wege sind geschlossen: kein öffentlicher Kalender, kein Halten, kein Direktabschluss", async () => {
    const env = await makeEnv();
    expect((await handle(req("/api/verfuegbarkeit?von=2027-04-01&bis=2027-04-30"), env)).status).toBe(404);
    expect((await handle(req("/api/buchung/halten", { wahl: wahl("2027-04-25", "2027-04-25") }), env)).status).toBe(404);
    expect((await handle(req("/api/buchung/abschliessen", { halteId: "0".repeat(32), kontakt: kontakt() }), env)).status).toBe(404);
  });

  it("Kontaktangaben werden geprüft, AGB sind Pflicht; bei Fehlern entsteht nichts", async () => {
    const env = await makeEnv();
    const vorher = await (await db()).prepare("SELECT COUNT(*) AS n FROM bookings").first<{ n: number }>();
    for (const k of [{ ...kontakt(), agb: false }, { ...kontakt(), email: "kein-mail" }, { ...kontakt(), strasse: "" }, { ...kontakt(), telefon: "abc" }]) {
      expect((await handle(req("/api/anfrage", { wahl: wahl("2027-06-02", "2027-06-03"), kontakt: k }), env)).status).toBe(400);
    }
    expect((await handle(req("/api/anfrage", { wahl: wahl("2027-06-03", "2027-06-02"), kontakt: kontakt() }), env)).status).toBe(400);
    const nachher = await (await db()).prepare("SELECT COUNT(*) AS n FROM bookings").first<{ n: number }>();
    expect(nachher?.n).toBe(vorher?.n);
  });

  it("Schutz: fremde Herkunft 403, Anfragebegrenzung 429, Turnstile in Produktion ohne Schlüssel 403", async () => {
    const env = await makeEnv();
    expect((await handle(req("/api/anfrage", { wahl: wahl("2027-06-10", "2027-06-10"), kontakt: kontakt() }, { origin: "https://boese.example" }), env)).status).toBe(403);
    const status: number[] = [];
    for (let i = 0; i < 11; i++) status.push((await handle(req("/api/anfrage", { wahl: wahl("2027-06-11", "2027-06-11", { paket: "x1" }), kontakt: kontakt() }, { ip: "192.0.2.77" }), env)).status);
    expect(status.slice(0, 10).every((s) => s === 400)).toBe(true);
    expect(status[10]).toBe(429);
    const prod = await makeEnv({ ENVIRONMENT: "production" });
    expect((await handle(req("/api/anfrage", { wahl: wahl("2027-06-12", "2027-06-12"), kontakt: kontakt() }), prod)).status).toBe(403);
  });

  it("viele gleichzeitige Anfragen → alle gespeichert, jede mit eigener Nummer", async () => {
    const antworten = await Promise.all(Array.from({ length: 15 }, (_, i) => sende(wahl("2027-06-20", "2027-06-20"), `parallel.${i}@example.ch`)));
    expect(antworten.every((a) => a.r.status === 201)).toBe(true);
    expect(new Set(antworten.map((a) => a.nummer)).size).toBe(15);
  });
});

describe("Bestätigen im Admin (belegt erst jetzt)", () => {
  it("ausserhalb Gebiet: Fahrtkosten nötig, nur mit Recht, belegt Fotobox und Lieferung, nur einmal", async () => {
    const { id } = await sende(wahl("2027-07-02", "2027-07-02", { plz: "3000" }), "kunde.c@example.ch");
    expect((await bestaetige(id, { fahrtRappen: 9000 }, "mitarbeiter@example.ch")).status).toBe(403);
    expect((await bestaetige(id, {})).status).toBe(400);
    expect(await belegteTage(id)).toEqual([]);
    expect((await bestaetige(id, { fahrtRappen: 9000 })).status).toBe(200);
    const b = await (await db()).prepare("SELECT status, total_rappen, price_final FROM bookings WHERE id = ?1").bind(id).first();
    expect(b).toEqual({ status: "confirmed", total_rappen: 54000, price_final: 1 });
    expect(await belegteTage(id)).toEqual([{ resource_id: "fotobox-1", day: "2027-07-02" }, { resource_id: "lieferung", day: "2027-07-02" }]);
    expect((await bestaetige(id, { fahrtRappen: 1 })).status).toBe(409); // nur einmal
    const log = await (await db()).prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'buchung.bestaetigt' AND target = (SELECT number FROM bookings WHERE id = ?1)").bind(id).first<{ n: number }>();
    expect(log?.n).toBe(1);
  });

  it("zwei Anfragen für denselben Tag: wer zuerst bestätigt wird, erhält ihn; die andere bleibt Anfrage", async () => {
    const a = await sende(wahl("2027-07-09", "2027-07-09", { lieferung: false }), "erste@example.ch");
    const b = await sende(wahl("2027-07-09", "2027-07-10", { lieferung: false }), "zweite@example.ch");
    // Vor dem Bestätigen sieht der Inhaber beide als «vorgemerkt»
    const seiteB = await (await handle(req(`/admin/buchungen/${b.id}`, undefined, { token: await admin() }), await makeEnv())).text();
    expect(seiteB).toContain("Frei – die Tage sind im Kalender nicht belegt.");
    expect(seiteB).toContain(a.nummer!);
    expect((await bestaetige(a.id)).status).toBe(200);
    const r = await bestaetige(b.id);
    expect(r.status).toBe(409);
    expect(((await r.json()) as { fehler: string }).fehler).toBe("belegt");
    expect((await (await db()).prepare("SELECT status FROM bookings WHERE id = ?1").bind(b.id).first<{ status: string }>())?.status).toBe("request");
    expect(await belegteTage(b.id)).toEqual([]);
    const seiteB2 = await (await handle(req(`/admin/buchungen/${b.id}`, undefined, { token: await admin() }), await makeEnv())).text();
    expect(seiteB2).toContain("Belegt – so nicht bestätigbar.");
    expect(seiteB2).toContain(`/admin/buchungen/${a.id}`);
  });

  it("gleichzeitiges Bestätigen zweier Anfragen am selben Tag → genau eine", async () => {
    const a = await sende(wahl("2027-07-16", "2027-07-16", { lieferung: false }));
    const b = await sende(wahl("2027-07-16", "2027-07-16", { lieferung: false }));
    const status = (await Promise.all([bestaetige(a.id), bestaetige(b.id)])).map((r) => r.status).sort();
    expect(status).toEqual([200, 409]);
    const n = await (await db()).prepare("SELECT COUNT(*) AS n FROM allocation_days WHERE resource_id = 'fotobox-1' AND day = '2027-07-16'").first<{ n: number }>();
    expect(n?.n).toBe(1);
  });

  it("Ablehnen: Status abgelehnt, nichts belegt", async () => {
    const { id } = await sende(wahl("2027-07-23", "2027-07-23"));
    expect((await handle(req(`/api/admin/buchungen/${id}/ablehnen`, {}, { token: await admin("admin@example.ch") }), await makeEnv())).status).toBe(200);
    expect((await (await db()).prepare("SELECT status FROM bookings WHERE id = ?1").bind(id).first<{ status: string }>())?.status).toBe("declined");
    expect(await belegteTage(id)).toEqual([]);
  });

  it("Admin-Kalender zeigt offene Anfragen als vorgemerkt; Mitarbeiter ohne Aktionsknöpfe", async () => {
    const { nummer } = await sende(wahl("2027-08-13", "2027-08-14"));
    const k = await (await handle(req("/admin/kalender?monat=2027-08", undefined, { token: await admin() }), await makeEnv())).text();
    expect(k).toContain(`${nummer} Anna Test (Anfrage, vorgemerkt)`);
    const env = await makeEnv();
    const t = await (await handle(req("/admin", undefined, { token: await admin() }), env)).text();
    expect(t).toContain("E-Mail-Ausgang");
    const m = await (await handle(req("/admin", undefined, { token: await admin("mitarbeiter@example.ch") }), env)).text();
    expect(m).toContain("Anfrage");
    expect(m).not.toContain("Bestätigen</button>");
  });
});

describe("Kundenportal (Magic Link)", () => {
  async function anmelden(email: string): Promise<string> {
    const env = await makeEnv();
    const r = await handle(req("/api/konto/link", { email }), env);
    expect(r.status).toBe(200);
    const m = await (await db()).prepare("SELECT body_text FROM outbox WHERE to_email = ?1 AND dedupe_key LIKE 'magic:%' ORDER BY id DESC LIMIT 1").bind(email).first<{ body_text: string }>();
    const token = m!.body_text.match(/#([0-9a-f]{64})/)![1]!;
    const a = await handle(req("/api/konto/anmelden", { token }), env);
    expect(a.status).toBe(200);
    const cookie = a.headers.get("Set-Cookie")!;
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    // ein zweites Mal geht nicht
    expect((await handle(req("/api/konto/anmelden", { token }), env)).status).toBe(400);
    return cookie.split(";")[0]!;
  }

  it("unbekannte Adresse: gleiche Antwort, keine Mail", async () => {
    const r = await handle(req("/api/konto/link", { email: "niemand@example.ch" }), await makeEnv());
    expect(r.status).toBe(200);
    const n = await (await db()).prepare("SELECT COUNT(*) AS n FROM outbox WHERE to_email = 'niemand@example.ch'").first<{ n: number }>();
    expect(n?.n).toBe(0);
  });

  it("Kunde sieht nur eigene Buchungen; ohne Sitzung 401; Abmelden widerruft", async () => {
    await sende(wahl("2027-08-06", "2027-08-07"), "kunde.b@example.ch");
    const env = await makeEnv();
    const a = await anmelden("kunde.a@example.ch");
    const b = await anmelden("kunde.b@example.ch");
    const ja = (await (await handle(req("/api/konto/buchungen", undefined, { cookie: a }), env)).json()) as { buchungen: { event_day: string; positionen: unknown[]; bezahlt: number }[] };
    const jb = (await (await handle(req("/api/konto/buchungen", undefined, { cookie: b }), env)).json()) as { buchungen: { event_day: string; contact_email?: string }[] };
    expect(ja.buchungen.length).toBeGreaterThanOrEqual(3);
    expect(ja.buchungen.some((x) => x.event_day === "2027-08-06")).toBe(false);
    expect(jb.buchungen.map((x) => x.event_day)).toEqual(["2027-08-06"]);
    expect(ja.buchungen[0]!.positionen.length).toBeGreaterThan(0);
    expect(JSON.stringify(ja)).not.toContain("kunde.b@");
    expect((await handle(req("/api/konto/buchungen"), env)).status).toBe(401);
    expect((await handle(req("/api/konto/buchungen", undefined, { cookie: "fk_sitzung=" + "0".repeat(64) }), env)).status).toBe(401);
    expect((await handle(req("/api/konto/abmelden", {}, { cookie: a }), env)).status).toBe(200);
    expect((await handle(req("/api/konto/buchungen", undefined, { cookie: a }), env)).status).toBe(401);
  });

  it("abgelaufener Link wird abgelehnt; höchstens 5 Links pro Adresse und Stunde", async () => {
    const env = await makeEnv();
    const d = await db();
    await handle(req("/api/konto/link", { email: "kunde.c@example.ch" }), env);
    const m = await d.prepare("SELECT body_text FROM outbox WHERE to_email = 'kunde.c@example.ch' AND dedupe_key LIKE 'magic:%'").first<{ body_text: string }>();
    await d.prepare("UPDATE magic_links SET expires_at = '2000-01-01T00:00:00.000Z'").run();
    expect((await handle(req("/api/konto/anmelden", { token: m!.body_text.match(/#([0-9a-f]{64})/)![1] }), env)).status).toBe(400);
    for (let i = 0; i < 6; i++) await handle(req("/api/konto/link", { email: "kunde.c@example.ch" }), env);
    const n = await d.prepare("SELECT COUNT(*) AS n FROM magic_links l JOIN customers c ON c.id = l.customer_id WHERE c.email = 'kunde.c@example.ch'").first<{ n: number }>();
    expect(n!.n).toBe(5);
  });

  it("Produktions-Cookie mit __Host- und Secure", async () => {
    const { sitzungsCookie } = await import("../../worker/lib/kunde");
    const c = sitzungsCookie(await makeEnv({ ENVIRONMENT: "production" }), "abc", 10);
    expect(c.startsWith("__Host-fk_sitzung=abc")).toBe(true);
    expect(c).toContain("Secure");
  });
});
