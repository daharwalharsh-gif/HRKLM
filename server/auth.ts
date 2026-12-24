/** Passwords (scrypt), signed session cookies and a login rate limit. */
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const MIN_PASSWORD = 8;

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32, SCRYPT);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export function verifyPassword(stored: string, password: string): boolean {
  const [kind, saltHex, hashHex] = stored.split("$");
  if (kind !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length, SCRYPT);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function assertPassword(password: unknown): string {
  if (typeof password !== "string" || password.length < MIN_PASSWORD) throw Object.assign(new Error(`Password must be at least ${MIN_PASSWORD} characters.`), { status: 400 });
  if (password.length > 200) throw Object.assign(new Error("Password is too long."), { status: 400 });
  return password;
}

/* ------------------------------------------------------------------ */
/* session tokens: base64url(json).hmac                                */
/* ------------------------------------------------------------------ */

export interface TokenData {
  /** user id */
  u: string;
  /** credential token_version: bumping it signs every session of the user out */
  v: number;
  /** expiry, ms since epoch */
  e: number;
}

export const SESSION_COOKIE = "klm_session";
export const SESSION_TTL_MS = 3 * 24 * 60 * 60 * 1000;

const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64url");

export function signToken(secret: string, data: TokenData): string {
  const body = b64(JSON.stringify(data));
  const mac = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${mac}`;
}

export function readToken(secret: string, token: string | undefined): TokenData | null {
  if (!token) return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const expected = createHmac("sha256", secret).update(body).digest();
  const given = Buffer.from(mac, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as TokenData;
    if (typeof data.u !== "string" || typeof data.e !== "number" || data.e < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      /* ignore malformed */
    }
  }
  return out;
}

export function sessionCookie(token: string | null, secure: boolean): string {
  const attrs = ["Path=/", "HttpOnly", "SameSite=Lax"];
  if (secure) attrs.push("Secure");
  if (!token) return `${SESSION_COOKIE}=; Max-Age=0; ${attrs.join("; ")}`;
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}; ${attrs.join("; ")}`;
}

/* ------------------------------------------------------------------ */
/* login rate limit                                                    */
/* ------------------------------------------------------------------ */

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
const failures = new Map<string, { n: number; until: number }>();

export function loginBlocked(key: string): boolean {
  const f = failures.get(key);
  if (!f) return false;
  if (f.until < Date.now()) {
    failures.delete(key);
    return false;
  }
  return f.n >= MAX_FAILURES;
}

export function loginFailed(key: string) {
  const f = failures.get(key);
  if (!f || f.until < Date.now()) failures.set(key, { n: 1, until: Date.now() + WINDOW_MS });
  else f.n += 1;
  if (failures.size > 10_000) for (const [k, v] of failures) if (v.until < Date.now()) failures.delete(k);
}

export function loginSucceeded(key: string) {
  failures.delete(key);
}
