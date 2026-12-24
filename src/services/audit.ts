import { db } from "@/data";
import type { TableName } from "@/data/types";

/**
 * Explicit audit entries for events that are not row changes (login, export, import).
 * Row changes are audited automatically by the database trigger / local emulation.
 */
export async function logAudit(action: string, entity: TableName | string, entityId: string | null, employeeId: string | null, summary: string) {
  const session = await db.auth.getSession();
  if (!session) return;
  const user = await db.get("users", session.userId);
  await db.insert("audit_logs", [
    {
      user_id: session.userId,
      actor_name: user?.full_name ?? session.email,
      action,
      entity,
      entity_id: entityId,
      employee_id: employeeId,
      summary,
      old_data: null,
      new_data: null,
    },
  ]);
}
