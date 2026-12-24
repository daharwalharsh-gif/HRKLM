/** Tasks, expenses, assets, helpdesk, performance & documents: small workflows with notifications. */
import { db, f, DataError } from "@/data";
import type { Asset, Expense, Goal, HelpdeskTicket, Performance, Task, TicketComment } from "@/data/types";
import { fmtMoney } from "@/lib/format";
import { type Actor, notifyEmployee, notifyPermission, notifyUsers, safeFileName } from "./common";

/* Tasks */
export async function saveTask(actor: Actor, t: Partial<Task>, id?: string) {
  if (id) return db.update("tasks", id, t);
  const [row] = await db.insert("tasks", [{ ...t, assigned_by: actor.user.id, status: t.status ?? "todo" }]);
  await notifyEmployee(row.employee_id, { title: "New task assigned", message: row.title, type: "info", link: "/me/tasks" });
  return row;
}

export async function setTaskStatus(actor: Actor, task: Task, status: Task["status"]) {
  const row = await db.update("tasks", task.id, { status, completed_at: status === "done" ? new Date().toISOString() : null });
  if (status === "done" && task.assigned_by && task.assigned_by !== actor.user.id)
    await notifyUsers([task.assigned_by], { title: "Task completed", message: task.title, type: "success", link: "/tasks" });
  return row;
}

/* Expenses */
export async function submitExpense(actor: Actor, x: Partial<Expense>, receipt?: File | null) {
  let receipt_path: string | null = null;
  if (receipt) {
    receipt_path = `${actor.company.id}/${x.employee_id}/expenses/${crypto.randomUUID()}-${safeFileName(receipt.name)}`;
    await db.storage.upload("documents", receipt_path, receipt);
  }
  const [row] = await db.insert("expenses", [{ ...x, receipt_path, status: "pending" }]);
  const emp = await db.get("employees", row.employee_id).catch(() => null);
  if (emp?.reporting_manager_id) await notifyEmployee(emp.reporting_manager_id, { title: "Expense claim to review", message: `${row.title} – ${fmtMoney(row.amount)}`, type: "info", link: "/expenses" });
  await notifyPermission("expenses", "approve", { title: "New expense claim", message: `${row.title} – ${fmtMoney(row.amount)}`, type: "info", link: "/expenses" }, actor.user.id);
  return row;
}

export async function decideExpense(actor: Actor, x: Expense, status: "approved" | "rejected" | "reimbursed", remarks?: string | null) {
  if (actor.employee?.id === x.employee_id) throw new DataError("You cannot approve your own claim.");
  const patch: Partial<Expense> =
    status === "reimbursed"
      ? { status, reimbursed_at: new Date().toISOString() }
      : { status, approver_id: actor.user.id, approved_at: new Date().toISOString(), remarks: remarks ?? x.remarks };
  const row = await db.update("expenses", x.id, patch);
  await notifyEmployee(x.employee_id, { title: `Expense ${status}`, message: `${x.title} – ${fmtMoney(x.amount)}${remarks ? ` · ${remarks}` : ""}`, type: status === "rejected" ? "error" : "success", link: "/me/expenses" });
  return row;
}

/* Assets */
export async function assignAsset(asset: Asset, employeeId: string, date: string) {
  if (asset.status === "assigned" && asset.employee_id) throw new DataError("Asset is already assigned. Return it first.");
  const row = await db.update("assets", asset.id, { employee_id: employeeId, status: "assigned", assigned_date: date });
  await notifyEmployee(employeeId, { title: "Asset assigned to you", message: `${asset.name} (${asset.asset_code})`, type: "info", link: "/me/profile" });
  return row;
}
export async function returnAsset(asset: Asset, condition: Asset["condition"], note?: string | null) {
  return db.update("assets", asset.id, { employee_id: null, status: condition === "damaged" ? "under_repair" : "available", assigned_date: null, condition, notes: note ?? asset.notes });
}

