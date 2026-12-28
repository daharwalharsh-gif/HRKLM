import { expect, test, type Locator, type Page } from "@playwright/test";
import { login, resetDemo, settle, watchErrors } from "./helpers";

/**
 * Every list filter, page by page: "All …" shows the full list, no option shows more than the full
 * list, at least one option of a select matches something, searching nonsense empties the list,
 * date presets nest (today ⊆ 7 days ⊆ 30 days, this month ⊆ 3 months) and nothing logs an error.
 */

type PageSpec = { name: string; path: string; tab?: string; prep?: (page: Page) => Promise<void>; dataset?: boolean };

const PAGES: PageSpec[] = [
  { name: "employees", path: "/employees", prep: async (p) => p.getByRole("button", { name: /More filters/ }).click() },
  { name: "attendance records", path: "/attendance", tab: "Records" },
  { name: "leave requests", path: "/leave", tab: "All requests" },
  { name: "payroll history", path: "/payroll" },
  { name: "salary structures", path: "/payroll?tab=structures" },
  { name: "expenses", path: "/expenses", tab: "All claims" },
  { name: "tasks", path: "/tasks", prep: async (p) => p.getByRole("button", { name: "List view" }).click() },
  { name: "documents", path: "/documents" },
  { name: "assets", path: "/assets" },
  { name: "helpdesk", path: "/helpdesk" },
  { name: "exit", path: "/exit" },
  { name: "performance", path: "/performance" },
  { name: "audit log", path: "/audit" },
  { name: "users", path: "/users" },
  { name: "EL register", path: "/el-register", dataset: true },
  { name: "bonus", path: "/bonus", dataset: true },
];

const MAX_OPTIONS = 10;
/** Options of an open Radix select (not the native <select>s elsewhere on the page). */
const OPTION = "[data-slot=select-content] [role=option]";

/** Rows the list holds: the pager's total when there is one, else the table's body rows. */
async function count(box: Locator): Promise<number> {
  const page = box.page();
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(300);
  await expect(box.locator("[data-slot=skeleton]")).toHaveCount(0, { timeout: 15_000 });
  const showing = box.locator("p", { hasText: /^Showing\s/ });
  if (await showing.count()) {
    const m = ((await showing.first().textContent()) ?? "").match(/of\s*([\d,]+)/);
    if (m) return Number(m[1].replace(/,/g, ""));
  }
  const table = box.locator("table").first();
  return (await table.count()) ? table.locator("tbody tr").count() : 0;
}

async function optionsOf(page: Page, trigger: Locator): Promise<string[]> {
  await trigger.click();
  const list = page.locator(OPTION);
  await expect(list.first()).toBeVisible();
  const names = (await list.allTextContents()).map((t) => t.trim());
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  return names;
}

async function choose(page: Page, trigger: Locator, name: string) {
  await trigger.click();
  await page.locator(OPTION).getByText(name, { exact: true }).first().click();
  await expect(page.locator(OPTION)).toHaveCount(0);
}

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

test.describe("list filters", () => {
  test.beforeEach(async ({ page }) => {
    await resetDemo(page);
    await login(page, "director@klm.demo");
  });

  for (const spec of PAGES) {
    test(spec.name, async ({ page }) => {
      const errors = watchErrors(page);
      const notes: string[] = [];
      await page.goto(spec.path);
      await settle(page);
      if (spec.tab) await page.getByRole("tab", { name: spec.tab }).click();
      if (spec.prep) await spec.prep(page);
      await settle(page);

      const period = page.locator("main [data-slot=period-filter]").first();
      const hasPeriod = (await period.count()) > 0;
      const box = hasPeriod ? period.locator("xpath=ancestor::*[.//table][1]") : page.locator("main");
      const n0 = await count(box);
      notes.push(`${spec.name}: ${n0} row(s)`);

      // Search: nonsense empties the list, clearing restores it.
      const search = box.locator("input[placeholder]:not([type=date]):not([type=month])").first();
      if ((await search.count()) && /search|name|card/i.test((await search.getAttribute("placeholder")) ?? "")) {
        await search.fill("zzqx-no-such-row");
        await page.waitForTimeout(400);
        expect(await count(box), "nonsense search should match nothing").toBe(0);
        await search.fill("");
        await page.waitForTimeout(400);
        expect(await count(box), "clearing the search restores the list").toBe(n0);
      }

      // Every select filter (not the date one, not the pager).
      const triggers = box.locator("[data-slot=select-trigger]:not([aria-label='Rows per page'])");
      const total = await triggers.count();
      for (let i = 0; i < total; i++) {
        const trig = triggers.nth(i);
        if (!(await trig.isVisible()) || (await trig.locator("xpath=ancestor::*[@data-slot='period-filter'] | ancestor::table").count())) continue;
        const label = ((await trig.textContent()) ?? "").trim();
        const isAll = /^(All|Any|Every)/.test(label);
        if (!isAll && !spec.dataset) continue;
        const opts = await optionsOf(page, trig);
        const counts: Record<string, number> = {};
        for (const o of opts.slice(0, MAX_OPTIONS + 1)) {
          await choose(page, trig, o);
          counts[o] = await count(box);
          if (isAll) expect(counts[o], `${label} → ${o}`).toBeLessThanOrEqual(n0);
        }
        notes.push(`  ${label}: ${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(", ")}`);
        await choose(page, trig, isAll ? opts[0] : label);
        if (isAll) {
          expect(counts[opts[0]], `${label}: "${opts[0]}" shows everything`).toBe(n0);
          if (n0 > 0) expect(Object.entries(counts).filter(([k]) => k !== opts[0]).some(([, v]) => v > 0), `${label}: some option matches rows`).toBeTruthy();
        }
        expect(await count(box), `${label} reset`).toBe(n0);
      }

      // The date filter: every preset, presets nest, back to the start.
      if (hasPeriod) {
        const trig = period.locator("[data-slot=select-trigger]");
        const start = ((await trig.locator("[data-slot=select-value]").textContent()) ?? "").trim();
        const opts = await optionsOf(page, trig);
        const c: Record<string, number> = {};
        const now = new Date();
        for (const o of opts) {
          await choose(page, trig, o);
          if (o === "Pick a month") {
            await period.locator("input[type=month]").fill(iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)).slice(0, 7));
          }
          if (o === "Date range") {
            const inputs = period.locator("input[type=date]");
            await inputs.nth(0).fill(`${now.getFullYear()}-01-01`);
            await inputs.nth(1).fill(iso(now));
          }
          c[o] = await count(box);
        }
        notes.push(`  date: ${Object.entries(c).map(([k, v]) => `${k}=${v}`).join(", ")}`);
        const le = (a: string, b: string) => a in c && b in c && expect(c[a], `${a} ⊆ ${b}`).toBeLessThanOrEqual(c[b]);
        le("Today", "Last 7 days");
        le("Last 7 days", "Last 30 days");
        le("This month", "Last 3 months");
        le("Last month", "Last 3 months");
        le("Pick a month", "Last 3 months");
        if ("Pick a month" in c && "Last month" in c) expect(c["Pick a month"], "picking last month = Last month").toBe(c["Last month"]);
        if ("Any date" in c) for (const k of Object.keys(c)) expect(c[k], `${k} ≤ any date`).toBeLessThanOrEqual(c["Any date"]);
        await choose(page, trig, start);
        expect(await count(box), "date filter reset").toBe(n0);
      }

      console.log(notes.join("\n"));
      expect(errors, errors.join("\n")).toEqual([]);
    });
  }
});
