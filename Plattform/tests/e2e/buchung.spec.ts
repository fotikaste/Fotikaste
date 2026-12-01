import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

// Läuft gegen die lokale Entwicklungsdatenbank (wrangler dev). Seit ADR-035 nur Anfragen: Datum zufällig, damit Wiederholungen nicht stören.
const plus = (tag: string, n: number) => new Date(Date.parse(`${tag}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const zufallsTag = () => plus(new Date().toISOString().slice(0, 10), 60 + Math.floor(Math.random() * 420));
async function axe(page: import("@playwright/test").Page) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes[0]?.target}`)).toEqual([]);
}
const keinUeberlauf = async (page: import("@playwright/test").Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test("Anfrage A–Z: Richtpreis vom Server, Kontakt, Eingang, Admin bestätigt", async ({ page }, info) => {
  const tag = zufallsTag();
  await page.goto(`/anfrage?datum=${tag}`);
  await expect(page.locator("#event")).toHaveValue(tag);
  await page.locator("#plz").fill("8500");
  // Amtliches Verzeichnis (Migration 0003): Sirnach → Frauenfeld, Paket Premium
  await expect(page.locator("#zf")).toContainText("Frauenfeld");
  await expect(page.locator("#zf")).toContainText("CHF 450.00");
  // Keine Aussage über die Verfügbarkeit
  await expect(page.locator("main")).not.toContainText(/frei|belegt|verfügbar/i);
  await keinUeberlauf(page);
  await axe(page);
  await page.screenshot({ path: `test-results/ansicht-${info.project.name}-anfrage.png`, fullPage: true });

  // Fotokarte (Pflicht): Anlass schlägt Rahmen vor, Logo als kleines PNG
  await page.getByRole("button", { name: "Anfrage senden" }).click();
  await expect(page.locator("#fotokarte input[name=anlass]")).toBeFocused();   // Browser verlangt die Überschrift
  await page.getByLabel(/^Überschrift/).fill("Firmenanlass");
  await page.getByLabel(/^Haupttext/).fill("Firmenfest Test AG");
  await expect(page.locator("#fotokarte .karte-text-start")).toContainText("«Firmenanlass» · «Firmenfest Test AG»");
  await page.getByRole("radio", { name: /Startbildschirm in der Farbe Winter/ }).check({ force: true });
  await expect(page.locator("#fotokarte select[name=thema]")).toHaveValue("winter");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAMgAAABkCAYAAADDhn8LAAAAZUlEQVR42u3BAQ0AAADCoPdPbQ8HFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA8GcAAcgAAUSbHTUAAAAASUVORK5CYII=", "base64");
  await page.getByLabel("Logo-Datei").setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: png });
  await page.getByLabel("Position im Foto").selectOption("oben_links");
  await expect(page.locator("#fotokarte .karte-text")).toContainText("Firmenfest Test AG");
  await expect(page.locator("#fotokarte .karte-logo")).toBeVisible();

  await page.getByLabel("Vor- und Nachname").fill("Test Person");
  await page.getByLabel("E-Mail").fill(`e2e.${Date.now()}@example.ch`);
  await page.getByLabel("Telefon").fill("+41 79 000 00 00");
  await page.getByLabel("Strasse und Nr. des Eventorts").fill("Testweg 1");
  // ohne AGB: Fehlermeldung vom Server
  await page.getByRole("button", { name: "Anfrage senden" }).click();
  await expect(page.getByRole("alert")).toContainText("AGB");
  await page.getByRole("checkbox", { name: /AGB/ }).check();
  await axe(page);
  await page.getByRole("button", { name: "Anfrage senden" }).click();
  await expect(page.locator("#fertig-titel")).toContainText(/Anfrage FK-\d{4}-\d{4} erhalten/);
  const nummer = (await page.locator("#fertig-titel").textContent())!.match(/FK-\d{4}-\d{4}/)![0];
  await page.screenshot({ path: `test-results/ansicht-${info.project.name}-anfrage-erhalten.png`, fullPage: true });

  // Admin: Anfrage finden, Termin prüfen, bestätigen
  await page.goto(`/admin/buchungen?q=${nummer}&zeit=alle`);
  await page.getByRole("link", { name: nummer }).click();
  await expect(page.getByRole("heading", { name: "Termin prüfen" })).toBeVisible();
  await expect(page.getByText("Frei – die Tage sind im Kalender nicht belegt.")).toBeVisible();
  // Fotokarte aus der Anfrage mit Logo ist im Admin sichtbar
  await expect(page.getByRole("heading", { name: "Fotokarte (aus der Anfrage)" })).toBeVisible();
  await expect(page.getByText("«Firmenfest Test AG»")).toBeVisible();
  await expect(page.getByRole("img", { name: "Logo des Kunden" })).toBeVisible();
  await page.screenshot({ path: `test-results/ansicht-${info.project.name}-admin-anfrage.png`, fullPage: true });
  await page.getByRole("button", { name: "Anfrage bestätigen" }).click();
  await expect(page.getByRole("status")).toContainText("bestätigt");
  await page.goto("/admin");
  await expect(page.getByText("zurückgehalten (Testmodus)").first()).toBeVisible();
});

test("Alte Adressen führen zur Anfrage; kein öffentlicher Kalender", async ({ page, request }) => {
  await page.goto("/verfuegbarkeit");
  await expect(page).toHaveURL(/\/anfrage$/);
  await page.goto("/buchen?datum=2027-05-05");
  await expect(page).toHaveURL(/\/anfrage/);
  expect((await request.get("/api/verfuegbarkeit?von=2027-05-01&bis=2027-05-31")).status()).toBe(404);
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Verfügbarkeit" })).toHaveCount(0);
});

test("Kundenkonto: laden, barrierefrei, kein Überlauf", async ({ page }, info) => {
  await page.goto("/konto");
  await page.getByLabel("E-Mail-Adresse Ihrer Buchung").fill("niemand@example.ch");
  await page.getByRole("button", { name: "Anmeldelink senden" }).click();
  await expect(page.getByRole("status")).toContainText("Falls zu dieser Adresse eine Buchung besteht");
  await keinUeberlauf(page);
  await axe(page);
  await page.screenshot({ path: `test-results/ansicht-${info.project.name}-konto.png`, fullPage: true });

  await page.goto("/konto/anmelden#" + "0".repeat(64));
  await page.getByRole("button", { name: "Jetzt anmelden" }).click();
  await expect(page.getByRole("alert")).toContainText("abgelaufen");
});