/* Helpdesk */
export async function raiseTicket(actor: Actor, t: Partial<HelpdeskTicket>) {
  const [row] = await db.insert("helpdesk_tickets", [{ ...t, status: "open", comments: [] }]);
  await notifyPermission("helpdesk", "edit", { title: `New ticket ${row.ticket_no}`, message: row.subject, type: "info", link: "/helpdesk" }, actor.user.id);
  return row;
}
export async function commentTicket(actor: Actor, t: HelpdeskTicket, text: string) {
  const c: TicketComment = { by: actor.user.id, by_name: actor.user.full_name, at: new Date().toISOString(), text };
  const row = await db.update("helpdesk_tickets", t.id, { comments: [...(t.comments ?? []), c], status: t.status === "open" && actor.employee?.id !== t.employee_id ? "in_progress" : t.status });
  if (actor.employee?.id !== t.employee_id) await notifyEmployee(t.employee_id, { title: `Reply on ${t.ticket_no}`, message: text.slice(0, 120), type: "info", link: "/me/tickets" });
  else if (t.assigned_to) await notifyUsers([t.assigned_to], { title: `Employee replied on ${t.ticket_no}`, message: text.slice(0, 120), type: "info", link: "/helpdesk" });
  return row;
}
export async function updateTicket(actor: Actor, t: HelpdeskTicket, patch: Partial<HelpdeskTicket>) {
  const resolved = patch.status === "resolved" || patch.status === "closed";
  const row = await db.update("helpdesk_tickets", t.id, { ...patch, resolved_at: resolved ? t.resolved_at ?? new Date().toISOString() : null });
  if (patch.status && patch.status !== t.status) await notifyEmployee(t.employee_id, { title: `Ticket ${t.ticket_no} ${patch.status.replace("_", " ")}`, message: patch.resolution ?? t.subject, type: resolved ? "success" : "info", link: "/me/tickets" });
  void actor;
  return row;
}

/* Performance */
export const weightedRating = (goals: Goal[], key: "self_rating" | "manager_rating"): number | null => {
  const rated = goals.filter((g) => g[key] != null);
  if (!rated.length) return null;
  const w = rated.reduce((a, g) => a + (g.weight || 0), 0) || rated.length;
  return Math.round((rated.reduce((a, g) => a + (g[key] as number) * (g.weight || 1), 0) / w) * 10) / 10;
};

export async function createReview(actor: Actor, p: Partial<Performance>) {
  const [row] = await db.insert("performance", [{ ...p, status: "self_review" }]);
  await notifyEmployee(row.employee_id, { title: "Performance review started", message: `${row.cycle}: please complete your self-assessment.`, type: "info", link: "/me/performance" });
  void actor;
  return row;
}

export async function submitSelfReview(p: Performance, goals: Goal[], comments: string | null) {
  const row = await db.update("performance", p.id, { goals, self_rating: weightedRating(goals, "self_rating"), comments, status: "manager_review" });
  if (p.reviewer_id) await notifyEmployee(p.reviewer_id, { title: "Self-review submitted", message: `${p.cycle} – ready for your rating`, type: "info", link: "/performance" });
  return row;
}

export async function completeReview(p: Performance, goals: Goal[], strengths: string | null, improvements: string | null) {
  const mr = weightedRating(goals, "manager_rating");
  const row = await db.update("performance", p.id, { goals, manager_rating: mr, final_rating: mr, strengths, improvements, status: "completed", completed_at: new Date().toISOString() });
  await notifyEmployee(p.employee_id, { title: "Performance review completed", message: `${p.cycle}: final rating ${mr ?? "—"} / 5`, type: "success", link: "/me/performance" });
  return row;
}

/* Documents */
export async function verifyDocument(actor: Actor, id: string, verified: boolean) {
  return db.update("documents", id, { verified, verified_by: verified ? actor.user.id : null, verified_at: verified ? new Date().toISOString() : null });
}
export async function deleteDocument(id: string, path: string) {
  await db.remove("documents", id);
  if (!/^(data|https?):/.test(path)) await db.storage.remove("documents", [path]).catch(() => undefined);
}
/** Browsers refuse to open data: URLs as a top-level page, so convert them to blob URLs first. */
export async function fileUrl(bucket: "documents" | "avatars", path: string): Promise<string> {
  const url = await db.storage.url(bucket, path);
  if (!url.startsWith("data:")) return url;
  const blob = await (await fetch(url)).blob();
  return URL.createObjectURL(blob);
}
export async function openFile(bucket: "documents" | "avatars", path: string) {
  const url = await fileUrl(bucket, path);
  window.open(url, "_blank", "noopener");
}
export async function downloadFile(bucket: "documents" | "avatars", path: string, fileName: string) {
  const url = await fileUrl(bucket, path);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.target = "_blank";
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/* Announcements */
export async function publishAnnouncement(actor: Actor, a: { title: string; body: string; priority: "normal" | "important" | "urgent"; is_pinned: boolean; department_id: string | null; expires_at: string | null }) {
  const [row] = await db.insert("announcements", [{ ...a, published_at: new Date().toISOString() }]);
  const { rows: users } = await db.list("users", { filters: [f.eq("is_active", true)] });
  await notifyUsers(
    users.map((u) => u.id).filter((id) => id !== actor.user.id),
    { title: `📢 ${a.title}`, message: a.body.slice(0, 140), type: a.priority === "urgent" ? "warning" : "info", link: "/" },
  );
  return row;
}
