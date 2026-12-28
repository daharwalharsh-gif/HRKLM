/**
 * End-to-end business flows on the demo backend:
 *  1. HR onboards an employee directly (Workflow 1) → profile, documents, salary, login.
 *  2. The new employee signs in, checks in (Workflow 2) and applies for leave (Workflow 3).
 *  3. HR approves the leave; balance/attendance/profile reflect it.
 *  4. Excel import of a synthetic employee master.
 */
import { expect, test } from "@playwright/test";
import * as XLSX from "xlsx";
import { login, logout, pick, resetDemo, settle, SHOTS, watchErrors } from "./helpers";

const NAME = "Test Onboard Kumar";
const LOGIN = "onboard.test@klm.demo";

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

test("direct onboarding → self-service → leave approval", async ({ page }) => {
  const errors = watchErrors(page);
  await resetDemo(page);

  /* ---------- 1. HR adds a new employee ---------- */
  await login(page, "hr@klm.demo");
  await page.goto("/employees");
  await page.getByRole("button", { name: /add new employee/i }).click();
  await expect(page).toHaveURL(/\/employees\/new$/);
  await expect(page.getByText("EMP-0039")).toBeVisible(); // ID preview

  // A. Personal
  await page.getByLabel("Full name").fill(NAME);
  await pick(page, "Gender", "Male");
  await page.getByLabel("Personal email").fill("onboard.personal@example.com");
  await page.getByLabel("Mobile number").fill("9876500001");
  await page.getByLabel("Current address").fill("12 Civil Lines, Meerut");
  await page.getByRole("button", { name: "Next" }).click();

  // B. Employment
  await pick(page, "Department", "Garments");
  await pick(page, "Designation", "Tailor");
  await page.getByLabel("Work email").fill(LOGIN);
  await page.getByRole("button", { name: "Next" }).click();

  // C. Salary – CTC split + live calculation
  await page.getByLabel("CTC (annual)").fill("240000");
  await page.getByRole("button", { name: /auto-calculate breakup/i }).click();
  await expect(page.getByLabel("Basic salary (+VDA)")).not.toHaveValue("");
  await page.getByLabel("Bank name").fill("State Bank of India");
  await page.getByLabel("Account number", { exact: true }).fill("12345678901");
  await page.getByLabel("IFSC code").fill("SBIN0001234");
  await page.screenshot({ path: `${SHOTS}/flow_form_salary.png`, fullPage: true });
  await page.getByRole("button", { name: "Next" }).click();

  // D. Documents – Aadhaar file
  await page.getByLabel("Aadhaar number").fill("123412341234");
  await page.locator("input[type=file]").first().setInputFiles({ name: "aadhaar.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n% test aadhaar\n") });
  await page.getByRole("button", { name: "Next" }).click();

  // E. Additional
  await page.getByLabel(/^Skills/).fill("Stitching, Overlock");
  await page.getByRole("button", { name: "Next" }).click();

  // F. Login & access (auto-create login is on by default)
  await expect(page.getByRole("switch").first()).toBeChecked();
  await page.getByLabel("Login email").fill(LOGIN);
  await expect(page.getByLabel("Temporary password")).toHaveValue("Welcome@123");
  await page.getByRole("button", { name: "Save employee" }).first().click();

  const done = page.getByRole("dialog");
  await expect(done.getByText("Employee onboarded successfully")).toBeVisible();
  await expect(done.getByText("EMP-0039")).toBeVisible();
  await expect(done.getByText("Login account generated")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/flow_onboarded.png` });
  await done.getByRole("button", { name: "View profile" }).click();

  // Profile is created and linked everywhere
  await expect(page.getByRole("heading", { name: NAME })).toBeVisible();
  await page.getByRole("tab", { name: "Documents" }).click();
  await expect(page.getByText("aadhaar.pdf")).toBeVisible();
  await page.getByRole("tab", { name: "Payroll & Payslips" }).click();
  await expect(page.getByText("Current salary structure")).toBeVisible();
  await page.getByRole("tab", { name: "Leave" }).click();
  await expect(page.getByText(/available of/).first()).toBeVisible(); // pro-rated balances allocated
  await page.getByRole("tab", { name: "Activity History" }).click();
  await expect(page.getByText("Employee created")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/flow_profile_activity.png`, fullPage: true });

  // Shows up in Employee Management
  await page.goto("/employees");
  await page.getByPlaceholder(/search by name/i).fill("Onboard");
  await expect(page.getByRole("row", { name: new RegExp(NAME) })).toBeVisible();

  /* ---------- 2. The employee signs in ---------- */
  await logout(page);
  await login(page, LOGIN, "Welcome@123");
  await expect(page.getByText(/My Space/i).first()).toBeVisible();
  await page.getByRole("button", { name: "Check in" }).click();
  await expect(page.getByText(/checked in/i).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Check out" })).toBeVisible();

  await page.goto("/me/leave");
  await settle(page);
  await page.getByRole("button", { name: /apply leave/i }).first().click();
  const dlg = page.getByRole("dialog");
  await pick(page, "Leave type", /Without Pay|LWP/i);
  // A week ahead, but inside this year: the profile's Leave tab lists the current year.
  const today = new Date();
  const from = new Date(today);
  from.setDate(from.getDate() + 7);
  if (from.getFullYear() !== today.getFullYear()) {
    from.setTime(today.getTime());
    if (today.getMonth() !== 11 || today.getDate() !== 31) from.setDate(from.getDate() + 1);
  }
  const to = new Date(from);
  to.setDate(to.getDate() + 2);
  if (to.getFullYear() !== from.getFullYear()) to.setTime(new Date(from.getFullYear(), 11, 31).getTime());
  await dlg.getByLabel(/^From\s*\*?$/).fill(iso(from));
  await dlg.getByLabel(/^To\s*\*?$/).fill(iso(to));
  await dlg.getByLabel("Reason").fill("Family function");
  await dlg.getByRole("button", { name: "Submit request" }).click();
  await expect(dlg).toBeHidden();
  await expect(page.getByText("Family function").first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/flow_my_leave.png`, fullPage: true });

  /* ---------- 3. HR approves ---------- */
  await logout(page);
  await login(page, "hr@klm.demo");
  await page.goto("/leave");
  await settle(page);
  const row = page.locator("li", { hasText: NAME });
  await row.getByRole("button", { name: /^Approve/ }).click();
  const confirm = page.getByRole("alertdialog");
  await confirm.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText(/Leave approved/i).first()).toBeVisible();

  await page.goto("/employees");
  await page.getByPlaceholder(/search by name/i).fill("Onboard");
  await page.getByRole("row", { name: new RegExp(NAME) }).getByText(NAME).click();
  await page.getByRole("tab", { name: "Leave" }).click();
  await expect(page.getByRole("cell", { name: /Approved/ }).first()).toBeVisible();

  expect(errors, errors.join("\n")).toEqual([]);
});

test("Excel import of an employee master", async ({ page }) => {
  const errors = watchErrors(page);
  await resetDemo(page);
  await login(page, "hr@klm.demo");

  // Synthetic file using the same headers as the real master (no real data).
  const rows = [
    { "Sr.no": 1, "Emp ID ": 501, "Employee Name ": "IMPORT ONE", "Father Name  / \nHusband Name": "SOME FATHER", "DOB ": "12/05/1990", "DOJ ": "01/04/2020", "Gender ": "F", "PHONE NO ": "9000000001", DEPARTMENT: "GARMENTS", DESIGNATION: "TAILOR", "SALARY TYPE": "PCS", "SALARY ": " ₹ 14,000.00 ", "BASIC +VDA RATE": "10,000", "SB Account No.": "1111222233", "IFSC CODE": "PUNB0123400", "Gratuity ": "Eligible" },
    { "Sr.no": 2, "Emp ID ": 502, "Employee Name ": "IMPORT TWO", "DOB ": "03/11/1985", "DOJ ": "15/06/2018", "Gender ": "M", "PHONE NO ": "9000000002", DEPARTMENT: "NEW DEPT", DESIGNATION: "NEW ROLE", "SALARY TYPE": "SALARY", "SALARY ": "22000" },
    { "Sr.no": 3, "Emp ID ": 503, "Employee Name ": "", "DOJ ": "bad" },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), "Sheet1");
  const buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;

  await page.goto("/employees");
  await page.getByRole("button", { name: /import excel/i }).click();
  const dlg = page.getByRole("dialog");
  await dlg.locator("input[type=file]").setInputFiles({ name: "master.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer });
  await expect(dlg.getByText(/master\.xlsx · 3 rows/)).toBeVisible();
  await dlg.getByRole("button", { name: /validate 3 rows/i }).click();
  await expect(dlg.getByText("Ready to import").locator("..")).toContainText("2");
  await expect(dlg.getByText("Employee name is missing")).toBeVisible();
  await dlg.getByRole("button", { name: /import 2 employees/i }).click();
  await expect(dlg.getByText("Import finished")).toBeVisible({ timeout: 30_000 });
  await expect(dlg.getByText(/2 created/)).toBeVisible();
  await expect(dlg.getByText(/Created masters/)).toContainText("New Dept");
  await dlg.getByRole("button", { name: "Close" }).first().click();

  await page.getByPlaceholder(/search by name/i).fill("Import One");
  await expect(page.getByText("501", { exact: true })).toBeVisible(); // Employee ID kept exactly as in the sheet
  expect(errors, errors.join("\n")).toEqual([]);
});

test("EL register: recalculate balances, encash excess EL", async ({ page }) => {
  const errors = watchErrors(page);
  await resetDemo(page);
  await login(page, "hr@klm.demo");
  await page.goto("/leave");
  await settle(page);

  await page.getByRole("tab", { name: /EL Register/ }).click();
  await settle(page);
  await expect(page.getByText(/Open(ing)? EL/i).first()).toBeVisible();
  await page.getByRole("button", { name: /Recalculate & sync/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: /Recalculate & sync/ }).click();
  await expect(page.getByText(/recalculat|synced|updated/i).first()).toBeVisible();
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/el_register.png`, fullPage: true });

  await page.getByRole("tab", { name: /EL Encashment/ }).click();
  await settle(page);
  await page.screenshot({ path: `${SHOTS}/el_encashment.png`, fullPage: true });
  const encash = page.getByRole("button", { name: /Encash & hold at 30/ });
  if (await encash.isEnabled()) {
    await encash.click();
    await page.getByRole("alertdialog").getByRole("button", { name: /Encash & hold at 30/ }).click();
    await expect(page.getByText(/encash/i).first()).toBeVisible();
  }

  // the employee sees the same EL figures on their profile
  await page.goto("/me/leave");
  await settle(page);
  await expect(page.getByText(/Earned leave/i).first()).toBeVisible();
  expect(errors, errors.join("\n")).toEqual([]);
});

test("attendance reports: daily and weekly", async ({ page }) => {
  const errors = watchErrors(page);
  await resetDemo(page);
  await login(page, "hr@klm.demo");
  await page.goto("/attendance");
  await settle(page);
  await page.getByRole("tab", { name: /Reports/ }).click();
  await expect(page.getByText(/Daily attendance report/)).toBeVisible();
  await expect(page.getByRole("cell", { name: "Total", exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: /Weekly report/ }).click();
  await page.getByRole("button", { name: "Previous week" }).click();
  await expect(page.getByText(/Weekly attendance report/)).toBeVisible();
  await expect(page.getByText("Attendance by day")).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: /^Export/ }).first().click();
  await page.getByRole("menuitem", { name: /Excel/ }).click();
  expect((await download).suggestedFilename()).toMatch(/^attendance-weekly-.*\.xlsx$/);
  await page.screenshot({ path: `${SHOTS}/attendance_weekly.png`, fullPage: true });
  expect(errors, errors.join("\n")).toEqual([]);
});
