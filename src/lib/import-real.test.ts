/**
 * Local-only check against the real employee master in data/ (git-ignored, contains PII).
 * Skipped automatically when the file is absent (CI, other machines). Prints aggregate counts only.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseWorkbook } from "./excel";
import { autoMap, mapRows } from "./import-map";

const FILE = "data/employee-master.xlsx";

describe.skipIf(!existsSync(FILE))("real employee master (local only)", () => {
  it("maps every row without blocking errors", () => {
    const sheet = parseWorkbook(readFileSync(FILE));
    const mapping = autoMap(sheet.headers);
    const records = mapRows(sheet.rows, mapping, { prefix: "EMP-", padding: 4 });
    const failed = records.filter((r) => r.errors.length);
    const warnKinds = new Map<string, number>();
    for (const r of records) for (const w of r.warnings) warnKinds.set(w.replace(/".*"/, '"…"'), (warnKinds.get(w.replace(/".*"/, '"…"')) ?? 0) + 1);
    const mapped = Object.entries(mapping).filter(([, f]) => f).map(([h, f]) => `${h.trim().replace(/\s+/g, " ")} → ${f}`);
    const unmapped = Object.entries(mapping).filter(([, f]) => !f).map(([h]) => h.trim().replace(/\s+/g, " "));
    console.info(
      JSON.stringify(
        {
          rows: records.length,
          withErrors: failed.length,
          errorKinds: [...new Set(failed.flatMap((r) => r.errors.map((e) => e.replace(/EMP-\d+/, "EMP-…"))))],
          warnings: Object.fromEntries(warnKinds),
          departments: [...new Set(records.map((r) => r.department))].length,
          designations: [...new Set(records.map((r) => r.designation))].length,
          salaryTypes: records.reduce<Record<string, number>>((a, r) => ((a[r.employee.salary_type!] = (a[r.employee.salary_type!] ?? 0) + 1), a), {}),
          withBank: records.filter((r) => r.financials.bank_account_number).length,
          withGross: records.filter((r) => r.salary.gross != null).length,
          mapped,
          unmapped,
        },
        null,
        1,
      ),
    );
    expect(records.length).toBeGreaterThan(100);
    expect(failed.length).toBe(0);
  });
});
