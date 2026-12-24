import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft, Briefcase, Building2, Calendar, Camera, ChevronDown, FileText, Hash, LogOut, Mail, MoreHorizontal, Pencil, Phone, Power, RefreshCw, Trash2, UserRound,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmployeeAvatar } from "@/components/common/employee";
import { FormDialog } from "@/components/common/form";
import { EmptyState, ErrorState, LoadingState } from "@/components/common/page";
import { StatusBadge } from "@/components/common/status-badge";
import { useConfirm } from "@/components/common/confirm";
import { db } from "@/data";
import type { Employee } from "@/data/types";
import { useActor, useAuth } from "@/hooks/use-auth";
import { useAction } from "@/hooks/use-data";
import { useLookups } from "@/hooks/use-lookups";
import { EMPLOYEE_STATUSES, labelOf } from "@/lib/constants";
import { fmtDate, tenure } from "@/lib/format";
import { downloadLetter } from "@/lib/pdf";
import { changeStatus, deleteEmployee, updateMyProfile, uploadPhoto } from "@/services/employees";
import {
  ActivityTab, AssetsTab, AttendanceTab, DocumentsTab, EmploymentTab, ExitTab, ExpensesTab, LeaveTab, OverviewTab, PayrollTab, PerformanceTab, PersonalTab, TasksTab,
} from "./profile-tabs";

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "personal", label: "Personal" },
  { key: "employment", label: "Employment" },
  { key: "attendance", label: "Attendance" },
  { key: "leave", label: "Leave" },
  { key: "payroll", label: "Payroll & Payslips" },
  { key: "documents", label: "Documents" },
  { key: "performance", label: "Performance" },
  { key: "tasks", label: "Tasks" },
  { key: "expenses", label: "Expenses" },
  { key: "assets", label: "Assets" },
  { key: "activity", label: "Activity History" },
  { key: "exit", label: "Exit Details" },
] as const;
type TabKey = (typeof TABS)[number]["key"];

const LEAVING = ["resigned", "terminated", "absconding", "inactive"];

/** /employees/:id — full profile for HR/managers; falls back to the self view for an employee's own record. */
export function EmployeeProfilePage() {
  const { id } = useParams();
  const { employee, can } = useAuth();
  const self = !!employee && id === employee.id && !can("employees", "edit");
  return <ProfileView id={id!} self={self} />;
}

/** /me/profile — the signed-in employee's own profile. */
export function MyProfilePage() {
  const { employee } = useAuth();
  if (!employee)
    return (
      <EmptyState
        icon={UserRound}
        title="No employee record linked"
        description="Your login isn't linked to an employee profile. Administrators without an employee record can manage people from Employees."
        action={
          <Button asChild>
            <Link to="/">Go to dashboard</Link>
          </Button>
        }
      />
    );
  return <ProfileView id={employee.id} self />;
}

