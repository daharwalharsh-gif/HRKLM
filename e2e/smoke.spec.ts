/**
 * Visits every screen for each role and fails on runtime errors or error states.
 * Screenshots land in e2e/screenshots for visual review.
 */
import { expect, test } from "@playwright/test";
import { login, SHOTS, settle, watchErrors } from "./helpers";

const ADMIN_ROUTES = [
  "/", "/employees", "/employees/new", "/attendance", "/leave", "/shifts", "/payroll", "/performance", "/tasks", "/documents",
  "/expenses", "/assets", "/helpdesk", "/exit", "/reports", "/workflows", "/users", "/settings", "/audit", "/me/holidays",
];
const SELF_ROUTES = ["/", "/me/profile", "/me/attendance", "/me/leave", "/me/payslips", "/me/tasks", "/me/documents", "/me/expenses", "/me/tickets", "/me/performance", "/me/holidays", "/me/exit"];

test.beforeEach(async ({ page }) => {
  // fresh demo database for every test
  await page.goto("/login");
  await page.evaluate(async () => {
    localStorage.clear();
    await new Promise<void>((res) => {
      const r = indexedDB.deleteDatabase("klm-hrms-local");
      r.onsuccess = r.onerror = r.onblocked = () => res();
    });
  });
});

for (const [who, email, routes] of [
  ["director", "director@klm.demo", ADMIN_ROUTES],
  ["hr", "hr@klm.demo", ADMIN_ROUTES],
  ["employee", "employee@klm.demo", SELF_ROUTES],
] as const) {
  test(`every screen renders for ${who}`, async ({ page }) => {
    const errors = watchErrors(page);
    const overflows: string[] = [];
    await login(page, email);
    for (const r of routes) {
      await page.goto(r);
      await settle(page);
      await expect(page.locator("main")).toBeVisible();
      await page.waitForTimeout(1200); // let chart animations finish before the screenshot
      await expect(page.getByText(/Something went wrong|Unexpected Application Error/i)).toHaveCount(0);
      // Wide tables must scroll inside their card, never push the whole page sideways.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (overflow > 1) overflows.push(`${r}: ${overflow}px wider than the window`);
      await page.screenshot({ path: `${SHOTS}/${who}${r.replace(/\//g, "_") || "_home"}.png`, fullPage: true });
    }
    expect(errors, errors.join("\n")).toEqual([]);
    expect(overflows, overflows.join("\n")).toEqual([]);
  });
}
