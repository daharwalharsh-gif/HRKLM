/**
 * Uploaded files (employee documents, receipts, photos) on the hosting disk, outside
 * the app folder so redeploys never touch them. Paths follow the app convention
 * {company_id}/{employee_id or folder}/…/{uuid}-{file name}.
 */
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";

export type Bucket = "avatars" | "documents";
export const BUCKETS: Bucket[] = ["avatars", "documents"];
export const MAX_BYTES: Record<Bucket, number> = { avatars: 5 * 1024 * 1024, documents: 10 * 1024 * 1024 };
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml"]);

/** Types a browser may show inline; everything else is a download. */
const INLINE: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".txt": "text/plain; charset=utf-8",
};
const DOWNLOAD: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".csv": "text/csv",
  ".zip": "application/zip",
};

export class FileStore {
  readonly root: string;

  constructor(root = process.env.FILES_DIR || join(homedir(), "klm-hrms-files")) {
    this.root = resolve(root);
  }

  /** Absolute file path for a bucket path, or null if the path is not acceptable. */
  resolve(bucket: Bucket, path: string): string | null {
    if (!BUCKETS.includes(bucket)) return null;
    if (typeof path !== "string" || !path || path.length > 500) return null;
    const parts = path.split("/");
    // eslint-disable-next-line no-control-regex
    if (parts.some((p) => !p || p === "." || p === ".." || /[\\\x00-\x1f:*?"<>|]/.test(p))) return null;
    const base = join(this.root, bucket);
    const full = resolve(base, ...parts);
    return full.startsWith(base + sep) ? full : null;
  }

  checkUpload(bucket: Bucket, contentType: string, size: number): string | null {
    if (size > MAX_BYTES[bucket]) return `File is too large (max ${MAX_BYTES[bucket] / 1024 / 1024} MB).`;
    if (bucket === "avatars" && !IMAGE_TYPES.has(contentType.split(";")[0].trim().toLowerCase())) return "Photos must be PNG, JPEG, WebP or GIF images.";
    return null;
  }

  async save(file: string, data: Buffer) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, data);
  }

  async read(file: string): Promise<Buffer | null> {
    try {
      const s = await stat(file);
      if (!s.isFile()) return null;
      return await readFile(file);
    } catch {
      return null;
    }
  }

  async remove(file: string) {
    await rm(file, { force: true });
  }
}

/** Response headers for a stored file: safe types inline, the rest as a sandboxed download. */
export function fileHeaders(path: string): Record<string, string> {
  const ext = extname(path).toLowerCase();
  const name = path.split("/").pop()!.replace(/^[0-9a-f-]{36}-/, "");
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(name);
  const inline = INLINE[ext];
  const headers: Record<string, string> = {
    "Content-Type": inline ?? DOWNLOAD[ext] ?? "application/octet-stream",
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encoded}`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, max-age=300",
  };
  // Anything that is not a plain PDF / image / text is never rendered as a page of this site.
  if (!inline) headers["Content-Security-Policy"] = "default-src 'none'; sandbox";
  return headers;
}
