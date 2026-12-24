import { useEffect, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { ArrowRight, BadgeCheck, CalendarCheck2, Eye, EyeOff, Loader2, ShieldCheck, UserPlus, Users, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { dataMode, localDb } from "@/data";
import { useAuth } from "@/hooks/use-auth";
import { APP_NAME } from "@/lib/constants";

const FEATURES = [
  { icon: UserPlus, title: "Direct onboarding", text: "Add an employee once – ID, profile, login, leave and payroll are wired automatically." },
  { icon: CalendarCheck2, title: "Attendance → payroll", text: "Check-ins, leave and holidays flow into payable days and payslips." },
  { icon: Wallet, title: "Statutory payroll", text: "PF, ESI, PT and TDS with approval, PDF payslips and bank statements." },
  { icon: ShieldCheck, title: "Role-based security", text: "9 roles, granular permissions and row-level data isolation." },
];

export function LoginPage() {
  const { status, signIn, error: authError } = useAuth();
  const nav = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [demo, setDemo] = useState<{ email: string; password: string; role: string; name: string }[]>([]);

  useEffect(() => {
    localDb()?.demoAccounts().then(setDemo);
  }, []);

  if (status === "ready") return <Navigate to="/" replace />;
  if (status === "needs_setup") return <Navigate to="/setup" replace />;

  const submit = async (e?: React.FormEvent, creds?: { email: string; password: string }) => {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await signIn(creds?.email ?? email, creds?.password ?? password);
      nav("/");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-screen lg:grid-cols-[1.05fr_1fr]">
      <div className="bg-hero relative hidden overflow-hidden p-12 text-white lg:flex lg:flex-col">
        <div className="absolute -top-24 -right-24 size-96 rounded-full bg-white/5 blur-2xl" />
        <div className="absolute bottom-0 left-0 size-[28rem] rounded-full bg-blue-400/10 blur-3xl" />
        <div className="relative flex items-center gap-3">
          <div className="flex size-11 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/20">
            <svg viewBox="0 0 64 64" className="size-7">
              <path d="M18 46V18h6v11l11-11h8L31 30l13 16h-8l-9.5-12L24 36.5V46z" fill="#fff" />
              <circle cx="48" cy="18" r="5" fill="#93c5fd" />
            </svg>
          </div>
          <span className="text-lg font-semibold">{APP_NAME}</span>
        </div>
        <div className="relative mt-auto max-w-xl">
          <p className="mb-3 inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1 text-xs font-medium ring-1 ring-white/15">
            <BadgeCheck className="size-3.5" /> Employee lifecycle, end to end
          </p>
          <h1 className="text-4xl leading-tight font-semibold tracking-tight">Every employee, every record – one place.</h1>
          <p className="mt-4 text-base text-blue-100/80">Onboard employees directly, run attendance and leave, process payroll and manage exits from a single, connected Employee Management hub.</p>
          <div className="mt-10 grid grid-cols-2 gap-4">
            {FEATURES.map((f) => (
              <div key={f.title} className="rounded-xl bg-white/[0.06] p-4 ring-1 ring-white/10 backdrop-blur">
                <f.icon className="mb-2 size-5 text-blue-300" />
                <p className="text-sm font-semibold">{f.title}</p>
                <p className="mt-1 text-xs leading-relaxed text-blue-100/70">{f.text}</p>
              </div>
            ))}
          </div>
        </div>
        <p className="relative mt-10 text-xs text-blue-100/50">© {new Date().getFullYear()} {APP_NAME}</p>
      </div>

      <div className="flex items-center justify-center p-6 sm:p-10">
        <div className="w-full max-w-md">
          <div className="mb-8 lg:hidden">
            <div className="bg-hero flex size-12 items-center justify-center rounded-xl">
              <Users className="size-6 text-white" />
            </div>
          </div>
          <h2 className="text-2xl font-semibold tracking-tight">Sign in</h2>
          <p className="mt-1 text-sm text-muted-foreground">Welcome back. Use your work email to continue.</p>

          <form onSubmit={submit} className="mt-8 space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="email">Email</Label>
              <Input id="email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="you@company.com" className="h-11" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="password">Password</Label>
              <div className="relative">
                <Input id="password" type={show ? "text" : "password"} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required className="h-11 pr-10" />
                <button type="button" className="absolute top-1/2 right-3 -translate-y-1/2 text-muted-foreground" onClick={() => setShow(!show)} aria-label={show ? "Hide password" : "Show password"}>
                  {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
            </div>
            {(error || authError) && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-500/10 dark:text-red-300">{error ?? authError}</p>}
            <Button type="submit" className="h-11 w-full text-[15px]" disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : <ArrowRight />} Sign in
            </Button>
          </form>

          {dataMode === "supabase" && (
            <p className="mt-6 text-center text-sm text-muted-foreground">
              New organisation?{" "}
              <Link to="/setup" className="font-medium text-brand-blue hover:underline">
                Create your company workspace
              </Link>
            </p>
          )}

          {demo.length > 0 && (
            <div className="mt-8">
              <div className="mb-3 flex items-center gap-3">
                <div className="h-px flex-1 bg-border" />
                <span className="text-xs font-medium text-muted-foreground">DEMO ACCOUNTS · password Demo@123</span>
                <div className="h-px flex-1 bg-border" />
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {demo.map((d) => (
                  <button
                    key={d.email}
                    type="button"
                    disabled={busy}
                    onClick={() => submit(undefined, d)}
                    className="group rounded-lg border bg-card px-3 py-2 text-left transition hover:border-brand-blue hover:bg-secondary"
                  >
                    <p className="text-sm font-medium group-hover:text-brand-blue">{d.role}</p>
                    <p className="truncate text-xs text-muted-foreground">{d.name}</p>
                  </button>
                ))}
              </div>
              <p className="mt-3 text-center text-xs text-muted-foreground">Demo data is stored only in this browser.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
