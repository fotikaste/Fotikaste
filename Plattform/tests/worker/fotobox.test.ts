/** Phase 5: Geräte-API, Uploads in den privaten Speicher, Gäste-Links, Veranstalter-Galerie, Löschung. */
import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../../worker/index";
import { wartung } from "../../worker/lib/wartung";
import { db, fotos, jwt, makeEnv, schliesse } from "./helpers";

afterAll(schliesse);
const BASE = "https://fotikaste.example";
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
/** Kleines «JPEG» (gültiger Dateianfang, Inhalt egal – der Server prüft Grösse, Prüfsumme und JPEG-Kennung). */
const jpeg = (n: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...randomBytes(n)]);

const admin = async (pfad: string, felder?: Record<string, string>, email = "inhaber@example.ch") =>
  handle(new Request(BASE + pfad, felder
    ? { method: "POST", body: new URLSearchParams(felder).toString(), headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: BASE, "Cf-Access-Jwt-Assertion": await jwt({ email }) } }
    : { headers: { "Cf-Access-Jwt-Assertion": await jwt({ email }) } }), await makeEnv());

/** Geräte-Anfrage: bewusst OHNE Origin-Kopfzeile (wie die Fotobox). */
const geraet = async (token: string, pfad: string, opts: { method?: string; json?: unknown; body?: Uint8Array } = {}) =>
  handle(new Request(`${BASE}/api/device/v1${pfad}`, {
    method: opts.method ?? (opts.json || opts.body ? "POST" : "GET"),
    headers: { Authorization: `Bearer ${token}`, ...(opts.json ? { "Content-Type": "application/json" } : {}), ...(opts.body ? { "Content-Type": "image/jpeg", "Content-Length": String(opts.body.byteLength) } : {}) },
    body: opts.json ? JSON.stringify(opts.json) : opts.body,
  }), await makeEnv());

