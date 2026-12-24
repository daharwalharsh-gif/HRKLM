import { useEffect, useState } from "react";
import { Link } from "react-router";
import { db } from "@/data";
import { initials } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useLookups } from "@/hooks/use-lookups";
import { useAuth } from "@/hooks/use-auth";

const PALETTE = ["bg-blue-600", "bg-emerald-600", "bg-violet-600", "bg-amber-600", "bg-rose-600", "bg-cyan-600", "bg-indigo-700", "bg-teal-600"];
const colorFor = (name: string) => PALETTE[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % PALETTE.length];

/** Resolves a storage path to a URL (public avatar / local blob). */
export function useFileUrl(bucket: "avatars" | "documents", path: string | null | undefined) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    if (!path) {
      setUrl(null);
      return;
    }
    db.storage
      .url(bucket, path)
      .then((u) => alive && setUrl(u))
      .catch(() => alive && setUrl(null));
    return () => {
      alive = false;
    };
  }, [bucket, path]);
  return url;
}

export function EmployeeAvatar({ name, photo, size = 36, className }: { name: string; photo?: string | null; size?: number; className?: string }) {
  const url = useFileUrl("avatars", photo);
  return (
    <div
      className={cn("relative flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold text-white ring-2 ring-background", !url && colorFor(name), className)}
      style={{ width: size, height: size, fontSize: Math.max(10, size * 0.36) }}
    >
      {url ? <img src={url} alt={name} className="size-full object-cover" /> : initials(name)}
    </div>
  );
}

/** Avatar + name + code (+ optional subtitle), linking to the employee profile. */
export function EmployeeCell({ id, sub, link = true, size = 34 }: { id: string | null | undefined; sub?: React.ReactNode; link?: boolean; size?: number }) {
  const L = useLookups();
  const { can } = useAuth();
  const e = L.emp(id);
  if (!e) return <span className="text-muted-foreground">—</span>;
  link = link && can("employees", "view");
  const body = (
    <div className="flex min-w-0 items-center gap-2.5">
      <EmployeeAvatar name={e.full_name} photo={e.photo_url} size={size} />
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-foreground group-hover:text-brand-blue">{e.full_name}</p>
        <p className="truncate text-xs text-muted-foreground">{sub ?? `${e.employee_code} · ${L.desig(e.designation_id)}`}</p>
      </div>
    </div>
  );
  return link ? (
    <Link to={`/employees/${e.id}`} className="group block min-w-0" onClick={(ev) => ev.stopPropagation()}>
      {body}
    </Link>
  ) : (
    body
  );
}
