/**
 * Salary sheet payroll and bonus on the demo backend:
 *  1. Revising a salary changes its annual CTC live and in the salary structures list.
 *  2. A payroll run builds the salary sheet; a typed advance lowers that row's payable, is saved,
 *     and "How it's calculated" explains the row.
 *  3. The Bonus page lists the year with month days, and a typed month recalculates the bonus.
 */
import { expect, test, type Locator } from "@playwright/test";
import { login, resetDemo, settle, SHOTS, watchErrors } from "./helpers";

const money = async (l: Locator) => Number(((await l.textContent()) ?? "").replace(/[^\d.-]/g, ""));

test("salary sheet payroll, live CTC and bonus", async ({ page }) => {
  const errors = watchErrors(page);
  await resetDemo(page);
  await login(page, "director@klm.demo");

  /* ---------- 1. Revise salary: CTC follows the rate ---------- */
  await page.goto("/payroll");
  await page.getByRole("tab", { name: "Salary structures" }).click();
  await settle(page);
  await page.getByRole("button", { name: /^Revise$/ }).first().click();
  const dlg = page.getByRole("dialog");
  await expect(dlg.getByText("Revise salary")).toBeVisible();
  const who = ((await dlg.locator("[data-slot=dialog-description]").first().textContent()) ?? "").match(/EMP-\d+/)?.[0] ?? "";
  expect(who).not.toBe("");
  const ctc = dlg.locator("dl > div", { hasText: "Annual CTC" }).locator("dd");
  const before = await money(ctc);
  const rate = dlg.getByLabel(/^Salary rate/);
  const r0 = Number(await rate.inputValue());
  await rate.fill(String(r0 + 1000));
  await expect.poll(() => money(ctc)).toBeGreaterThan(before);
  const after = await money(ctc);
  await page.screenshot({ path: `${SHOTS}/payroll_revise_ctc.png` });
  await dlg.getByRole("button", { name: "Save salary" }).click();
  await expect(dlg).toBeHidden();
  await settle(page);
  const saved = page.getByRole("row", { name: new RegExp(who) });
  await expect(saved.getByText((r0 + 1000).toLocaleString("en-IN")).first()).toBeVisible();
  await expect(saved.getByText(`₹${(after / 100000).toFixed(2)}L`)).toBeVisible();

  /* ---------- 2. Payroll run → salary sheet ---------- */
  await page.getByRole("tab", { name: "Payroll runs" }).click();
  await page.getByRole("button", { name: /New payroll run/ }).first().click();
  const now = new Date();
  await page.getByLabel(/Payroll month/).fill(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`);
  await page.getByRole("button", { name: "Create run" }).click();
  await expect(page).toHaveURL(/\/payroll\/[^/]+$/);
  await page.getByRole("button", { name: /Lock attendance/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Lock attendance" }).click();
  await page.getByRole("button", { name: /Process payroll/ }).click();
  const processed = page.getByRole("dialog");
  await expect(processed.getByText("Payroll processed")).toBeVisible();
  await processed.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText(/Salary sheet ·/)).toBeVisible();
  await expect(page.getByRole("tab", { name: "Salary sheet" })).toHaveAttribute("data-state", "active");
  await settle(page);

  // The first row whose payable covers an advance of 500.
  const rows = page.locator("table tbody tr");
  await expect(rows.first()).toBeVisible();
  const n = await rows.count();
  let row: Locator | null = null;
  for (let i = 0; i < n && !row; i++) if ((await money(rows.nth(i).locator("td").nth(18))) > 1000) row = rows.nth(i);
  expect(row, "a row with a payable above 1000").not.toBeNull();
  const payable = row!.locator("td").nth(18);
  const p0 = await money(payable);
  await row!.getByLabel(/^Advance for/).fill("500");
  await expect.poll(() => money(payable)).toBe(p0 - 500);
  await page.screenshot({ path: `${SHOTS}/payroll_salary_sheet.png` });
  await page.getByRole("button", { name: /^Save \(1\)$/ }).click();
  await expect(page.getByText(/Salary sheet saved for 1 employee/)).toBeVisible();
  await settle(page);
  await expect.poll(() => money(payable)).toBe(p0 - 500);

  await row!.getByRole("button", { name: /How .* calculated/ }).click();
  const how = page.getByRole("dialog");
  await expect(how.getByText("How it's calculated")).toBeVisible();
  await expect(how.getByText("Salary payable", { exact: true })).toBeVisible();
  await expect(how.getByText(/÷ \d+ days/)).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/payroll_how.png` });
  await how.getByRole("button", { name: "Done" }).click();

  await page.getByRole("tab", { name: "How it's calculated" }).click();
  await expect(page.getByText("How salary is calculated")).toBeVisible();
  await page.getByRole("tab", { name: "Payslips" }).click();
  await expect(page.getByRole("button", { name: "Payslip actions" }).first()).toBeVisible();
  await page.getByRole("button", { name: "Payslip actions" }).first().click();
  await expect(page.getByRole("menuitem", { name: /Adjust/ })).toHaveCount(0); // sheet mode: edit on the salary sheet instead
  await page.keyboard.press("Escape");

  /* ---------- 3. Bonus ---------- */
  await page.goto("/bonus");
  await settle(page);
  await expect(page.getByText(/Bonus sheet · FY/)).toBeVisible();
  const brow = page.locator("table tbody tr").first();
  await expect(brow).toBeVisible();
  const total = brow.locator("td").nth(16); // Bonus salary
  const t0 = await money(total);
  const apr = brow.getByLabel(/^Apr \d{4} days for/);
  const d0 = Number(await apr.inputValue()) || 0;
  await apr.fill(String(d0 === 26 ? 20 : 26));
  await expect.poll(() => money(total)).not.toBe(t0);
  await page.screenshot({ path: `${SHOTS}/bonus_sheet.png` });
  await page.getByRole("button", { name: /^Save \(1\)$/ }).click();
  await expect(page.getByText(/Bonus saved for 1 employee/)).toBeVisible();
  await brow.getByRole("button", { name: /How .* bonus is calculated/ }).click();
  const bhow = page.getByRole("dialog");
  await expect(bhow.getByText("How the bonus is calculated")).toBeVisible();
  await expect(bhow.getByText("Typed / imported").first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/bonus_how.png` });
  await bhow.getByRole("button", { name: "Done" }).click();
  await page.getByRole("tab", { name: "How it's calculated" }).click();
  await expect(page.getByText("How bonus is calculated")).toBeVisible();

  expect(errors, errors.join("\n")).toEqual([]);
});
