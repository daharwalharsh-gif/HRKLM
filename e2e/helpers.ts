import { expect, type Page } from "@playwright/test";

/** Set by playwright.api.config.ts: the suite runs against the Node.js server + MariaDB instead of the browser demo. */
export const API_MODE = process.env.KLM_E2E_API === "1";

export const SHOTS = API_MODE ? "e2e/screenshots/api" : "e2e/screenshots";

/** Fresh sample company for the next test. */
export async function resetDemo(page: Page) {
  await page.goto("/login");
  if (API_MODE) {
    const r = await page.request.post("/api/__test/reset", { headers: { "x-klm-hrms": "1" } });
    expect(r.ok(), await r.text()).toBeTruthy();
    await page.context().clearCookies();
    await page.evaluate(() => localStorage.clear());
    return;
  }
  await page.evaluate(async () => {
    localStorage.clear();
    await new Promise<void>((res) => {
      const r = indexedDB.deleteDatabase("klm-hrms-local");
      r.onsuccess = r.onerror = r.onblocked = () => res();
    });
  });
}

/** Collect uncaught errors and console errors for the whole test. */
export function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror @ ${new URL(page.url()).pathname}: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const t = m.text();
    // Ignore favicon / network noise only; React warnings still fail the test.
    if (/favicon|Failed to load resource/.test(t)) return;
    errors.push(`console @ ${new URL(page.url()).pathname}: ${t.slice(0, 300)}`);
  });
  return errors;
}

export async function login(page: Page, email: string, password = "Demo@123") {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await page.waitForLoadState("networkidle");
}

export async function logout(page: Page) {
  if (API_MODE) await page.context().clearCookies();
  else await page.evaluate(() => localStorage.removeItem("hrms-local-session"));
}

/** Wait until no loading spinners remain. */
export async function settle(page: Page) {
  await page.waitForLoadState("networkidle");
  await expect(page.getByText(/^Loading/)).toHaveCount(0, { timeout: 20_000 });
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, (c) => "\\" + c);

/** Choose an option in a Radix select identified by its label (label text may end with a required "*"). */
export async function pick(page: Page, label: string, option: string | RegExp) {
  await page.getByRole("combobox", { name: new RegExp(`^${escapeRe(label)}\\s*\\*?$`) }).click();
  await page.getByRole("option", { name: option }).first().click();
}