async function neuesGeraet(name: string): Promise<{ token: string; id: string }> {
  const r = await admin("/admin/geraete", { name });
  expect(r.status).toBe(200);
  const token = (await r.text()).match(/user-select:all">([0-9a-f]{64})</)![1]!;
  const id = (await (await db()).prepare("SELECT id FROM devices WHERE name = ?1").bind(name).first<{ id: string }>())!.id;
  return { token, id };
}
async function neuesEvent(name: string, geraetId: string, tag = "2027-02-06", buchung = ""): Promise<string> {
  const r = await admin("/admin/events", { name, tag, geraet: geraetId, buchung });
  expect(r.status).toBe(303);
  return r.headers.get("Location")!.split("/")[3]!.split("?")[0]!;
}
/** Ganzes Foto hochladen → Gäste-Token. */
async function ladeFoto(token: string, eventId: string | null = null, ohneRahmenZu?: string) {
  // ohneRahmenZu = Gäste-Token der Postkarte → dieses Bild ist das «Foto ohne Rahmen» derselben Aufnahme
  const gast = randomBytes(18).toString("base64url");
  const web = jpeg(3000), thumb = jpeg(400);
  const hash = ohneRahmenZu ? sha(`${ohneRahmenZu}:foto`) : sha(gast);
  const a = await geraet(token, "/uploads", { json: { event_id: eventId, ...(ohneRahmenZu ? { art: "foto" } : {}), client_photo_id: randomBytes(9).toString("base64url"), token_hash: hash, taken_at: new Date().toISOString(), web: { bytes: web.byteLength, sha256: sha(web) }, thumb: { bytes: thumb.byteLength, sha256: sha(thumb) } } });
  expect(a.status).toBe(201);
  const { photo_id } = (await a.json()) as { photo_id: string };
  expect((await geraet(token, `/uploads/${photo_id}/web`, { method: "PUT", body: web })).status).toBe(200);
  const fertig = (await (await geraet(token, `/uploads/${photo_id}/thumb`, { method: "PUT", body: thumb })).json()) as { fertig: boolean };
  expect(fertig.fertig).toBe(true);
  return { gast, photo_id, web, thumb };
}

let box: { token: string; id: string };
let eventId: string;
beforeAll(async () => {
  box = await neuesGeraet("Testbox Phase 5");
});

describe("Geräte und Rechte", () => {
  it("Token wird nur als Hash gespeichert; ohne/falsches Token 401; Mitarbeiter sieht keine Geräte", async () => {
    const n = await (await db()).prepare("SELECT COUNT(*) AS n FROM device_tokens WHERE token_hash = ?1").bind(sha(box.token)).first<{ n: number }>();
    expect(n?.n).toBe(1);
    expect((await handle(new Request(`${BASE}/api/device/v1/config`), await makeEnv())).status).toBe(401);
    expect((await geraet("f".repeat(64), "/config")).status).toBe(401);
    expect((await admin("/admin/geraete", undefined, "mitarbeiter@example.ch")).status).toBe(403);
    expect((await admin("/admin/events", undefined, "mitarbeiter@example.ch")).status).toBe(403);
  });
  it("Konfiguration ohne aktives Event; Upload wird abgelehnt", async () => {
    const c = (await (await geraet(box.token, "/config")).json()) as { event: unknown; bild: { lange_seite_px: number } };
    expect(c.event).toBeNull();
    expect(c.bild.lange_seite_px).toBe(2400);
    const r = await geraet(box.token, "/uploads", { json: { client_photo_id: "abcdefgh1", token_hash: sha("x"), web: { bytes: 10, sha256: sha("a") }, thumb: { bytes: 10, sha256: sha("b") } } });
    expect(r.status).toBe(409);
  });
  it("Event aktivieren; ein weiteres aktivieren schliesst das bisherige derselben Fotobox ab (nie zwei aktive)", async () => {
    eventId = await neuesEvent("Testevent A", box.id);
    expect((await admin(`/admin/events/${eventId}/aktivieren`, {})).status).toBe(303);
    const zweites = await neuesEvent("Testevent B", box.id);
    expect((await admin(`/admin/events/${zweites}/aktivieren`, {})).status).toBe(303);
    const status = async (id: string) => (await (await db()).prepare("SELECT status FROM events WHERE id = ?1").bind(id).first<{ status: string }>())?.status;
    expect([await status(eventId), await status(zweites)]).toEqual(["closed", "active"]);
    expect(((await (await geraet(box.token, "/config")).json()) as { event: { id: string } }).event.id).toBe(zweites);
    // zurück auf A (für die folgenden Tests)
    expect((await admin(`/admin/events/${eventId}/aktivieren`, {})).status).toBe(303);
    expect([await status(eventId), await status(zweites)]).toEqual(["active", "closed"]);
  });
});

describe("Upload", () => {
  it("vollständiger Upload: Speicher belegt, Zähler, Gäste-Link zeigt das Foto", async () => {
    const vorher = await (await db()).prepare("SELECT used_bytes FROM storage_budget").first<{ used_bytes: number }>();
    const { gast, web, thumb, photo_id } = await ladeFoto(box.token);
    const nachher = await (await db()).prepare("SELECT used_bytes, reserved_bytes FROM storage_budget").first<{ used_bytes: number; reserved_bytes: number }>();
    expect(nachher!.used_bytes - vorher!.used_bytes).toBe(web.byteLength + thumb.byteLength);
    const obj = await (await fotos()).get(`events/${eventId}/${photo_id}-web.jpg`);
    expect(new Uint8Array(await obj!.arrayBuffer())).toEqual(web);
    const seite = await handle(new Request(`${BASE}/f/${gast}`), await makeEnv());
    expect(seite.status).toBe(200);
    expect(seite.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(await seite.text()).toContain(`/f/${gast}/bild`);
    const bild = await handle(new Request(`${BASE}/f/${gast}/bild?download`), await makeEnv());
    expect(bild.headers.get("Content-Disposition")).toContain("attachment");
    expect(new Uint8Array(await bild.arrayBuffer())).toEqual(web);
  });

  it("unbekannter oder noch nicht hochgeladener Link: «noch unterwegs», verrät nichts", async () => {
    for (const t of ["kurz", randomBytes(18).toString("base64url")]) {
      const r = await handle(new Request(`${BASE}/f/${t}`), await makeEnv());
      expect(r.status).toBe(200);
      expect(await r.text()).toContain("noch unterwegs");
    }
  });

  it("gleiche Anmeldung erneut → fertig, kein Doppel; anderer Inhalt → 409", async () => {
    const gast = randomBytes(18).toString("base64url");
    const web = jpeg(500), thumb = jpeg(100);
    const anm = { client_photo_id: "wiederholung-1", token_hash: sha(gast), web: { bytes: web.byteLength, sha256: sha(web) }, thumb: { bytes: thumb.byteLength, sha256: sha(thumb) } };
    const a = (await (await geraet(box.token, "/uploads", { json: anm })).json()) as { photo_id: string };
    await geraet(box.token, `/uploads/${a.photo_id}/web`, { method: "PUT", body: web });
    // Abbruch nach «web» → erneute Anmeldung nennt nur die fehlende Variante
    const b = (await (await geraet(box.token, "/uploads", { json: anm })).json()) as { photo_id: string; fehlend: string[] };
    expect(b).toMatchObject({ photo_id: a.photo_id, fehlend: ["thumb"] });
    await geraet(box.token, `/uploads/${a.photo_id}/thumb`, { method: "PUT", body: thumb });
    const c = await geraet(box.token, "/uploads", { json: anm });
    expect(c.status).toBe(200);
    expect(((await c.json()) as { fertig: boolean }).fertig).toBe(true);
    expect((await geraet(box.token, "/uploads", { json: { ...anm, web: { ...anm.web, sha256: sha("anders") } } })).status).toBe(409);
    const n = await (await db()).prepare("SELECT COUNT(*) AS n FROM photos WHERE client_photo_id = 'wiederholung-1'").first<{ n: number }>();
    expect(n?.n).toBe(1);
  });

  it("falsche Grösse, falsche Prüfsumme, kein JPEG → abgelehnt, nichts gespeichert", async () => {
    const web = jpeg(800), thumb = jpeg(100);
    const a = (await (await geraet(box.token, "/uploads", { json: { client_photo_id: "pruefung-0001", token_hash: sha(randomBytes(8)), web: { bytes: web.byteLength, sha256: sha(web) }, thumb: { bytes: thumb.byteLength, sha256: sha(thumb) } } })).json()) as { photo_id: string };
    expect((await geraet(box.token, `/uploads/${a.photo_id}/web`, { method: "PUT", body: jpeg(10) })).status).toBe(400);
    const gefaelscht = new Uint8Array(web); gefaelscht[100] ^= 1;
    expect((await geraet(box.token, `/uploads/${a.photo_id}/web`, { method: "PUT", body: gefaelscht })).status).toBe(400);
    const png = new Uint8Array(100).fill(1);
    const p = (await (await geraet(box.token, "/uploads", { json: { client_photo_id: "pruefung-0002", token_hash: sha(randomBytes(8)), web: { bytes: 100, sha256: sha(png) }, thumb: { bytes: thumb.byteLength, sha256: sha(thumb) } } })).json()) as { photo_id: string };
    expect((await geraet(box.token, `/uploads/${p.photo_id}/web`, { method: "PUT", body: png })).status).toBe(415);
    expect(await (await fotos()).head(`events/${eventId}/${a.photo_id}-web.jpg`)).toBeNull();
  });

  it("anderes Gerät kann weder hochladen noch fremde Fotos ändern", async () => {
    const fremd = await neuesGeraet("Fremde Box");
    const web = jpeg(300), thumb = jpeg(50);
    const a = (await (await geraet(box.token, "/uploads", { json: { client_photo_id: "fremd-0001", token_hash: sha(randomBytes(8)), web: { bytes: web.byteLength, sha256: sha(web) }, thumb: { bytes: thumb.byteLength, sha256: sha(thumb) } } })).json()) as { photo_id: string };
    expect((await geraet(fremd.token, `/uploads/${a.photo_id}/web`, { method: "PUT", body: web })).status).toBe(404);
    expect((await geraet(fremd.token, "/uploads", { json: { event_id: eventId, client_photo_id: "fremd-0002", token_hash: sha(randomBytes(8)), web: { bytes: 10, sha256: sha("a") }, thumb: { bytes: 10, sha256: sha("b") } } })).status).toBe(409);
  });

  it("Speichergrenze erreicht → 507, Fotobox behält das Foto", async () => {
    const d = await db();
    await d.prepare("UPDATE storage_budget SET used_bytes = 7200000000").run();
    const r = await geraet(box.token, "/uploads", { json: { client_photo_id: "voll-00001", token_hash: sha(randomBytes(8)), web: { bytes: 1000, sha256: sha("a") }, thumb: { bytes: 100, sha256: sha("b") } } });
    expect(r.status).toBe(507);
    await d.prepare("UPDATE storage_budget SET used_bytes = (SELECT COALESCE(SUM(web_bytes + thumb_bytes), 0) FROM photos WHERE status = 'ready')").run();
  });

  it("Heartbeat speichert Version und Warteschlange; Admin zeigt sie", async () => {
    expect((await geraet(box.token, "/heartbeat", { json: { version: "2026.11-test", warteschlange: 3, zaehler: { fotos: 12 } } })).status).toBe(200);
    const t = await (await admin("/admin/geraete")).text();
    expect(t).toContain("2026.11-test");
    expect(t).toContain("Warteschlange: 3");
  });
});

describe("Veranstalter, Archivieren, Aufbewahrung", () => {
  it("Veranstalter sieht Fotos seines Events im Kundenkonto, andere Kunden nicht", async () => {
    const d = await db();
    const ich = randomBytes(16).toString("hex"), andere = randomBytes(16).toString("hex"), buchung = randomBytes(16).toString("hex");
    await d.batch([
      d.prepare("INSERT INTO customers (id, email, name) VALUES (?1, ?2, 'Veranstalterin'), (?3, ?4, 'Andere')").bind(ich, `v.${ich}@example.ch`, andere, `a.${andere}@example.ch`),
      d.prepare(`INSERT INTO bookings (id, number, status, customer_id, contact_name, contact_phone, contact_email, package_slug, event_day, start_day, end_day, delivery, total_rappen, terms_version)
                 VALUES (?1, ?2, 'confirmed', ?3, 'Veranstalterin', '+41 79 000 00 00', 'v@example.ch', 'premium', '2027-03-20', '2027-03-20', '2027-03-20', 0, 45000, 'T')`).bind(buchung, `FK-T5-${ich.slice(0, 6)}`, ich),
    ]);
    const box2 = await neuesGeraet("Box Veranstalter");
    const ev = await neuesEvent("Hochzeit Test", box2.id, "2027-03-20", buchung);
    await admin(`/admin/events/${ev}/aktivieren`, {});
    const { photo_id, thumb } = await ladeFoto(box2.token);
    const sitzung = async (kunde: string) => { const t = randomBytes(32).toString("hex"); await d.prepare("INSERT INTO sessions (session_hash, customer_id, expires_at) VALUES (?1, ?2, '2099-01-01T00:00:00Z')").bind(sha(t), kunde).run(); return `fk_sitzung=${t}`; };
    const meine = await sitzung(ich), fremde = await sitzung(andere);
    const liste = (await (await handle(new Request(`${BASE}/api/konto/buchungen`, { headers: { Cookie: meine } }), await makeEnv())).json()) as { buchungen: { galerie: { fotos: string[] } | null }[] };
    expect(liste.buchungen[0]!.galerie!.fotos).toEqual([photo_id]);
    const bild = await handle(new Request(`${BASE}/api/konto/foto/${photo_id}/thumb`, { headers: { Cookie: meine } }), await makeEnv());
    expect(new Uint8Array(await bild.arrayBuffer())).toEqual(thumb);
    expect((await handle(new Request(`${BASE}/api/konto/foto/${photo_id}/thumb`, { headers: { Cookie: fremde } }), await makeEnv())).status).toBe(404);
    expect((await handle(new Request(`${BASE}/api/konto/foto/${photo_id}/thumb`), await makeEnv())).status).toBe(401);
  });

  it("Fotobox erhält Auftragsnummer; Postkarte und Foto ohne Rahmen für Gast und Veranstalter", async () => {
    const d = await db();
    const ich = randomBytes(16).toString("hex"), buchung = randomBytes(16).toString("hex"), nummer = `FK-T6-${ich.slice(0, 6)}`;
    await d.batch([
      d.prepare("INSERT INTO customers (id, email, name) VALUES (?1, ?2, 'Veranstalter')").bind(ich, `w.${ich}@example.ch`),
      d.prepare(`INSERT INTO bookings (id, number, status, customer_id, contact_name, contact_phone, contact_email, package_slug, event_day, start_day, end_day, delivery, total_rappen, terms_version)
                 VALUES (?1, ?2, 'confirmed', ?3, 'Veranstalter', '+41 79 000 00 00', 'w@example.ch', 'premium', '2027-04-10', '2027-04-10', '2027-04-10', 0, 45000, 'T')`).bind(buchung, nummer, ich),
    ]);
    const box3 = await neuesGeraet("Box Auftrag");
    const ev = await neuesEvent("Geburtstag Mia", box3.id, "2027-04-10", buchung);
    await admin(`/admin/events/${ev}/aktivieren`, {});
    const k = (await (await geraet(box3.token, "/config")).json()) as { event: { id: string; name: string; auftragsnummer: string | null } };
    expect(k.event).toMatchObject({ id: ev, name: "Geburtstag Mia", auftragsnummer: nummer });

    const karte = await ladeFoto(box3.token, ev);
    const gastSeite = async () => (await handle(new Request(`${BASE}/f/${karte.gast}`), await makeEnv())).text();
    expect(await gastSeite()).not.toContain("Ohne Rahmen");                 // vor dem zweiten Upload nur die Postkarte
    const ohne = await ladeFoto(box3.token, ev, karte.gast);
    expect(await gastSeite()).toContain("Ohne Rahmen");
    const roh = await handle(new Request(`${BASE}/f/${karte.gast}/foto`), await makeEnv());
    expect(new Uint8Array(await roh.arrayBuffer())).toEqual(ohne.web);
    // Der Hash des «ohne Rahmen»-Bildes öffnet keine eigene Gäste-Seite
    expect(await (await handle(new Request(`${BASE}/f/${ohne.gast}`), await makeEnv())).text()).toContain("noch unterwegs");
    expect((await d.prepare("SELECT art FROM photos WHERE id = ?1").bind(ohne.photo_id).first<{ art: string }>())?.art).toBe("foto");

    const t = randomBytes(32).toString("hex");
    await d.prepare("INSERT INTO sessions (session_hash, customer_id, expires_at) VALUES (?1, ?2, '2099-01-01T00:00:00Z')").bind(sha(t), ich).run();
    const liste = (await (await handle(new Request(`${BASE}/api/konto/buchungen`, { headers: { Cookie: `fk_sitzung=${t}` } }), await makeEnv())).json()) as { buchungen: { galerie: { fotos: string[]; ohne_rahmen: string[] } | null }[] };
    expect(liste.buchungen[0]!.galerie).toMatchObject({ fotos: [karte.photo_id], ohne_rahmen: [ohne.photo_id] });
    expect((await geraet(box3.token, "/uploads", { json: { art: "roh", client_photo_id: "art-falsch-1", token_hash: sha("x"), web: { bytes: 10, sha256: sha("a") }, thumb: { bytes: 10, sha256: sha("b") } } })).status).toBe(400);
  });

  it("Archivieren löscht alle Fotos (Speicher, Link → 410), widerrufenes Token → 401", async () => {
    const { gast, photo_id } = await ladeFoto(box.token);
    const belegt = (await (await db()).prepare("SELECT used_bytes FROM storage_budget").first<{ used_bytes: number }>())!.used_bytes;
    expect((await admin(`/admin/events/${eventId}/archivieren`, {})).status).toBe(303);
    expect(await (await fotos()).head(`events/${eventId}/${photo_id}-web.jpg`)).toBeNull();
    expect((await handle(new Request(`${BASE}/f/${gast}`), await makeEnv())).status).toBe(410);
    const danach = (await (await db()).prepare("SELECT used_bytes FROM storage_budget").first<{ used_bytes: number }>())!.used_bytes;
    expect(danach).toBeLessThan(belegt);
    expect((await admin(`/admin/geraete/${box.id}/widerrufen`, {})).status).toBe(303);
    expect((await geraet(box.token, "/config")).status).toBe(401);
  });

  it("täglicher Cron löscht Fotos nach Ablauf der Aufbewahrung", async () => {
    const box3 = await neuesGeraet("Box Aufbewahrung");
    const ev = await neuesEvent("Kurzes Event", box3.id, "2027-04-10");
    await admin(`/admin/events/${ev}/aktivieren`, {});
    const { gast, photo_id } = await ladeFoto(box3.token);
    const env = await makeEnv();
    await wartung(env, new Date("2027-04-20T04:00:00Z")); // noch innerhalb 30 Tage → dieses Foto bleibt
    expect(await (await fotos()).head(`events/${ev}/${photo_id}-thumb.jpg`)).not.toBeNull();
    const r = await wartung(env, new Date("2027-05-11T04:00:00Z"));
    expect(r.abgelaufen).toBeGreaterThanOrEqual(1);
    expect(await (await fotos()).head(`events/${ev}/${photo_id}-thumb.jpg`)).toBeNull();
    expect((await handle(new Request(`${BASE}/f/${gast}`), await makeEnv())).status).toBe(410);
  });
});

describe("Fotokarte: Kunde gestaltet, Fotobox übernimmt per Knopfdruck", () => {
  const d = () => db();
  /** Kunde + bestätigte Buchung + Event (wie nach «Bestätigen») → Cookie, Buchungsnummer, Event-ID */
  async function kundeMitEvent(tag: string, geraetId: string) {
    const c = await d();
    const kunde = randomBytes(16).toString("hex"), buchung = randomBytes(16).toString("hex"), nummer = `FK-K-${kunde.slice(0, 8)}`;
    const ev = randomBytes(16).toString("hex");
    await c.batch([
      c.prepare("INSERT INTO customers (id, email, name) VALUES (?1, ?2, 'Karte Kunde')").bind(kunde, `k.${kunde}@example.ch`),
      c.prepare(`INSERT INTO bookings (id, number, status, customer_id, contact_name, contact_phone, contact_email, package_slug, event_day, start_day, end_day, delivery, total_rappen, terms_version)
                 VALUES (?1, ?2, 'confirmed', ?3, 'Karte Kunde', '+41 79 000 00 00', 'k@example.ch', 'premium', ?4, ?4, ?4, 0, 45000, 'T')`).bind(buchung, nummer, kunde, tag),
      c.prepare("INSERT INTO events (id, booking_id, device_id, name, event_day, retention_until, karte_zeile1) VALUES (?1, ?2, ?3, 'Karte Kunde', ?4, ?4, 'Karte Kunde')").bind(ev, buchung, geraetId, tag),
    ]);
    const t = randomBytes(32).toString("hex");
    await c.prepare("INSERT INTO sessions (session_hash, customer_id, expires_at) VALUES (?1, ?2, '2099-01-01T00:00:00Z')").bind(sha(t), kunde).run();
    return { cookie: `fk_sitzung=${t}`, nummer, ev };
  }
  const konto = async (cookie: string) => (await (await handle(new Request(`${BASE}/api/konto/buchungen`, { headers: { Cookie: cookie } }), await makeEnv())).json()) as { buchungen: { karte: Record<string, unknown> | null }[] };
  const speichere = async (cookie: string, body: Record<string, unknown>) => handle(new Request(`${BASE}/api/konto/karte`, {
    method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", Origin: BASE, Cookie: cookie } }), await makeEnv());
  const KARTE = { anlass: "hochzeit", zeile1: "Lea & Noah", zeile2: "", zeile2_aus: false, rahmen: "bluetenranke", thema: "elegant" };

  it("Kunde sieht Standard, speichert gültige Karte; falsche Werte, fremde Buchung und Frist werden abgelehnt", async () => {
    const box4 = await neuesGeraet("Box Karte");
    const k = await kundeMitEvent("2027-06-14", box4.id);
    const vorher = (await konto(k.cookie)).buchungen[0]!.karte!;
    expect(vorher).toMatchObject({ zeile1: "Karte Kunde", zeile2: "14. Juni 2027", rahmen: "klassisch", aenderbar: true, aenderbar_bis: "2027-06-12" });
    expect((await speichere(k.cookie, { buchung: k.nummer, ...KARTE })).status).toBe(200);
    expect((await konto(k.cookie)).buchungen[0]!.karte).toMatchObject({ anlass_titel: "Hochzeit", zeile1: "Lea & Noah", rahmen: "bluetenranke", geaendert_von: "kunde" });
    expect((await speichere(k.cookie, { buchung: k.nummer, ...KARTE, rahmen: "gibtsnicht" })).status).toBe(400);
    expect((await speichere(k.cookie, { buchung: k.nummer, ...KARTE, zeile1: "" })).status).toBe(400);
    const fremd = await kundeMitEvent("2027-06-15", box4.id);
    expect((await speichere(fremd.cookie, { buchung: k.nummer, ...KARTE })).status).toBe(404);
    expect((await speichere("fk_sitzung=" + "0".repeat(64), { buchung: k.nummer, ...KARTE })).status).toBe(401);
    // Frist: Event morgen → nicht mehr änderbar (2 Tage vorher)
    const knapp = await kundeMitEvent(plusTageTest(1), box4.id);
    expect((await konto(knapp.cookie)).buchungen[0]!.karte).toMatchObject({ aenderbar: false });
    expect((await speichere(knapp.cookie, { buchung: knapp.nummer, ...KARTE })).status).toBe(409);
    // Inhaber darf jederzeit
    expect((await admin(`/admin/events/${knapp.ev}/karte`, { anlass: "party", zeile1: "Firmenfest", zeile2: "", rahmen: "konfetti", thema: "minimal" })).status).toBe(303);
    expect((await konto(knapp.cookie)).buchungen[0]!.karte).toMatchObject({ zeile1: "Firmenfest", rahmen: "konfetti", geaendert_von: "inhaber" });
    expect(await (await admin(`/admin/events/${knapp.ev}`)).text()).toContain("Fotokarte");
  });

  it("Fotobox holt kommende Events mit Karte und startet eines (vorheriges wird abgeschlossen)", async () => {
    const box5 = await neuesGeraet("Box Start");
    const a = await kundeMitEvent("2027-07-01", box5.id);
    const b = await kundeMitEvent("2027-07-08", box5.id);
    await speichere(a.cookie, { buchung: a.nummer, ...KARTE });
    const liste = (await (await geraet(box5.token, "/events")).json()) as { events: { id: string; auftragsnummer: string; karte: { zeile1: string; version: number } }[] };
    expect(liste.events.map((e) => e.id)).toEqual([a.ev, b.ev]);
    expect(liste.events[0]).toMatchObject({ auftragsnummer: a.nummer, karte: { zeile1: "Lea & Noah", version: 1 } });
    expect((await geraet(box5.token, `/events/${a.ev}/start`, { json: {} })).status).toBe(200);
    expect((await geraet(box5.token, `/events/${b.ev}/start`, { json: {} })).status).toBe(200);
    const st = async (id: string) => (await (await d()).prepare("SELECT status FROM events WHERE id = ?1").bind(id).first<{ status: string }>())?.status;
    expect([await st(a.ev), await st(b.ev)]).toEqual(["closed", "active"]);
    // Kunde kann nach dem Start nicht mehr ändern
    expect((await speichere(b.cookie, { buchung: b.nummer, ...KARTE })).status).toBe(409);
    // fremde Fotobox: weder sehen noch starten
    const fremd = await neuesGeraet("Box Fremd Start");
    expect(((await (await geraet(fremd.token, "/events")).json()) as { events: unknown[] }).events).toEqual([]);
    expect((await geraet(fremd.token, `/events/${a.ev}/start`, { json: {} })).status).toBe(404);
  });
});

/** heute (Europe/Zurich) + n Tage */
function plusTageTest(n: number): string {
  const heute = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return new Date(Date.parse(`${heute}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

describe("Fotokarte und Logo schon in der Anfrage", () => {
  const LOGO = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAMgAAABkCAYAAADDhn8LAAAAZUlEQVR42u3BAQ0AAADCoPdPbQ8HFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA8GcAAcgAAUSbHTUAAAAASUVORK5CYII=", "base64");
  let ip = 0;
  async function anfrage(tag: string, karte?: Record<string, unknown>) {
    const r = await handle(new Request(`${BASE}/api/anfrage`, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: BASE, "CF-Connecting-IP": `10.77.0.${++ip}` },
      body: JSON.stringify({ wahl: { paket: "premium", event: tag, start: tag, ende: tag, lieferung: false, stornierbar: false },
        kontakt: { name: "Logo Kunde", firma: "Test AG", email: `logo.${Date.now()}.${ip}@example.ch`, telefon: "+41 79 111 11 11", agb: true }, karte }),
    }), await makeEnv());
    return { status: r.status, data: (await r.json()) as { nummer?: string; text?: string } };
  }
  const KARTE = { anlass: "firmenanlass", zeile1: "Firmenfest Test AG", zeile2: "", zeile2_aus: false, rahmen: "klassisch", thema: "minimal", logo_position: "oben_links", logo_modus: "logo_text" };
  const buchungVon = async (nummer: string) => (await db()).prepare("SELECT * FROM bookings WHERE number = ?1").bind(nummer).first<Record<string, unknown>>();

  it("Anfrage speichert Karte und Logo; Bestätigen übernimmt sie ins Event; Fotobox holt das Logo", async () => {
    const r = await anfrage("2027-08-20", { ...KARTE, logo: { daten: LOGO.toString("base64") } });
    expect(r.status, r.data.text).toBe(201);
    const b = (await buchungVon(r.data.nummer!))!;
    expect(b).toMatchObject({ anlass: "firmenanlass", karte_zeile1: "Firmenfest Test AG", rahmen: "klassisch", thema: "minimal", logo_position: "oben_links", logo_typ: "image/png", logo_bytes: LOGO.byteLength });
    expect(new Uint8Array(await (await (await fotos()).get(String(b.logo_key)))!.arrayBuffer())).toEqual(new Uint8Array(LOGO));
    expect(await (await admin(`/admin/buchungen/${b.id}`)).text()).toContain("Fotokarte (aus der Anfrage)");
    expect((await admin(`/admin/buchungen/${b.id}/logo`)).status).toBe(200);

    const box6 = await neuesGeraet("Box Logo");
    expect((await handle(new Request(`${BASE}/api/admin/buchungen/${b.id}/bestaetigen`, { method: "POST", body: "{}", headers: { "Content-Type": "application/json", Origin: BASE, "Cf-Access-Jwt-Assertion": await jwt({ email: "inhaber@example.ch" }) } }), await makeEnv())).status).toBe(200);
    const ev = (await (await db()).prepare("SELECT * FROM events WHERE booking_id = ?1").bind(b.id).first<Record<string, unknown>>())!;
    expect(ev).toMatchObject({ anlass: "firmenanlass", karte_zeile1: "Firmenfest Test AG", thema: "minimal", logo_position: "oben_links", karte_geaendert_von: "kunde" });
    await (await db()).prepare("UPDATE events SET device_id = ?2 WHERE id = ?1").bind(ev.id, box6.id).run();
    const liste = (await (await geraet(box6.token, "/events")).json()) as { events: { id: string; karte: { logo: { position: string; sha256: string } | null } }[] };
    expect(liste.events[0]!.karte.logo).toMatchObject({ position: "oben_links", sha256: sha(LOGO) });
    const l = await geraet(box6.token, `/events/${ev.id}/logo`);
    expect(l.headers.get("Content-Type")).toBe("image/png");
    expect(new Uint8Array(await l.arrayBuffer())).toEqual(new Uint8Array(LOGO));
    const fremd = await neuesGeraet("Box Logo fremd");
    expect((await geraet(fremd.token, `/events/${ev.id}/logo`)).status).toBe(404);

    // Storno → nächtliche Wartung löscht das Logo und gibt den Speicher frei
    const vorher = (await (await db()).prepare("SELECT used_bytes FROM storage_budget").first<{ used_bytes: number }>())!.used_bytes;
    expect((await admin(`/admin/buchungen/${b.id}/stornieren`, {})).status).toBe(303);
    await wartung(await makeEnv());
    expect((await buchungVon(r.data.nummer!))?.logo_key).toBeNull();
    expect(await (await fotos()).head(String(b.logo_key))).toBeNull();
    expect((await (await db()).prepare("SELECT used_bytes FROM storage_budget").first<{ used_bytes: number }>())!.used_bytes).toBe(vorher - LOGO.byteLength);
  });

  it("Pflichtfelder, falsches Logo und zu grosses Logo werden abgelehnt; nur Logo ohne Text ist erlaubt", async () => {
    expect((await anfrage("2027-08-23", { ...KARTE, anlass: "" })).status).toBe(400);
    expect((await anfrage("2027-08-23", { ...KARTE, zeile1: "" })).status).toBe(400);
    expect((await anfrage("2027-08-23", { ...KARTE, logo_position: "irgendwo" })).status).toBe(400);
    const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(200)]);
    expect((await anfrage("2027-08-23", { ...KARTE, logo: { daten: gif.toString("base64") } })).data.text).toContain("PNG oder JPG");
    const riesig = Buffer.concat([LOGO.subarray(0, 8), Buffer.alloc(2_100_000)]);
    expect((await anfrage("2027-08-23", { ...KARTE, logo: { daten: riesig.toString("base64") } })).status).toBe(400);
    const nurLogo = await anfrage("2027-08-24", { ...KARTE, zeile1: "", logo_modus: "nur_logo", logo: { daten: LOGO.toString("base64") } });
    expect(nurLogo.status).toBe(201);
    // Überschrift frei eingegeben (nicht nur aus der Vorschlagsliste)
    const frei = await anfrage("2027-08-26", { ...KARTE, anlass: "Sarahs 30. Geburtstag" });
    expect(frei.status).toBe(201);
    expect((await buchungVon(frei.data.nummer!))?.anlass).toBe("Sarahs 30. Geburtstag");
    expect((await anfrage("2027-08-26", { ...KARTE, anlass: "x".repeat(41) })).status).toBe(201);   // wird auf 40 Zeichen gekürzt
    // ältere Aufrufe ohne Karte: Standard (Name aus der Anfrage beim Bestätigen)
    expect((await anfrage("2027-08-25")).status).toBe(201);
  });
});
