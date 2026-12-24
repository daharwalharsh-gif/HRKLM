import { useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, BellOff, CheckCheck, CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { db, f } from "@/data";
import type { AppNotification } from "@/data/types";
import { useAuth } from "@/hooks/use-auth";
import { timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";

const ICON = { info: Info, success: CircleCheck, warning: TriangleAlert, error: CircleAlert };
const COLOR = { info: "text-blue-600 bg-blue-50 dark:bg-blue-500/10", success: "text-emerald-600 bg-emerald-50 dark:bg-emerald-500/10", warning: "text-amber-600 bg-amber-50 dark:bg-amber-500/10", error: "text-red-600 bg-red-50 dark:bg-red-500/10" };

export function NotificationCenter() {
  const { user } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["notifications", "mine", user?.id],
    queryFn: () => db.list("notifications", { filters: [f.eq("user_id", user!.id)], order: [{ col: "created_at", asc: false }], limit: 40 }),
    enabled: !!user,
    refetchInterval: 30_000,
  });
  const rows = q.data?.rows ?? [];
  const unread = rows.filter((n) => !n.is_read).length;

  const open = async (n: AppNotification) => {
    if (!n.is_read) await db.update("notifications", n.id, { is_read: true }).catch(() => undefined);
    qc.invalidateQueries({ queryKey: ["notifications"] });
    if (n.link) nav(n.link);
  };
  const markAll = async () => {
    await db.updateWhere("notifications", [f.eq("user_id", user!.id), f.eq("is_read", false)], { is_read: true });
    qc.invalidateQueries({ queryKey: ["notifications"] });
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="relative" aria-label={`Notifications${unread ? ` (${unread} unread)` : ""}`}>
          <Bell className="size-[18px]" />
          {unread > 0 && (
            <span className="absolute top-1 right-1 flex min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] leading-4 font-semibold text-white ring-2 ring-background">
              {unread > 9 ? "9+" : unread}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(92vw,380px)] p-0">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <div>
            <p className="text-sm font-semibold">Notifications</p>
            <p className="text-xs text-muted-foreground">{unread ? `${unread} unread` : "You're all caught up"}</p>
          </div>
          {unread > 0 && (
            <Button variant="ghost" size="sm" onClick={markAll}>
              <CheckCheck /> Mark all read
            </Button>
          )}
        </div>
        <div className="scrollbar-thin max-h-[420px] overflow-y-auto">
          {!rows.length ? (
            <div className="flex flex-col items-center gap-2 py-12 text-sm text-muted-foreground">
              <BellOff className="size-6" /> No notifications yet
            </div>
          ) : (
            rows.map((n) => {
              const I = ICON[n.type] ?? Info;
              return (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => open(n)}
                  className={cn("flex w-full gap-3 border-b px-4 py-3 text-left transition last:border-0 hover:bg-muted/60", !n.is_read && "bg-secondary/50")}
                >
                  <span className={cn("mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full", COLOR[n.type])}>
                    <I className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-start justify-between gap-2">
                      <span className={cn("text-sm", !n.is_read && "font-semibold")}>{n.title}</span>
                      {!n.is_read && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-brand-blue" />}
                    </span>
                    {n.message && <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">{n.message}</span>}
                    <span className="mt-1 block text-[11px] text-muted-foreground/80">{timeAgo(n.created_at)}</span>
                  </span>
                </button>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
