// Supabase Edge Function: admin-users
// ------------------------------------------------------------------
// Privileged login management that needs the service-role key and
// therefore cannot run in the browser.
//
//   POST { action: "create", email, password, full_name, role_id, employee_id? }
//        -> { user_id }
//        caller needs users.add, or employees.add (then only roles with
//        scope "self", i.e. the Employee role, may be assigned)
//   POST { action: "set_password", user_id, password }   -> { ok: true }
//        caller needs users.edit
//   POST { action: "set_active", user_id, is_active }    -> { ok: true }
//        caller needs users.edit; bans / unbans the auth user
//
// Errors: { error } with HTTP 4xx/5xx.
// Deploy: supabase functions deploy admin-users
// ------------------------------------------------------------------
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

type Action = "view" | "add" | "edit" | "delete" | "approve" | "export";

interface Caller {
  id: string;
  company_id: string;
  full_name: string;
  role_id: string;
  is_active: boolean;
  can: (module: string, action: Action) => boolean;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function requireString(v: unknown, field: string, min = 1): string {
  if (typeof v !== "string" || v.trim().length < min) {
    throw new HttpError(400, `"${field}" is required${min > 1 ? ` (min ${min} characters)` : ""}`);
  }
  return v.trim();
}

async function resolveCaller(req: Request, admin: SupabaseClient): Promise<Caller> {
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) throw new HttpError(401, "Missing bearer token");

  const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await userClient.auth.getUser();
  if (authError || !authData?.user) throw new HttpError(401, "Invalid or expired session");

  const { data: row, error } = await admin
    .from("users")
    .select("id, company_id, full_name, role_id, is_active")
    .eq("id", authData.user.id)
    .maybeSingle();
  if (error) throw new HttpError(500, error.message);
  if (!row) throw new HttpError(403, "Your login is not linked to a company");
  if (!row.is_active) throw new HttpError(403, "Your account is deactivated");

  const { data: perms, error: permError } = await admin
    .from("permissions")
    .select("module, can_view, can_add, can_edit, can_delete, can_approve, can_export")
    .eq("role_id", row.role_id);
  if (permError) throw new HttpError(500, permError.message);

  return {
    ...row,
    can: (module, action) => {
      const p = perms?.find((x) => x.module === module) as Record<string, unknown> | undefined;
      return !!p?.[`can_${action}`];
    },
  } as Caller;
}

async function audit(
  admin: SupabaseClient,
  caller: Caller,
  entityId: string,
  employeeId: string | null,
  action: string,
  summary: string,
) {
  // Best effort: the audit trigger also records the row change itself.
  await admin.from("audit_logs").insert({
    company_id: caller.company_id,
    user_id: caller.id,
    actor_name: caller.full_name,
    action,
    entity: "users",
    entity_id: entityId,
    employee_id: employeeId,
    summary,
  });
}

async function loadTargetUser(admin: SupabaseClient, caller: Caller, userId: unknown) {
  const id = requireString(userId, "user_id");
  const { data, error } = await admin
    .from("users")
    .select("id, company_id, email, employee_id, full_name")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new HttpError(500, error.message);
  if (!data || data.company_id !== caller.company_id) throw new HttpError(404, "User not found");
  return data;
}

