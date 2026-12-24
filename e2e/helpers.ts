import { expect, type Page } from "@playwright/test";

export const SHOTS = "e2e/screenshots";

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
  await page.evaluate(() => localStorage.removeItem("hrms-local-session"));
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
