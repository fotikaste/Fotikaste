/**
 * Fotokarte im Browser (Anfrage und Kundenkonto): Felder mit Erklärung, wo sie erscheinen, Vorschau von
 * Startbildschirm und gedrucktem Foto, Werte lesen.
 * Rahmen, Farben, Vorschläge und Logo-Positionen kommen aus der Fotobox-Software (src/data/karte-optionen.json);
 * die Vorschaubilder erzeugen tools/kartenvorschau.py (Fotos) und tools/startbildschirm.mjs (Startbildschirm).
 */
import optionen from "../data/karte-optionen.json";

export const KARTE = optionen;
export interface KarteWerte {
  anlass: string; zeile1: string; zeile2: string; zeile2_aus: boolean; rahmen: string; thema: string; logo_position: string; logo_modus: string;
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export const bildVon = (rahmen: string, thema: string) => `/karten/${optionen.rahmen.find((r) => r.id === rahmen)?.farbwahl ? `${rahmen}-${thema}` : rahmen}.jpg`;
export const startbildVon = (thema: string) => `/karten/start-${optionen.themen.some((t) => t.id === thema) ? thema : "elegant"}.jpg`;
export const titelVon = (liste: { id: string; titel: string }[], id: string) => liste.find((x) => x.id === id)?.titel ?? id;
/** Überschrift: ältere Einträge speichern die Kennung eines Vorschlags, neue den Text */
export const anlassText = (a: string) => optionen.anlaesse.find((x) => x.id === a)?.titel ?? a;
const opt = (liste: { id: string; titel: string }[], wahl: string) =>
  liste.map((x) => `<option value="${x.id}"${x.id === wahl ? " selected" : ""}>${esc(x.titel)}</option>`).join("");

/** Kleine Marken: wo erscheint diese Angabe? */
const WO = { start: "Startbildschirm", foto: "Jedes Foto" } as const;
const wo = (...orte: (keyof typeof WO)[]) => orte.map((o) => `<span class="inline-block text-[0.7rem] font-semibold uppercase tracking-wide border border-line bg-white px-1.5 py-0.5 ml-1 align-middle">${WO[o]}</span>`).join("");
const block = (titel: string, erklaerung: string, inhalt: string) =>
  `<fieldset class="grid gap-4 border border-line p-4 sm:p-5 bg-white/60"><legend class="font-semibold px-1">${titel}</legend><p class="text-sm text-muted -mt-2">${erklaerung}</p>${inhalt}</fieldset>`;

/** Logo-Lage in der Vorschau (ungefähr wie auf der Karte: im Foto, mit Abstand zum Rand) */
const LAGE: Record<string, string> = {
  oben_links: "top:12%;left:9%", oben_mitte: "top:12%;left:50%;transform:translateX(-50%)", oben_rechts: "top:12%;right:9%",
  unten_links: "bottom:24%;left:9%", unten_mitte: "bottom:24%;left:50%;transform:translateX(-50%)", unten_rechts: "bottom:24%;right:9%",
};

let zaehler = 0;
/**
 * HTML der Felder. logo: "hochladen" (Anfrage: Datei wählen), { url } (Kundenkonto: vorhandenes Logo), null (kein Logo).
 */
export function karteFelder(w: KarteWerte, o: { datum: string; logo: "hochladen" | { url: string } | null; pflicht?: boolean }): string {
  const liste = `anlass-vorschlaege-${++zaehler}`;
  const pflicht = o.pflicht ? " required" : "";
  const startbild = block("Startbildschirm der Fotobox",
    "Das sehen Ihre Gäste auf dem Bildschirm der Fotobox, bevor sie auf «Foto machen» tippen.",
    `<div class="grid sm:grid-cols-2 gap-4">
      <label class="block"><span class="feld-label block">Überschrift ${wo("start")}</span>
        <input class="feld" name="anlass" list="${liste}" maxlength="40" value="${esc(anlassText(w.anlass))}" placeholder="z. B. Hochzeit, Sarahs 30. Geburtstag"${pflicht}>
        <datalist id="${liste}">${optionen.anlaesse.map((a) => `<option value="${esc(a.titel)}"></option>`).join("")}</datalist>
        <span class="block text-xs text-muted mt-1">Klein oben auf dem Bildschirm. Wird nicht gedruckt.</span></label>
      <label class="block"><span class="feld-label block">Farben ${wo("start")}</span><select class="feld" name="thema">${opt(optionen.themen, w.thema)}</select>
        <span class="block text-xs text-muted mt-1">Farben und Schrift des Bildschirms – und der schlichten Rahmen auf den Fotos.</span></label>
    </div>
    <div class="grid gap-3 sm:grid-cols-2">
      ${optionen.themen.map((t) => `<label class="block border border-line p-1.5 cursor-pointer bg-white has-[:checked]:border-charcoal has-[:checked]:ring-2 has-[:checked]:ring-charcoal">
        <input type="radio" name="thema_bild" value="${t.id}" class="sr-only"${t.id === w.thema ? " checked" : ""}>
        <img src="${startbildVon(t.id)}" alt="Startbildschirm in der Farbe ${esc(t.titel)}" loading="lazy" width="640" height="360" class="w-full h-auto">
        <span class="block text-sm font-semibold mt-1">${esc(t.titel)}</span></label>`).join("")}
    </div>
    <p class="text-xs text-muted">Beispiele mit «Lea & Noah». Bei Ihnen steht Ihr eigener Text.</p>`);
  const texte = block("Text auf Bildschirm und Fotos",
    "Diese zwei Zeilen stehen gross auf dem Startbildschirm und unten auf jedem gedruckten Foto.",
    `<div class="grid sm:grid-cols-2 gap-4">
      <label class="block"><span class="feld-label block">Haupttext (gross) ${wo("start", "foto")}</span>
        <input class="feld" name="zeile1" maxlength="60" value="${esc(w.zeile1)}" placeholder="z. B. Lea & Noah oder Ihr Firmenname"${pflicht}></label>
      <label class="block"><span class="feld-label block">Zweite Zeile (klein) ${wo("start", "foto")}</span>
        <input class="feld" name="zeile2" maxlength="60" value="${esc(w.zeile2)}" placeholder="${esc(o.datum || "leer = Datum des Anlasses")}">
        <span class="block text-xs text-muted mt-1">Leer lassen = Datum des Anlasses.</span></label>
    </div>
    <label class="flex gap-2 items-center text-sm"><input type="checkbox" name="zeile2_aus"${w.zeile2_aus ? " checked" : ""}> Zweite Zeile nicht auf die Fotos drucken (bleibt auf dem Startbildschirm)</label>`);
  const rahmen = block("Rahmen der gedruckten Fotos",
    "Jedes Foto wird sofort als Postkarte (10 × 15 cm) gedruckt und kommt so auch in Ihre Online-Galerie.",
    `<div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">${optionen.rahmen.map((r) => `<label class="block border border-line p-2 cursor-pointer bg-white has-[:checked]:border-charcoal has-[:checked]:ring-2 has-[:checked]:ring-charcoal">
      <input type="radio" name="rahmen" value="${r.id}" class="sr-only"${r.id === w.rahmen ? " checked" : ""}>
      <img data-rahmen="${r.id}" src="${bildVon(r.id, w.thema)}" alt="" loading="lazy" width="300" height="200" class="w-full h-auto">
      <span class="block text-sm font-semibold mt-1">${esc(r.titel)}</span></label>`).join("")}</div>`);
  const logo = o.logo === null ? "" : block("Logo (optional)",
    "Zum Beispiel Ihr Firmenlogo. Es erscheint im Bild auf jedem gedruckten Foto, nicht auf dem Startbildschirm.",
    `${o.logo === "hochladen"
      ? `<label class="block"><span class="feld-label block">Logo-Datei ${wo("foto")}</span><input class="feld" type="file" name="logo" accept="image/png,image/jpeg"></label>
         <p class="text-xs text-muted">PNG oder JPG, höchstens 2 MB. Am schönsten: PNG mit durchsichtigem Hintergrund.</p>`
      : `<img src="${esc(o.logo.url)}" alt="Ihr Logo" class="max-h-20 w-auto self-start bg-[repeating-conic-gradient(#eee_0_25%,#fff_0_50%)] bg-[length:16px_16px] p-1 border border-line">`}
    <div class="grid sm:grid-cols-2 gap-4 karte-logo-wahl"${o.logo === "hochladen" ? " hidden" : ""}>
      <label class="block"><span class="feld-label block">Position im Foto</span><select class="feld" name="logo_position">${opt(optionen.logo_positionen, w.logo_position)}</select></label>
      <label class="block"><span class="feld-label block">Text auf den Fotos</span><select class="feld" name="logo_modus">${opt(optionen.logo_modi, w.logo_modus)}</select>
        <span class="block text-xs text-muted mt-1">«Nur Logo»: Auf den Fotos steht kein Text – der Startbildschirm zeigt ihn trotzdem.</span></label>
    </div>`);
  const vorschau = `<div class="border border-charcoal bg-white p-4 grid gap-4">
      <p class="font-semibold">Ihre Zusammenfassung</p>
      <div class="grid gap-4 sm:grid-cols-2">
        <figure><img class="karte-startbild w-full h-auto border border-line" alt="Startbildschirm in der gewählten Farbe (Beispieltext)" width="640" height="360">
          <figcaption class="text-sm mt-2"><span class="text-muted">Startbildschirm:</span><br><span class="karte-text-start font-semibold"></span></figcaption></figure>
        <figure><div class="relative"><img class="karte-gross w-full h-auto border border-line" alt="Gedrucktes Foto mit dem gewählten Rahmen (Beispieltext)" width="300" height="200">
          <img class="karte-logo absolute max-w-[22%] max-h-[20%] w-auto h-auto" alt="" hidden></div>
          <figcaption class="text-sm mt-2"><span class="text-muted">Auf jedem gedruckten Foto:</span><br><span class="karte-text font-semibold"></span></figcaption></figure>
      </div>
      <p class="text-xs text-muted">Die Bilder zeigen Beispieltext – Ihr Text steht jeweils darunter. Die Lage des Logos ist ungefähr.</p>
    </div>`;
  return startbild + texte + rahmen + logo + vorschau;
}

/** Vorschau verbinden; gibt Funktionen zum Lesen der Werte und des Logos zurück. */
export function karteVerbinden(f: HTMLElement, datum: () => string, logoUrl?: string) {
  const feld = (n: string) => f.querySelector<HTMLInputElement & HTMLSelectElement>(`[name="${n}"]`)!;
  const rahmen = () => f.querySelector<HTMLInputElement>('input[name="rahmen"]:checked')?.value ?? "klassisch";
  let logoDaten: { daten: string; url: string } | null = null;
  const logoBild = () => logoDaten?.url ?? logoUrl ?? "";
  const nurLogo = () => !!logoBild() && feld("logo_modus")?.value === "nur_logo";
  const aktualisieren = () => {
    const thema = feld("thema").value;
    f.querySelectorAll<HTMLInputElement>('input[name="thema_bild"]').forEach((r) => (r.checked = r.value === thema));
    f.querySelectorAll<HTMLImageElement>("img[data-rahmen]").forEach((i) => (i.src = bildVon(i.dataset.rahmen!, thema)));
    f.querySelector<HTMLImageElement>(".karte-gross")!.src = bildVon(rahmen(), thema);
    f.querySelector<HTMLImageElement>(".karte-startbild")!.src = startbildVon(thema);
    const z1 = feld("zeile1").value.trim() || "…";
    const z2 = feld("zeile2").value.trim() || datum() || "Datum des Anlasses";
    const ueber = feld("anlass").value.trim();
    f.querySelector(".karte-text-start")!.textContent = `${ueber ? `«${ueber}» · ` : ""}«${z1}» · «${z2}»`;
    f.querySelector(".karte-text")!.textContent = rahmen() === "nur_foto" || nurLogo() ? "Kein Text – nur Foto" + (logoBild() ? " mit Logo" : "")
      : `«${z1}»${feld("zeile2_aus").checked ? "" : ` · «${z2}»`}${logoBild() ? " · mit Logo" : ""}`;
    const l = f.querySelector<HTMLImageElement>(".karte-logo")!;
    l.hidden = !logoBild();
    if (logoBild()) { l.src = logoBild(); l.style.cssText = LAGE[feld("logo_position").value] ?? LAGE.unten_rechts!; }
    // Haupttext ist Pflicht (Startbildschirm), auch wenn auf den Fotos kein Text steht
  };
  let rahmenSelbst = false;
  f.addEventListener("change", async (e) => {
    const ziel = e.target as HTMLInputElement;
    if (ziel.name === "rahmen") rahmenSelbst = true;
    if (ziel.name === "thema_bild") feld("thema").value = ziel.value;
    if (ziel.name === "anlass" && !rahmenSelbst) {
      // Vorschlag gewählt (z. B. «Hochzeit») → passender Rahmen und Farben, solange der Kunde nichts selbst gewählt hat
      const a = optionen.anlaesse.find((x) => x.titel.toLowerCase() === ziel.value.trim().toLowerCase());
      if (a) { f.querySelector<HTMLInputElement>(`input[name="rahmen"][value="${a.rahmen}"]`)!.checked = true; feld("thema").value = a.thema; }
    }
    if (ziel.name === "logo") {
      const datei = ziel.files?.[0];
      logoDaten = null;
      ziel.setCustomValidity("");
      if (datei) {
        if (!["image/png", "image/jpeg"].includes(datei.type)) ziel.setCustomValidity("Bitte PNG oder JPG wählen.");
        else if (datei.size > optionen.logo_max_bytes) ziel.setCustomValidity("Höchstens 2 MB.");
        else {
          const url = await new Promise<string>((ok) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.readAsDataURL(datei); });
          logoDaten = { daten: url.slice(url.indexOf(",") + 1), url };
        }
        ziel.reportValidity();
      }
      f.querySelector<HTMLElement>(".karte-logo-wahl")!.hidden = !logoDaten;
    }
    aktualisieren();
  });
  f.addEventListener("input", aktualisieren);
  aktualisieren();
  return {
    aktualisieren,
    werte: (): KarteWerte => ({
      anlass: feld("anlass").value.trim(), zeile1: feld("zeile1").value, zeile2: feld("zeile2").value, zeile2_aus: feld("zeile2_aus").checked,
      rahmen: rahmen(), thema: feld("thema").value, logo_position: feld("logo_position")?.value ?? "unten_rechts", logo_modus: feld("logo_modus")?.value ?? "logo_text",
    }),
    logo: () => (logoDaten ? { daten: logoDaten.daten } : null),
  };
}
