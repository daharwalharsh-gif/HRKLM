/**
 * KLM HRMS ← OnTime attendance sync. Runs on the office laptop from Windows Task Scheduler.
 *
 * 1. Fetch the nightly OnTime backup (.bak): the Google Drive file, downloaded only when it
 *    changed, or the newest .bak in a local folder (Google Drive for desktop).
 * 2. Restore it into the laptop's SQL Server as ONtime_Att (sqlcmd, Windows login).
 * 3. Read FinalDay_Attendance for the sync window and write the days to the HRMS as
 *    "biometric" attendance with the same service the Excel import uses. Days already in the
 *    HRMS from an Excel import, typed by HR or made by leave are kept; payroll-locked months
 *    are not touched (see src/lib/ontime.ts).
 *
 * node ontime-sync.mjs [--dry-run] [--force] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--config file]
 *   --dry-run  report what would be written, write nothing
 *   --force    sync even when no new backup came
 *
 * Config (default %LOCALAPPDATA%\KLM-OnTime\config.json):
 *   hrmsUrl, email, passwordDpapi (ConvertFrom-SecureString of the password, this Windows user),
 *   driveFileId or backupFolder, workDir, sqlcmd, sqlInstance, database, syncFrom
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { db, f } from "@/data";
import type { Attendance, Company, Employee } from "@/data/types";
import { formatEmployeeCode } from "@/lib/import-map";
import { decide, markFromOnTime, syncWindow, type HrmsDay, type OnTimeDay, type SyncDecision } from "@/lib/ontime";
import { markAttendance, type MarkRow } from "@/services/attendance";

const run = promisify(execFile);

interface Config {
  hrmsUrl: string;
  email: string;
  passwordDpapi: string;
  driveFileId?: string | null;
  backupFolder?: string | null;
  workDir: string;
  sqlcmd: string;
  sqlInstance: string;
  database: string;
  syncFrom?: string | null;
}

interface State {
  drive?: { lastModified: string | null; size: number };
  folder?: { file: string; mtimeMs: number };
  restored?: { backupFinish: string; at: string };
  pendingSync?: boolean;
  lastSync?: { at: string; from: string; to: string; summary: string };
}

/* ------------------------------------------------------------------ */
/* Arguments, config, state, log                                       */
/* ------------------------------------------------------------------ */

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const opt = (n: string) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] ?? null : null;
};

const configPath = opt("config") ?? path.join(process.env.LOCALAPPDATA ?? ".", "KLM-OnTime", "config.json");
let logFile: string | null = null;

function log(msg: string) {
  const line = `${new Date().toLocaleString("en-IN", { hour12: false })}  ${msg}`;
  console.log(line);
  if (logFile) fs.appendFileSync(logFile, line + "\r\n");
}

function loadConfig(): Config {
  if (!fs.existsSync(configPath)) throw new Error(`Config not found: ${configPath}`);
  const c = JSON.parse(fs.readFileSync(configPath, "utf8").replace(/^\uFEFF/, "")) as Config;
  for (const k of ["hrmsUrl", "email", "passwordDpapi", "workDir", "sqlcmd", "sqlInstance", "database"] as const) if (!c[k]) throw new Error(`Config is missing "${k}"`);
  if (!c.driveFileId && !c.backupFolder) throw new Error('Config needs "driveFileId" or "backupFolder"');
  return c;
}

const statePath = (c: Config) => path.join(c.workDir, "state.json");
const loadState = (c: Config): State => (fs.existsSync(statePath(c)) ? JSON.parse(fs.readFileSync(statePath(c), "utf8")) : {});
const saveState = (c: Config, s: State) => fs.writeFileSync(statePath(c), JSON.stringify(s, null, 2));

/* ------------------------------------------------------------------ */
/* Windows helpers                                                     */
/* ------------------------------------------------------------------ */

/** The HRMS password, kept encrypted for this Windows user (DPAPI). */
async function password(c: Config): Promise<string> {
  const ps = "$s = ConvertTo-SecureString $env:KLM_SECRET; [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))";
  const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { env: { ...process.env, KLM_SECRET: c.passwordDpapi }, windowsHide: true });
  const pw = stdout.replace(/\r?\n$/, "");
  if (!pw) throw new Error("Could not read the saved HRMS password");
  return pw;
}

