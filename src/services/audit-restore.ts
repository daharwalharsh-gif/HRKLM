import { db } from "@/data";
import type { AuditLog, TableName } from "@/data/types";

/**
 * Undo deletions from the audit trail: a delete entry keeps the whole row as it was, so it can be
 * put back with the same id. Only tables whose audit copy is complete (no masked Aadhaar/PAN/bank
 * fields, no file in storage that was deleted with the row) can be restored.
 */
export const RESTORABLE = new Set<string>(["attendance", "holidays", "tasks"]);

export const canRestore = (l: Pick<AuditLog, "action" | "entity" | "old_data">) => l.action === "delete" && RESTORABLE.has(l.entity) && !!l.old_data;

export interface RestoreResult {
  restored: number;
  already: number;
  failed: { entity: string; id: string; reason: string }[];
}

export async function restoreDeleted(logs: AuditLog[], onProgress?: (done: number, total: number) => void): Promise<RestoreResult> {
  const out: RestoreResult = { restored: 0, already: 0, failed: [] };
  // Oldest deletion first, one entry per record (the latest deletion wins if a record was deleted twice).
  const byRecord = new Map<string, AuditLog>();
  for (const l of [...logs].filter(canRestore).sort((a, b) => a.created_at.localeCompare(b.created_at))) byRecord.set(`${l.entity}|${l.entity_id}`, l);
  const list = [...byRecord.values()];
  let done = 0;
  for (const l of list) {
    const table = l.entity as TableName;
    const row = { ...(l.old_data as Record<string, unknown>) };
    delete row.created_at;
    delete row.updated_at;
    try {
      if (await db.get(table, String(row.id))) out.already++;
      else {
        await db.insert(table, [row as never], { returning: false });
        out.restored++;
      }
    } catch (e) {
      out.failed.push({ entity: l.entity, id: String(row.id), reason: e instanceof Error ? e.message : String(e) });
    }
    onProgress?.(++done, list.length);
  }
  return out;
}
