import { test } from "@playwright/test";
import { login, settle, SHOTS } from "./helpers";
test("dark + mobile", async ({ page }) => {
  await page.goto("/login");
  await page.evaluate(async () => { localStorage.clear(); await new Promise<void>((res) => { const r = indexedDB.deleteDatabase("klm-hrms-local"); r.onsuccess = r.onerror = r.onblocked = () => res(); }); localStorage.setItem("hrms-theme", "dark"); });
  await login(page, "hr@klm.demo");
  await page.goto("/"); await settle(page); await page.waitForTimeout(1500);
  await page.screenshot({ path: `${SHOTS}/dark_dashboard.png` });
  await page.goto("/employees/new"); await settle(page);
  await page.screenshot({ path: `${SHOTS}/dark_form.png` });
  await page.evaluate(() => localStorage.setItem("hrms-theme", "light"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/"); await settle(page); await page.waitForTimeout(1500);
  await page.screenshot({ path: `${SHOTS}/mobile_dashboard.png`, fullPage: false });
  await page.goto("/employees"); await settle(page);
  await page.screenshot({ path: `${SHOTS}/mobile_employees.png`, fullPage: false });
});