/** Runs T-SQL with sqlcmd; rows come back as trimmed columns ("|"-separated, no header). */
async function sql(c: Config, query: string, database = "master"): Promise<string[][]> {
  const { stdout } = await run(c.sqlcmd, ["-S", c.sqlInstance, "-E", "-d", database, "-b", "-h", "-1", "-W", "-s", "|", "-w", "8000", "-Q", `SET NOCOUNT ON; ${query}`], {
    maxBuffer: 512 * 1024 * 1024,
    windowsHide: true,
  }).catch((e: { stdout?: string; stderr?: string; message: string }) => {
    throw new Error(`SQL Server: ${(e.stdout || e.stderr || e.message).trim().split(/\r?\n/).slice(-3).join(" ")}`);
  });
  return stdout
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => l.split("|").map((x) => x.trim()));
}

const sqlText = (s: string) => s.replace(/'/g, "''");
const sqlDate = (d: string) => d.replace(/-/g, ""); // YYYYMMDD: read the same whatever the server language

function freeBytes(dir: string) {
  const s = fs.statfsSync(dir);
  return s.bavail * s.bsize;
}
const gb = (n: number) => `${(n / 1024 ** 3).toFixed(2)} GB`;

/* ------------------------------------------------------------------ */
/* 1. Backup                                                           */
/* ------------------------------------------------------------------ */

const netFetch = globalThis.fetch.bind(globalThis);
const driveUrl = (id: string) => `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`;

/** A new backup file ready to restore, or null when it did not change since the last restore. */
async function fetchBackup(c: Config, st: State): Promise<{ file: string; temporary: boolean; mark: Partial<State> } | null> {
  const dest = path.join(c.workDir, "ONtime_Att_Backup.bak");
  if (c.backupFolder) {
    const baks = fs
      .readdirSync(c.backupFolder)
      .filter((n) => n.toLowerCase().endsWith(".bak"))
      .map((n) => ({ n, s: fs.statSync(path.join(c.backupFolder!, n)) }))
      .sort((a, b) => b.s.mtimeMs - a.s.mtimeMs);
    if (!baks.length) throw new Error(`No .bak file in ${c.backupFolder}`);
    const b = baks[0];
    if (st.folder?.file === b.n && st.folder.mtimeMs === b.s.mtimeMs) return null;
    // SQL Server cannot read a user's Drive folder: copy next to the database first.
    if (freeBytes(c.workDir) < b.s.size + 200 * 1024 ** 2) throw new Error(`Not enough disk space to copy the backup: need ${gb(b.s.size)}, free ${gb(freeBytes(c.workDir))}`);
    fs.copyFileSync(path.join(c.backupFolder, b.n), dest);
    return { file: dest, temporary: true, mark: { folder: { file: b.n, mtimeMs: b.s.mtimeMs } } };
  }

  const url = driveUrl(c.driveFileId!);
  const head = await netFetch(url, { headers: { range: "bytes=0-0" } });
  const type = head.headers.get("content-type") ?? "";
  await head.body?.cancel();
  if (!head.ok || type.includes("text/html")) throw new Error(`Google Drive did not give the backup (HTTP ${head.status}). Is the file shared with "Anyone with the link"?`);
  const size = Number((head.headers.get("content-range") ?? "").split("/")[1]) || 0;
  const lastModified = head.headers.get("last-modified");
  if (st.drive && st.drive.lastModified === lastModified && st.drive.size === size) return null;

  log(`New backup on Google Drive (${gb(size)}, modified ${lastModified ?? "?"}): downloading`);
  for (const old of [dest, dest + ".part"]) if (fs.existsSync(old)) fs.rmSync(old);
  const need = size + 200 * 1024 ** 2;
  if (freeBytes(c.workDir) < need) throw new Error(`Not enough disk space on ${path.parse(c.workDir).root} to download the backup: need ${gb(need)}, free ${gb(freeBytes(c.workDir))}`);
  const res = await netFetch(url);
  if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status})`);
  await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), fs.createWriteStream(dest + ".part"));
  const got = fs.statSync(dest + ".part").size;
  if (size && got !== size) throw new Error(`Download incomplete: ${got} of ${size} bytes`);
  fs.renameSync(dest + ".part", dest);
  return { file: dest, temporary: true, mark: { drive: { lastModified, size } } };
}

/** Restores the backup as the sync's copy of the OnTime database; returns the backup's finish time. */
async function restore(c: Config, file: string): Promise<string> {
  const f = sqlText(file);
  const sets = await sql(c, `RESTORE HEADERONLY FROM DISK = N'${f}'`);
  // Columns: … 5 Position … 9 DatabaseName … 18 BackupFinishDate. A file can hold several backups: use the newest.
  const last = sets.filter((r) => r.length > 18 && /^\d+$/.test(r[5])).sort((a, b) => Number(b[5]) - Number(a[5]))[0];
  if (!last) throw new Error("The backup file has no backup set");
  const files = await sql(c, `RESTORE FILELISTONLY FROM DISK = N'${f}' WITH FILE = ${last[5]}`);
  const dataName = files.find((r) => r[2] === "D")?.[0];
  const logName = files.find((r) => r[2] === "L")?.[0];
  if (!dataName || !logName) throw new Error("Cannot read the backup's file list");
  const dbName = c.database.replace(/]/g, "]]");
  const target = (ext: string) => sqlText(path.join(c.workDir, `${c.database}${ext}`));
  log(`Restoring backup of ${last[9]} taken ${last[18]}`);
  await sql(
    c,
    `IF DB_ID(N'${sqlText(c.database)}') IS NOT NULL ALTER DATABASE [${dbName}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
     RESTORE DATABASE [${dbName}] FROM DISK = N'${f}' WITH FILE = ${last[5]}, REPLACE,
       MOVE N'${sqlText(dataName)}' TO N'${target(".mdf")}', MOVE N'${sqlText(logName)}' TO N'${target("_log.ldf")}';
     ALTER DATABASE [${dbName}] SET MULTI_USER;`,
  );
  return last[18];
}

/* ------------------------------------------------------------------ */
/* 2. OnTime days                                                      */
/* ------------------------------------------------------------------ */

async function onTimeDays(c: Config, from: string, to: string): Promise<OnTimeDay[]> {
  const rows = await sql(
    c,
    `SELECT e.employee_code, CONVERT(char(10), a.Att_month, 120), a.work_status, a.I_Half, a.II_Half,
       CASE WHEN a.In_Time IS NULL OR CAST(a.In_Time AS time) = '00:00' THEN '' ELSE CONVERT(char(5), a.In_Time, 108) END,
       CASE WHEN a.Out_Time IS NULL OR CAST(a.Out_Time AS time) = '00:00' OR a.Out_Time = a.In_Time THEN '' ELSE CONVERT(char(5), a.Out_Time, 108) END
     FROM FinalDay_Attendance a JOIN employees e ON e.employee_id = a.Emp_id
     WHERE a.Att_month >= '${sqlDate(from)}' AND a.Att_month < DATEADD(day, 1, '${sqlDate(to)}')`,
    c.database,
  );
  return rows
    .filter((r) => r.length >= 7 && /^\d{4}-\d\d-\d\d$/.test(r[1]))
    .map((r) => ({ code: r[0], date: r[1], status: Number(r[2]), firstHalf: Number(r[3]), secondHalf: Number(r[4]), in: r[5] || null, out: r[6] || null }));
}

/* ------------------------------------------------------------------ */
/* 3. HRMS                                                             */
/* ------------------------------------------------------------------ */

/** The app's API client calls relative URLs with the browser's cookie: give it the server and a cookie jar. */
function connect(baseUrl: string) {
  let cookie = "";
  globalThis.fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === "string" && input.startsWith("/") ? new URL(input, baseUrl) : input;
    if (url === input) return netFetch(input, init);
    const headers = new Headers(init.headers);
    if (cookie) headers.set("cookie", cookie);
    const { credentials: _ignored, ...rest } = init;
    const res = await netFetch(url, { ...rest, headers });
    const set = res.headers.getSetCookie?.() ?? [];
    if (set.length) cookie = set.map((s) => s.split(";")[0]).filter((s) => !/=$/.test(s)).join("; ");
    return res;
  };
}

const pad = (n: number) => String(n).padStart(2, "0");
const hhmm = (iso: string | null) => {
  if (!iso) return null;
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

async function syncToHrms(c: Config, days: OnTimeDay[], from: string, to: string, dry: boolean) {
  connect(c.hrmsUrl);
  await db.auth.signIn(c.email, await password(c));
  const [companies, emps, locks, existing] = await Promise.all([
    db.list("companies"),
    db.list("employees"),
    db.list("payroll", { filters: [f.eq("attendance_locked", true)] }),
    db.list("attendance", { filters: [f.gte("date", from), f.lte("date", to)] }),
  ]);
  const company = companies.rows[0] as Company | undefined;
  if (!company) throw new Error("The HRMS account cannot see the company");

  const byCode = new Map<string, Employee>();
  for (const e of emps.rows) byCode.set(e.employee_code.toUpperCase(), e);
  const find = (raw: string) => byCode.get(formatEmployeeCode(raw, company.employee_code_prefix, company.employee_code_padding).toUpperCase()) ?? byCode.get(raw.toUpperCase());
  const locked = new Set(locks.rows.map((p) => p.month.slice(0, 7)));
  const have = new Map<string, Attendance>(existing.rows.map((a) => [`${a.employee_id}|${a.date}`, a]));
  const today = localToday();

  const count: Record<SyncDecision | "offDay" | "outsideService" | "notInHrms" | "future" | "lockedMonth", number> = {
    new: 0, update: 0, unchanged: 0, kept: 0, locked: 0, offDay: 0, outsideService: 0, notInHrms: 0, future: 0, lockedMonth: 0,
  };
  const unknown = new Set<string>();
  const write: MarkRow[] = [];
  for (const d of days) {
    const e = find(d.code);
    if (!e) {
      count.notInHrms++;
      unknown.add(d.code);
      continue;
    }
    if (d.date > today) { count.future++; continue; }
    if ((e.date_of_joining && d.date < e.date_of_joining) || (e.date_of_exit && d.date > e.date_of_exit)) { count.outsideService++; continue; }
    if (locked.has(d.date.slice(0, 7))) { count.lockedMonth++; continue; }
    const mark = markFromOnTime(d);
    if (!mark) { count.offDay++; continue; }
    const a = have.get(`${e.id}|${d.date}`);
    const hr: HrmsDay | undefined = a && { status: a.status, source: a.source, check_in: hhmm(a.check_in), check_out: hhmm(a.check_out), remarks: a.remarks, is_locked: a.is_locked };
    const what = decide(mark, hr);
    count[what]++;
    if (what === "new" || what === "update") write.push({ employee_id: e.id, date: d.date, ...mark });
  }
  if (write.length && !dry) await markAttendance(company, write, "biometric");
  const codes = [...unknown].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const summary =
    `${days.length} OnTime day(s), ${dry ? "would write" : "written"}: ${count.new} new, ${count.update} updated, ` +
    `unchanged ${count.unchanged}, kept (Excel/HR/leave) ${count.kept}, locked ${count.locked + count.lockedMonth}, ` +
    `week off/holiday ${count.offDay}, before joining/after exit ${count.outsideService}, future ${count.future}, ` +
    `not in HRMS ${count.notInHrms} (${codes.length} code(s)${codes.length ? ": " + codes.slice(0, 15).join(", ") + (codes.length > 15 ? " …" : "") : ""})`;
  await db.auth.signOut();
  return summary;
}

/* ------------------------------------------------------------------ */

async function main() {
  process.env.TZ = "Asia/Kolkata";
  const c = loadConfig();
  fs.mkdirSync(path.join(c.workDir, "logs"), { recursive: true });
  logFile = path.join(c.workDir, "logs", `ontime-sync-${new Date().toISOString().slice(0, 7)}.log`);
  const dry = flag("dry-run");
  const st = loadState(c);

  const got = await fetchBackup(c, st);
  if (got) {
    const finish = await restore(c, got.file);
    Object.assign(st, got.mark, { restored: { backupFinish: finish, at: new Date().toISOString() }, pendingSync: true });
    saveState(c, st);
    if (got.temporary) fs.rmSync(got.file, { force: true });
  } else if (!st.pendingSync && !flag("force") && !opt("from")) {
    log("No new OnTime backup yet");
    return;
  }
  if (!st.restored) throw new Error("No OnTime backup has been restored yet");

  const backupDate = st.restored.backupFinish.slice(0, 10);
  const w = syncWindow(backupDate, c.syncFrom ?? null);
  const from = opt("from") ?? w.from;
  const to = opt("to") ?? w.to;
  const days = await onTimeDays(c, from, to);
  const summary = await syncToHrms(c, days, from, to, dry);
  log(`${dry ? "[dry run] " : ""}${from} to ${to} (backup ${st.restored.backupFinish}): ${summary}`);
  if (!dry) {
    st.pendingSync = false;
    st.lastSync = { at: new Date().toISOString(), from, to, summary };
    saveState(c, st);
  }
}

main().catch((e: Error) => {
  log(`FAILED: ${e.message}`);
  process.exitCode = 1;
});