async function createLogin(admin: SupabaseClient, caller: Caller, body: Record<string, unknown>) {
  const canUsers = caller.can("users", "add");
  const canEmployees = caller.can("employees", "add");
  if (!canUsers && !canEmployees) throw new HttpError(403, "You are not allowed to create logins");

  const email = requireString(body.email, "email").toLowerCase();
  if (!EMAIL_RE.test(email)) throw new HttpError(400, "Invalid e-mail address");
  const password = requireString(body.password, "password", 6);
  const fullName = requireString(body.full_name, "full_name");
  const roleId = requireString(body.role_id, "role_id");
  const employeeId = typeof body.employee_id === "string" && body.employee_id ? body.employee_id : null;

  const { data: role, error: roleError } = await admin
    .from("roles")
    .select("id, company_id, key, scope")
    .eq("id", roleId)
    .maybeSingle();
  if (roleError) throw new HttpError(500, roleError.message);
  if (!role || role.company_id !== caller.company_id) throw new HttpError(400, "Unknown role");
  if (!canUsers && role.scope !== "self") {
    throw new HttpError(403, "Only user administrators can assign elevated roles");
  }

  if (employeeId) {
    const { data: emp, error: empError } = await admin
      .from("employees")
      .select("id, company_id, user_id")
      .eq("id", employeeId)
      .maybeSingle();
    if (empError) throw new HttpError(500, empError.message);
    if (!emp || emp.company_id !== caller.company_id) throw new HttpError(400, "Unknown employee");
    if (emp.user_id) throw new HttpError(409, "This employee already has a login");
  }

  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName, company_id: caller.company_id },
  });
  if (createError || !created?.user) {
    const msg = createError?.message ?? "Could not create the login";
    throw new HttpError(/already|registered|exists/i.test(msg) ? 409 : 400, msg);
  }
  const userId = created.user.id;

  const { error: insertError } = await admin.from("users").insert({
    id: userId,
    company_id: caller.company_id,
    email,
    full_name: fullName,
    role_id: role.id,
    employee_id: employeeId,
    is_active: true,
  });
  if (insertError) {
    await admin.auth.admin.deleteUser(userId); // roll back the auth user
    throw new HttpError(400, insertError.message);
  }

  if (employeeId) {
    const { error: linkError } = await admin
      .from("employees")
      .update({ user_id: userId, login_enabled: true })
      .eq("id", employeeId)
      .eq("company_id", caller.company_id);
    if (linkError) {
      await admin.from("users").delete().eq("id", userId);
      await admin.auth.admin.deleteUser(userId);
      throw new HttpError(400, linkError.message);
    }
  }

  await audit(admin, caller, userId, employeeId, "create", `Login account created for ${email} (${role.key})`);
  return { user_id: userId };
}

async function setPassword(admin: SupabaseClient, caller: Caller, body: Record<string, unknown>) {
  if (!caller.can("users", "edit")) throw new HttpError(403, "You are not allowed to reset passwords");
  const target = await loadTargetUser(admin, caller, body.user_id);
  const password = requireString(body.password, "password", 6);
  const { error } = await admin.auth.admin.updateUserById(target.id, { password });
  if (error) throw new HttpError(400, error.message);
  await audit(admin, caller, target.id, target.employee_id, "update", `Password reset for ${target.email}`);
  return { ok: true };
}

async function setActive(admin: SupabaseClient, caller: Caller, body: Record<string, unknown>) {
  if (!caller.can("users", "edit")) throw new HttpError(403, "You are not allowed to change account status");
  const target = await loadTargetUser(admin, caller, body.user_id);
  if (typeof body.is_active !== "boolean") throw new HttpError(400, '"is_active" must be a boolean');
  if (target.id === caller.id && body.is_active === false) {
    throw new HttpError(400, "You cannot deactivate your own account");
  }

  const { error: banError } = await admin.auth.admin.updateUserById(target.id, {
    ban_duration: body.is_active ? "none" : "876000h",
  });
  if (banError) throw new HttpError(400, banError.message);

  const { error } = await admin.from("users").update({ is_active: body.is_active }).eq("id", target.id);
  if (error) throw new HttpError(400, error.message);

  if (target.employee_id) {
    await admin
      .from("employees")
      .update({ login_enabled: body.is_active })
      .eq("id", target.employee_id)
      .eq("company_id", caller.company_id);
  }

  await audit(
    admin,
    caller,
    target.id,
    target.employee_id,
    "update",
    `Login ${body.is_active ? "activated" : "deactivated"} for ${target.email}`,
  );
  return { ok: true };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const caller = await resolveCaller(req, admin);

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      throw new HttpError(400, "Body must be JSON");
    }

    switch (body?.action) {
      case "create":
        return json(await createLogin(admin, caller, body));
      case "set_password":
        return json(await setPassword(admin, caller, body));
      case "set_active":
        return json(await setActive(admin, caller, body));
      default:
        throw new HttpError(400, 'Unknown action (expected "create", "set_password" or "set_active")');
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: e instanceof Error ? e.message : "Unexpected error" }, 500);
  }
});
