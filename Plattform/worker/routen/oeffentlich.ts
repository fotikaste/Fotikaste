/** Öffentliche Routen: Richtpreis, Anfrage, Kundenportal. Alle mit Anfragebegrenzung, schreibende mit Herkunftsprüfung (zentral in index.ts). */
import type { Env } from "../env";
import { berechneAngebot, istFehler, leseWahl, stelleAnfrage, type Angebot, type Fehler } from "../lib/buchung";
import { fehler, json } from "../lib/http";
import { clientIp } from "../lib/id";
import { buchungenVon, fordereLink, kundenFoto, kundenLogo, loeseEin, meldeAb, SITZUNG_SEK, sitzungsCookie, speichereKundenkarte, verlangeKunde } from "../lib/kunde";
import { versendeAusstehende } from "../lib/mail";
import { begrenze } from "../lib/ratelimit";
import { menschGeprueft } from "../lib/turnstile";

const antwortFehler = (e: Fehler) => fehler(e.status, e.code, e.text);

async function body(request: Request, max = 10_000): Promise<Record<string, unknown> | null> {
  const text = await request.text();
  if (text.length > max) return null;
  try {
    const o = JSON.parse(text);
    return o && typeof o === "object" && !Array.isArray(o) ? o : null;
  } catch {
    return null;
  }
}

async function limit(env: Env, request: Request, name: string, max: number, fensterSek: number): Promise<Response | null> {
  const r = await begrenze(env, `${name}:${clientIp(request)}`, max, fensterSek);
  return r.erlaubt ? null : fehler(429, "zu_viele", "Zu viele Anfragen. Bitte später erneut versuchen.");
}

/** Für den Browser: nur der Richtpreis – nichts über Verfügbarkeit oder interne Hinweise. */
function richtpreis(a: Angebot) {
  return { paketName: a.paketName, positionen: a.positionen, total_rappen: a.total_rappen, preisFix: a.preisFix, km: a.km, ort: a.ort, stornoBis: a.stornoBis };
}

export async function oeffentlicheRoute(request: Request, env: Env, pfad: string): Promise<Response | null> {
  const m = request.method;
  const origin = new URL(request.url).origin;

  // Richtpreis für das Anfrageformular (rechnet nur, schreibt nichts, verrät keine Verfügbarkeit)
  if (pfad === "/api/buchung/angebot" && m === "POST") {
    const zu = await limit(env, request, "angebot", 120, 3600);
    if (zu) return zu;
    const wahl = leseWahl(await body(request));
    if (istFehler(wahl)) return antwortFehler(wahl);
    const a = await berechneAngebot(env, wahl);
    return istFehler(a) ? antwortFehler(a) : json(richtpreis(a));
  }

  if (pfad === "/api/anfrage" && m === "POST") {
    const zu = await limit(env, request, "anfrage", 10, 3600);
    if (zu) return zu;
    const b = await body(request, 3_000_000);   // Logo als Base64 (höchstens 2 MB)
    if (!b) return fehler(413, "zu_gross", "Die Anfrage ist zu gross – bitte ein kleineres Logo wählen (höchstens 2 MB).");
    if (!(await menschGeprueft(request, env, b?.turnstile))) return fehler(403, "turnstile", "Die Sicherheitsprüfung ist fehlgeschlagen. Bitte erneut versuchen.");
    const r = await stelleAnfrage(env, b?.wahl, b?.kontakt, origin, new Date(), b?.karte);
    if (istFehler(r)) return antwortFehler(r);
    await versendeAusstehende(env);
    return json({ nummer: r.nummer }, 201);
  }
  if (pfad === "/api/konto/link" && m === "POST") {
    const b = await body(request);
    const email = typeof b?.email === "string" ? b.email.trim().toLowerCase().slice(0, 254) : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return fehler(400, "email", "Bitte eine gültige E-Mail-Adresse angeben.");
    const proIp = await limit(env, request, "link", 20, 3600);
    if (proIp) return proIp;
    if (!(await menschGeprueft(request, env, b?.turnstile))) return fehler(403, "turnstile", "Die Sicherheitsprüfung ist fehlgeschlagen. Bitte erneut versuchen.");
    // pro Adresse höchstens 5 Links pro Stunde (gegen Mail-Flut); Antwort bleibt gleich
    if ((await begrenze(env, `link-mail:${email}`, 5, 3600)).erlaubt) {
      await fordereLink(env, email, origin);
      await versendeAusstehende(env);
    }
    return json({ ok: true, text: "Falls zu dieser Adresse eine Buchung besteht, haben wir Ihnen einen Anmeldelink geschickt." });
  }

  if (pfad === "/api/konto/anmelden" && m === "POST") {
    const zu = await limit(env, request, "anmelden", 30, 3600);
    if (zu) return zu;
    const b = await body(request);
    const sitzung = typeof b?.token === "string" ? await loeseEin(env, b.token) : null;
    if (!sitzung) return fehler(400, "link_ungueltig", "Dieser Link ist abgelaufen oder wurde schon verwendet. Bitte einen neuen anfordern.");
    const r = json({ ok: true });
    r.headers.append("Set-Cookie", sitzungsCookie(env, sitzung, SITZUNG_SEK));
    return r;
  }

  if (pfad === "/api/konto/buchungen" && m === "GET") {
    const k = await verlangeKunde(request, env);
    if (k instanceof Response) return k;
    return json(await buchungenVon(env, k.customerId));
  }

  const foto = pfad.match(/^\/api\/konto\/foto\/([0-9a-f]{32})\/(web|thumb)$/);
  if (foto && m === "GET") {
    const k = await verlangeKunde(request, env);
    if (k instanceof Response) return k;
    const r = await kundenFoto(env, k.customerId, foto[1]!, foto[2] as "web" | "thumb");
    return r ?? fehler(404, "nicht_gefunden", "Foto nicht gefunden.");
  }

  const logo = pfad.match(/^\/api\/konto\/logo\/(FK-[A-Za-z0-9-]{1,30})$/);
  if (logo && m === "GET") {
    const k = await verlangeKunde(request, env);
    if (k instanceof Response) return k;
    return (await kundenLogo(env, k.customerId, logo[1]!)) ?? fehler(404, "nicht_gefunden", "Kein Logo.");
  }

  if (pfad === "/api/konto/karte" && m === "POST") {
    const k = await verlangeKunde(request, env);
    if (k instanceof Response) return k;
    const b = await body(request);
    if (!b) return fehler(400, "json", "Ungültige Eingabe.");
    const r = await speichereKundenkarte(env, k.customerId, b);
    return "ok" in r ? json(r) : fehler(r.status, r.code, r.text);
  }

  if (pfad === "/api/konto/abmelden" && m === "POST") {
    const k = await verlangeKunde(request, env);
    if (!(k instanceof Response)) await meldeAb(env, k.sessionHash);
    const r = json({ ok: true });
    r.headers.append("Set-Cookie", sitzungsCookie(env, "", 0));
    return r;
  }

  return null;
}
