import { useState } from "react";
import { Navigate, useNavigate } from "react-router";
import { Building2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { db, dataMode } from "@/data";
import { useAuth } from "@/hooks/use-auth";

/** First-run: create the company workspace and the Super Admin (Supabase mode; the Hostinger server sets itself up). */
export function SetupPage() {
  const { status, reload } = useAuth();
  const nav = useNavigate();
  const [form, setForm] = useState({ company: "", name: "", email: "", password: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (dataMode !== "supabase") return <Navigate to="/login" replace />;
  if (status === "ready") return <Navigate to="/" replace />;
  const signedIn = status === "needs_setup";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (!signedIn) await db.auth.signUp(form.email, form.password);
      await db.rpc("bootstrap_company", { p_company_name: form.company, p_full_name: form.name });
      await reload();
      nav("/settings");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-6">
      <form onSubmit={submit} className="w-full max-w-md space-y-5 rounded-2xl border bg-card p-8 shadow-xl shadow-blue-900/5">
        <div className="bg-hero flex size-12 items-center justify-center rounded-xl text-white">
          <Building2 className="size-6" />
        </div>
        <div>
          <h1 className="text-2xl font-semibold">Create your company workspace</h1>
          <p className="mt-1 text-sm text-muted-foreground">You'll be the Super Admin. Roles, permissions, workflows, leave types and salary components are set up automatically.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="company">Company name</Label>
          <Input id="company" required value={form.company} onChange={set("company")} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="name">Your full name</Label>
          <Input id="name" required value={form.name} onChange={set("name")} />
        </div>
        {!signedIn && (
          <>
            <div className="space-y-1.5">
              <Label htmlFor="email">Work email</Label>
              <Input id="email" type="email" required value={form.email} onChange={set("email")} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pw">Password</Label>
              <Input id="pw" type="password" minLength={6} required value={form.password} onChange={set("password")} />
            </div>
          </>
        )}
        {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        <Button type="submit" className="h-11 w-full" disabled={busy}>
          {busy && <Loader2 className="animate-spin" />} Create workspace
        </Button>
      </form>
    </div>
  );
}
