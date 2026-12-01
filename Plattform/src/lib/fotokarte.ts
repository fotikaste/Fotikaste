/**
 * Fotokarte im Browser (Anfrage und Kundenkonto): Felder anzeigen, Vorschau aktualisieren, Werte lesen.
 * Rahmen, Farben, Anlässe und Logo-Positionen kommen aus der Fotobox-Software (src/data/karte-optionen.json).
 */
import optionen from "../data/karte-optionen.json";

export const KARTE = optionen;
export interface KarteWerte {
  anlass: string; zeile1: string; zeile2: string; zeile2_aus: boolean; rahmen: string; thema: string; logo_position: string; logo_modus: string;
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export const bildVon = (rahmen: string, thema: string) => `/karten/${optionen.rahmen.find((r) => r.id === rahmen)?.farbwahl ? `${rahmen}-${thema}` : rahmen}.jpg`;
export const titelVon = (liste: { id: string; titel: string }[], id: string) => liste.find((x) => x.id === id)?.titel ?? id;
const opt = (liste: { id: string; titel: string }[], wahl: string, leer?: string) =>
  (leer ? `<option value="">${leer}</option>` : "") + liste.map((x) => `<option value="${x.id}"${x.id === wahl ? " selected" : ""}>${esc(x.titel)}</option>`).join("");

/** Logo-Lage in der Vorschau (ungefähr wie auf der Karte: im Foto, mit Abstand zum Rand) */
const LAGE: Record<string, string> = {
  oben_links: "top:12%;left:9%", oben_mitte: "top:12%;left:50%;transform:translateX(-50%)", oben_rechts: "top:12%;right:9%",
  unten_links: "bottom:24%;left:9%", unten_mitte: "bottom:24%;left:50%;transform:translateX(-50%)", unten_rechts: "bottom:24%;right:9%",
};

/**
 * HTML der Felder. logo: "hochladen" (Anfrage: Datei wählen), "vorhanden" (Kundenkonto: Logo-URL), null (kein Logo).
 */
export function karteFelder(w: KarteWerte, o: { datum: string; logo: "hochladen" | { url: string } | null; pflicht?: boolean }): string {
  const logoTeil = o.logo === null ? "" : `
    <fieldset class="grid gap-3 border border-line p-4 bg-white">
      <legend class="feld-label px-1">Logo <span class="font-normal text-muted">(optional, z. B. Firmenlogo)</span></legend>
      ${o.logo === "hochladen"
        ? `<label class="block"><span class="feld-label block">Logo-Datei</span><input class="feld" type="file" name="logo" accept="image/png,image/jpeg"></label><p class="text-xs text-muted">PNG oder JPG, höchstens 2 MB. Am schönsten: PNG mit durchsichtigem Hintergrund.</p>`
        : `<img src="${esc(o.logo.url)}" alt="Ihr Logo" class="max-h-20 w-auto self-start bg-[repeating-conic-gradient(#eee_0_25%,#fff_0_50%)] bg-[length:16px_16px] p-1 border border-line">`}
      <div class="grid sm:grid-cols-2 gap-4 karte-logo-wahl"${o.logo === "hochladen" ? " hidden" : ""}>
        <label class="block"><span class="feld-label block">Position im Foto</span><select class="feld" name="logo_position">${opt(optionen.logo_positionen, w.logo_position)}</select></label>
        <label class="block"><span class="feld-label block">Text dazu</span><select class="feld" name="logo_modus">${opt(optionen.logo_modi, w.logo_modus)}</select></label>
      </div>
    </fieldset>`;
  return `
    <div class="grid sm:grid-cols-2 gap-4">
      <label class="block"><span class="feld-label block">Anlass</span><select class="feld" name="anlass"${o.pflicht ? " required" : ""}>${opt(optionen.anlaesse, w.anlass, "Bitte wählen")}</select></label>
      <label class="block"><span class="feld-label block">Farben <span class="font-normal text-muted">(für schlichte Rahmen)</span></span><select class="feld" name="thema">${opt(optionen.themen, w.thema)}</select></label>
      <label class="block"><span class="feld-label block">Zeile 1 <span class="font-normal text-muted">(z. B. eure Namen oder Firmenname)</span></span><input class="feld" name="zeile1" maxlength="60" value="${esc(w.zeile1)}"${o.pflicht ? " required" : ""}></label>
      <label class="block"><span class="feld-label block">Zeile 2 <span class="font-normal text-muted">(leer = Datum)</span></span><input class="feld" name="zeile2" maxlength="60" value="${esc(w.zeile2)}" placeholder="${esc(o.datum || "Datum des Anlasses")}"></label>
    </div>
    <label class="flex gap-2 items-center text-sm"><input type="checkbox" name="zeile2_aus"${w.zeile2_aus ? " checked" : ""}> Zeile 2 weglassen</label>
    <fieldset><legend class="feld-label">Rahmen</legend>
      <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">${optionen.rahmen.map((r) => `<label class="block border border-line p-2 cursor-pointer bg-white has-[:checked]:border-charcoal has-[:checked]:ring-2 has-[:checked]:ring-charcoal">
        <input type="radio" name="rahmen" value="${r.id}" class="sr-only"${r.id === w.rahmen ? " checked" : ""}>
        <img data-rahmen="${r.id}" src="${bildVon(r.id, w.thema)}" alt="" loading="lazy" width="300" height="200" class="w-full h-auto">
        <span class="block text-sm font-semibold mt-1">${esc(r.titel)}</span></label>`).join("")}</div>
    </fieldset>
    ${logoTeil}
    <div class="bg-white border border-line p-4 grid gap-3 sm:grid-cols-[minmax(0,18rem)_1fr] items-center">
      <div class="relative"><img class="karte-gross w-full h-auto border border-line" alt="Vorschau des gewählten Rahmens" width="300" height="200">
        <img class="karte-logo absolute max-w-[22%] max-h-[20%] w-auto h-auto" alt="" hidden></div>
      <div><p class="text-sm text-muted">Auf Ihrer Karte steht:</p><p class="karte-text font-semibold mt-1"></p>
        <p class="text-xs text-muted mt-2">Die Rahmenbilder zeigen Beispieltext; gedruckt wird Ihr Text. Die Logo-Lage ist ungefähr.</p></div>
    </div>`;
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
    f.querySelectorAll<HTMLImageElement>("img[data-rahmen]").forEach((i) => (i.src = bildVon(i.dataset.rahmen!, thema)));
    f.querySelector<HTMLImageElement>(".karte-gross")!.src = bildVon(rahmen(), thema);
    const z2 = feld("zeile2").value.trim() || datum() || "Datum des Anlasses";
    f.querySelector(".karte-text")!.textContent = rahmen() === "nur_foto" || nurLogo() ? "Kein Text – nur Foto" + (logoBild() ? " und Logo" : "")
      : `«${feld("zeile1").value.trim()}»${feld("zeile2_aus").checked ? "" : ` · «${z2}»`}`;
    const l = f.querySelector<HTMLImageElement>(".karte-logo")!;
    l.hidden = !logoBild();
    if (logoBild()) { l.src = logoBild(); l.style.cssText = LAGE[feld("logo_position").value] ?? LAGE.unten_rechts!; }
    // Zeile 1 ist nur Pflicht, wenn Text gedruckt wird
    feld("zeile1").required = feld("zeile1").hasAttribute("data-pflicht") && !(rahmen() === "nur_foto" || nurLogo());
  };
  if (feld("zeile1").required) feld("zeile1").setAttribute("data-pflicht", "");
  let rahmenSelbst = false;
  f.addEventListener("change", async (e) => {
    const ziel = e.target as HTMLInputElement;
    if (ziel.name === "rahmen") rahmenSelbst = true;
    if (ziel.name === "anlass" && !rahmenSelbst) {
      const a = optionen.anlaesse.find((x) => x.id === ziel.value);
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
      anlass: feld("anlass").value, zeile1: feld("zeile1").value, zeile2: feld("zeile2").value, zeile2_aus: feld("zeile2_aus").checked,
      rahmen: rahmen(), thema: feld("thema").value, logo_position: feld("logo_position")?.value ?? "unten_rechts", logo_modus: feld("logo_modus")?.value ?? "logo_text",
    }),
    logo: () => (logoDaten ? { daten: logoDaten.daten } : null),
  };
}