function ProfileView({ id, self }: { id: string; self: boolean }) {
  const [params, setParams] = useSearchParams();
  const tab = (TABS.some((t) => t.key === params.get("tab")) ? params.get("tab") : "overview") as TabKey;
  const setTab = (t: string) => setParams((p) => {
    const n = new URLSearchParams(p);
    if (t === "overview") n.delete("tab");
    else n.set("tab", t);
    return n;
  }, { replace: true });

  const q = useQuery({ queryKey: ["employees", "row", id], queryFn: () => db.get("employees", id) });

  if (q.isLoading) return <LoadingState label="Loading profile…" />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  if (!q.data)
    return (
      <EmptyState
        icon={UserRound}
        title="Employee not found"
        description="This employee doesn't exist or you don't have access to their profile."
        action={
          <Button asChild variant="outline">
            <Link to={self ? "/" : "/employees"}>Back</Link>
          </Button>
        }
      />
    );
  const emp = q.data;

  return (
    <div className="space-y-6">
      <ProfileHeader emp={emp} self={self} onTab={setTab} />
      <Tabs value={tab} onValueChange={setTab} className="gap-6">
        <div className="scrollbar-thin -mx-1 overflow-x-auto px-1 pb-1">
          <TabsList variant="line" className="h-auto w-max min-w-full justify-start gap-0.5 border-b p-0">
            {TABS.map((t) => (
              <TabsTrigger key={t.key} value={t.key} className="h-10 flex-none rounded-none px-2.5 data-[state=active]:text-brand-blue after:!bg-brand-blue">
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="overview"><OverviewTab emp={emp} self={self} onTab={setTab} /></TabsContent>
        <TabsContent value="personal"><PersonalTab emp={emp} self={self} /></TabsContent>
        <TabsContent value="employment"><EmploymentTab emp={emp} self={self} /></TabsContent>
        <TabsContent value="attendance"><AttendanceTab emp={emp} self={self} /></TabsContent>
        <TabsContent value="leave"><LeaveTab emp={emp} self={self} /></TabsContent>
        <TabsContent value="payroll"><PayrollTab emp={emp} self={self} /></TabsContent>
        <TabsContent value="documents"><DocumentsTab emp={emp} self={self} /></TabsContent>
        <TabsContent value="performance"><PerformanceTab emp={emp} self={self} /></TabsContent>
        <TabsContent value="tasks"><TasksTab emp={emp} self={self} /></TabsContent>
        <TabsContent value="expenses"><ExpensesTab emp={emp} self={self} /></TabsContent>
        <TabsContent value="assets"><AssetsTab emp={emp} self={self} /></TabsContent>
        <TabsContent value="activity"><ActivityTab emp={emp} self={self} /></TabsContent>
        <TabsContent value="exit"><ExitTab emp={emp} self={self} /></TabsContent>
      </Tabs>
    </div>
  );
}

function ProfileHeader({ emp, self, onTab }: { emp: Employee; self: boolean; onTab: (t: string) => void }) {
  const actor = useActor();
  const { can } = useAuth();
  const L = useLookups();
  const nav = useNavigate();
  const confirm = useConfirm();
  const [statusOpen, setStatusOpen] = useState(false);
  const statusAct = useAction((v: { status: Employee["status"]; reason: string | null }) => changeStatus(actor, emp, v.status, v.reason), { success: "Status updated" });
  const del = useAction(() => deleteEmployee(emp.id), { success: "Employee deleted", onSuccess: () => nav("/employees") });
  const photo = useAction(
    async (file: File) => {
      const path = await uploadPhoto(emp.id, actor.company.id, file);
      if (self) await updateMyProfile({ photo_url: path });
      else await db.update("employees", emp.id, { photo_url: path });
    },
    { success: "Photo updated" },
  );

  const manager = L.emp(emp.reporting_manager_id);
  const canEdit = can("employees", "edit");
  const leaving = LEAVING.includes(emp.status);
  const designation = L.desig(emp.designation_id);
  const dept = L.dept(emp.department_id);

  const letter = (kind: "employment" | "experience") => {
    const he = emp.gender === "female" ? "She" : emp.gender === "male" ? "He" : "They";
    const body =
      kind === "employment"
        ? [
            `This is to certify that ${emp.full_name} (Employee ID ${emp.employee_code})${emp.father_name ? `, child/spouse of ${emp.father_name},` : ""} is employed with ${actor.company.name} as ${designation} in the ${dept} department since ${fmtDate(emp.date_of_joining, "long")}.`,
            `${he} ${he === "They" ? "are" : "is"} currently a ${emp.status === "probation" ? "probationary" : "confirmed"} ${emp.employment_type.replace(/_/g, "-")} employee.`,
            "This certificate is issued on the request of the employee for whatever purpose it may serve.",
          ]
        : [
            `This is to certify that ${emp.full_name} (Employee ID ${emp.employee_code}) was employed with ${actor.company.name} from ${fmtDate(emp.date_of_joining, "long")} to ${fmtDate(emp.date_of_exit, "long")}.`,
            `At the time of leaving, ${he.toLowerCase()} ${he === "They" ? "were" : "was"} working as ${designation} in the ${dept} department.`,
            `During the tenure of ${tenure(emp.date_of_joining, emp.date_of_exit)}, we found ${he === "She" ? "her" : he === "He" ? "him" : "them"} sincere and hardworking. We wish ${he === "She" ? "her" : he === "He" ? "him" : "them"} all the best for future endeavours.`,
          ];
    downloadLetter({
      company: actor.company,
      title: kind === "employment" ? "Employment Certificate" : "Experience Letter",
      to: emp.full_name,
      body,
      filename: `${emp.employee_code}-${kind}-letter`,
    });
    toast.success("Letter downloaded");
  };

  return (
    <Card className="gap-0 overflow-hidden py-0 shadow-xs">
      <div className="bg-hero relative h-28 sm:h-32">
        {!self && (
          <Button variant="ghost" size="sm" className="absolute top-3 left-3 text-white/90 hover:bg-white/10 hover:text-white" onClick={() => nav(-1)}>
            <ArrowLeft /> Back
          </Button>
        )}
      </div>
      <div className="px-5 pb-5 sm:px-6">
        <div className="-mt-12 flex flex-col gap-4 sm:-mt-14 sm:flex-row sm:items-end">
          <div className="relative w-fit">
            <EmployeeAvatar name={emp.full_name} photo={emp.photo_url} size={112} className="rounded-2xl ring-4 ring-card" />
            {(self || canEdit) && (
              <label className="absolute -right-1 -bottom-1 flex size-8 cursor-pointer items-center justify-center rounded-full bg-brand-blue text-white shadow ring-2 ring-card hover:opacity-90" title="Change photo">
                <Camera className="size-4" />
                <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => e.target.files?.[0] && photo.mutate(e.target.files[0])} />
              </label>
            )}
          </div>
          <div className="min-w-0 flex-1 sm:pb-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-semibold tracking-tight">{emp.full_name}</h1>
              <StatusBadge status={emp.status} label={labelOf(EMPLOYEE_STATUSES, emp.status)} />
            </div>
            <p className="text-muted-foreground">
              {designation} · {dept}
              {emp.sub_department ? ` · ${emp.sub_department}` : ""}
            </p>
          </div>
          <div className="flex flex-wrap gap-2 sm:pb-1">
            {self && !canEdit && (
              <Button variant="outline" onClick={() => onTab("personal")}>
                <Pencil /> Edit my details
              </Button>
            )}
            {canEdit && (
              <Button asChild>
                <Link to={`/employees/${emp.id}/edit`}>
                  <Pencil /> Edit profile
                </Link>
              </Button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline">
                  <FileText /> Letters <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => letter("employment")} disabled={leaving}>Employment certificate</DropdownMenuItem>
                <DropdownMenuItem onClick={() => letter("experience")} disabled={!emp.date_of_exit}>Experience / relieving letter</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {!self && (canEdit || can("employees", "delete") || can("exit", "add")) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="icon" aria-label="More actions">
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52">
                  <DropdownMenuLabel>Actions</DropdownMenuLabel>
                  {canEdit && (
                    <DropdownMenuItem onClick={() => setStatusOpen(true)}>
                      <RefreshCw /> Change status
                    </DropdownMenuItem>
                  )}
                  {canEdit && !leaving && (
                    <DropdownMenuItem
                      onClick={async () => {
                        const reason = await confirm({
                          title: `Deactivate ${emp.full_name}?`,
                          description: "The employee is marked inactive and their login is disabled. You can reactivate them later.",
                          destructive: true,
                          confirmText: "Deactivate",
                          withInput: { label: "Reason", required: true },
                        });
                        if (typeof reason === "string") statusAct.mutate({ status: "inactive", reason });
                      }}
                    >
                      <Power /> Deactivate
                    </DropdownMenuItem>
                  )}
                  {can("exit", "add") && !leaving && (
                    <DropdownMenuItem asChild>
                      <Link to="/exit">
                        <LogOut /> Initiate exit
                      </Link>
                    </DropdownMenuItem>
                  )}
                  {can("employees", "delete") && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={async () => {
                          if (
                            await confirm({
                              title: `Delete ${emp.full_name} permanently?`,
                              description: "All linked attendance, leave, payroll, documents and history are deleted. Prefer Deactivate or Exit for employees who have left.",
                              destructive: true,
                              confirmText: "Delete permanently",
                            })
                          )
                            del.mutate(undefined);
                        }}
                      >
                        <Trash2 /> Delete employee
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-x-6 gap-y-3 border-t pt-4 text-sm sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          <Meta icon={Hash} label="Employee ID" value={<span className="font-mono font-semibold">{emp.employee_code}</span>} />
          <Meta icon={Calendar} label={`Joined · ${tenure(emp.date_of_joining, emp.date_of_exit)}`} value={fmtDate(emp.date_of_joining)} />
          <Meta icon={Building2} label="Branch" value={L.branch(emp.branch_id)} />
          <Meta
            icon={UserRound}
            label="Reports to"
            value={manager ? <Link to={`/employees/${manager.id}`} className="text-brand-blue hover:underline">{manager.full_name}</Link> : "—"}
          />
          <Meta icon={Phone} label="Mobile" value={emp.mobile ? <a href={`tel:${emp.mobile}`} className="hover:underline">{emp.mobile}</a> : "—"} />
          <Meta icon={emp.work_email || emp.personal_email ? Mail : Briefcase} label="Email" value={emp.work_email || emp.personal_email || "—"} />
        </div>
      </div>

      <FormDialog
        open={statusOpen}
        onOpenChange={setStatusOpen}
        title={`Change status · ${emp.full_name}`}
        description="Leaving statuses set the exit date and disable the employee's login."
        initial={{ status: emp.status, reason: "" }}
        fields={[
          { name: "status", label: "New status", type: "select", options: EMPLOYEE_STATUSES, required: true, span: 2 },
          { name: "reason", label: "Reason / remarks", type: "textarea", span: 2 },
        ]}
        onSubmit={(v) => statusAct.mutateAsync({ status: v.status, reason: v.reason || null })}
      />
    </Card>
  );
}

function Meta({ icon: I, label, value }: { icon: typeof Hash; label: string; value: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <I className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0">
        <p className="text-[11px] text-muted-foreground uppercase">{label}</p>
        <p className="truncate font-medium">{value}</p>
      </div>
    </div>
  );
}
