/**
 * Geräte-API für die Fotobox: /api/device/v1/…  (Authorization: Bearer <Geräte-Token>)
 * Kein Cookie → keine CSRF-Gefahr; darum ist die Herkunftsprüfung für diese Pfade in index.ts ausgenommen.
 */
import type { Env } from "../env";
import { einstellungen } from "../lib/buchung";
import { leseAnmeldung, ladeHoch, meldeAn, verlangeGeraet } from "../lib/fotos";
import { fehler, json } from "../lib/http";
import { begrenze } from "../lib/ratelimit";
import { protokolliere } from "../lib/audit";
import { heuteZurich, plusTage } from "../lib/datum";
import { type EventKarteZeile, KARTE_SPALTEN, karteFertig, logoAntwort } from "../lib/karte";

const zahl = (s: Record<string, unknown>, k: string, std: number) => (typeof s[k] === "number" ? (s[k] as number) : std);

export async function geraeteRoute(request: Request, env: Env, pfad: string): Promise<Response | null> {
  if (!pfad.startsWith("/api/device/v1/")) return null;
  const g = await verlangeGeraet(request, env);
  if (g instanceof Response) return g;
  if (!(await begrenze(env, `geraet:${g.deviceId}`, 1200, 3600)).erlaubt) return fehler(429, "zu_viele", "Zu viele Anfragen.");
  const m = request.method;

  if (pfad === "/api/device/v1/config" && m === "GET") {
    const s = await einstellungen(env);
    // Mit Auftragsnummer der Buchung (z. B. FK-2026-0012): Die Fotobox benennt damit ihren Event-Ordner eindeutig.
    const ev = await env.DB.prepare(
      `SELECT e.id, e.name, e.event_day, e.retention_until, b.number AS auftragsnummer
       FROM events e LEFT JOIN bookings b ON b.id = e.booking_id WHERE e.device_id = ?1 AND e.status = 'active'`,
    ).bind(g.deviceId).first();
    return json({
      geraet: { id: g.deviceId, name: g.name },
      event: ev ?? null,
      bild: { lange_seite_px: zahl(s, "image_long_edge_px", 2400), jpeg_qualitaet: zahl(s, "image_jpeg_quality", 85), vorschau_px: 400 },
      grenzen: { web_bytes: zahl(s, "photo_max_bytes", 8_000_000), vorschau_bytes: zahl(s, "thumb_max_bytes", 400_000) },
      galerie_tage: zahl(s, "gallery_retention_days", 30),
      serverzeit: new Date().toISOString(),
    });
  }

  // Kommende Events dieser Fotobox mit fertiger Fotokarte – die Fotobox speichert die Liste (funktioniert am Anlass auch offline)
  if (pfad === "/api/device/v1/events" && m === "GET") {
    const r = await env.DB.prepare(
      `SELECT ${KARTE_SPALTEN}, b.number AS auftragsnummer FROM events e LEFT JOIN bookings b ON b.id = e.booking_id
       WHERE e.device_id = ?1 AND e.status != 'archived' AND e.event_day >= ?2 ORDER BY e.event_day, e.created_at LIMIT 30`,
    ).bind(g.deviceId, plusTage(heuteZurich(), -3)).all<EventKarteZeile & { auftragsnummer: string | null }>();
    return json({
      events: r.results.map((e) => ({ id: e.id, name: e.name, tag: e.event_day, status: e.status, auftragsnummer: e.auftragsnummer ?? "", karte: karteFertig(e) })),
      serverzeit: new Date().toISOString(),
    });
  }

  // Firmenlogo eines Events dieser Fotobox (die Fotobox speichert es für den Druck, auch offline)
  const logo = pfad.match(/^\/api\/device\/v1\/events\/([0-9a-f]{32})\/logo$/);
  if (logo && m === "GET") {
    const l = await env.DB.prepare(
      "SELECT b.logo_key FROM events e JOIN bookings b ON b.id = e.booking_id WHERE e.id = ?1 AND e.device_id = ?2 AND e.status != 'archived' AND b.logo_key IS NOT NULL",
    ).bind(logo[1], g.deviceId).first<{ logo_key: string }>();
    const r = l ? await logoAntwort(env, l.logo_key) : null;
    return r ?? fehler(404, "logo", "Kein Logo für dieses Event.");
  }

  // «Starten» am Pi: dieses Event wird aktiv, ein bisher aktives derselben Fotobox abgeschlossen (die Fotobox meldet nur, was sie tut)
  const start = pfad.match(/^\/api\/device\/v1\/events\/([0-9a-f]{32})\/start$/);
  if (start && m === "POST") {
    const ev = await env.DB.prepare("SELECT status FROM events WHERE id = ?1 AND device_id = ?2").bind(start[1], g.deviceId).first<{ status: string }>();
    if (!ev) return fehler(404, "event", "Dieses Event ist dieser Fotobox nicht zugewiesen.");
    if (ev.status === "archived") return fehler(410, "archiviert", "Dieses Event ist archiviert.");
    if (ev.status !== "active") {
      await env.DB.batch([
        env.DB.prepare("UPDATE events SET status = 'closed', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE device_id = ?1 AND status = 'active' AND id != ?2").bind(g.deviceId, start[1]),
        env.DB.prepare("UPDATE events SET status = 'active', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1 AND device_id = ?2 AND status IN ('planned', 'closed')").bind(start[1], g.deviceId),
      ]);
      await protokolliere(env, `geraet:${g.name}`, "event.active", start[1]);
    }
    return json({ ok: true, status: "active" });
  }

  if (pfad === "/api/device/v1/heartbeat" && m === "POST") {
    const b = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const version = typeof b?.version === "string" ? b.version.slice(0, 40) : null;
    const bericht = b ? JSON.stringify({ zaehler: b.zaehler ?? null, warteschlange: Number(b.warteschlange) || 0, fehler: typeof b.fehler === "string" ? b.fehler.slice(0, 300) : null }) : null;
    await env.DB.prepare("UPDATE devices SET software_version = ?2, last_report = ?3 WHERE id = ?1").bind(g.deviceId, version, bericht).run();
    return json({ ok: true, serverzeit: new Date().toISOString() });
  }

  if (pfad === "/api/device/v1/uploads" && m === "POST") {
    const s = await einstellungen(env);
    const a = leseAnmeldung(await request.json().catch(() => null), zahl(s, "photo_max_bytes", 8_000_000), zahl(s, "thumb_max_bytes", 400_000));
    if (typeof a === "string") return fehler(400, "anmeldung", a);
    const r = await meldeAn(env, g.deviceId, a);
    return "code" in r ? fehler(r.status, r.code, r.text) : json(r, r.fertig ? 200 : 201);
  }

  const put = pfad.match(/^\/api\/device\/v1\/uploads\/([0-9a-f]{32})\/(web|thumb)$/);
  if (put && m === "PUT") {
    const laenge = Number(request.headers.get("Content-Length"));
    if (!Number.isFinite(laenge) || laenge <= 0 || laenge > 8_000_000) return fehler(413, "zu_gross", "Datei fehlt oder ist zu gross.");
    const r = await ladeHoch(env, g.deviceId, put[1]!, put[2] as "web" | "thumb", await request.arrayBuffer());
    return "code" in r ? fehler(r.status, r.code, r.text) : json(r);
  }

  return fehler(404, "nicht_gefunden", "Diese Adresse gibt es nicht.");
}
