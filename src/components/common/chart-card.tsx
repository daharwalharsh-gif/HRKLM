import { useState, type ReactNode } from "react";
import { BarChart3, Table2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section } from "./page";

/**
 * Chart container with a built-in table view (accessibility: identity and values are
 * never conveyed by colour alone).
 */
export function ChartCard({
  title,
  description,
  table,
  children,
  actions,
  className,
  fill,
  dense,
}: {
  title: ReactNode;
  description?: ReactNode;
  table: { columns: string[]; rows: (string | number)[][] };
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
  /** Fill the grid cell's height (one-screen dashboards); the chart uses h-full. */
  fill?: boolean;
  dense?: boolean;
}) {
  const [asTable, setAsTable] = useState(false);
  return (
    <Section
      title={title}
      description={description}
      className={className}
      fill={fill}
      dense={dense}
      actions={
        <>
          {actions}
          <Button variant="ghost" size="icon-sm" onClick={() => setAsTable(!asTable)} aria-label={asTable ? "Show chart" : "Show as table"} title={asTable ? "Show chart" : "Show as table"}>
            {asTable ? <BarChart3 /> : <Table2 />}
          </Button>
        </>
      }
    >
      {asTable ? (
        <div className={fill ? "scrollbar-thin h-full overflow-auto" : "scrollbar-thin max-h-[280px] overflow-auto"}>
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-card">
              <tr>
                {table.columns.map((c, i) => (
                  <th key={c} className={`border-b py-2 text-xs font-semibold text-muted-foreground ${i ? "text-right" : "text-left"}`}>
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((r, i) => (
                <tr key={i} className="border-b last:border-0">
                  {r.map((v, k) => (
                    <td key={k} className={`py-1.5 tabular ${k ? "text-right" : ""}`}>
                      {v}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        children
      )}
    </Section>
  );
}

/** Tooltip body for recharts `content` (text uses text tokens; a swatch carries identity). */
export function ChartTooltip({
  active,
  payload,
  label,
  format = (v) => String(v),
  labelFormat,
}: {
  active?: boolean;
  payload?: { name?: string | number; value?: number | string; color?: string; dataKey?: string | number }[];
  label?: string | number;
  format?: (v: number) => string;
  labelFormat?: (l: string) => string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-lg">
      {label !== undefined && <p className="mb-1 font-semibold text-foreground">{labelFormat ? labelFormat(String(label)) : label}</p>}
      {payload.map((p) => (
        <p key={String(p.dataKey ?? p.name)} className="flex items-center gap-2 text-muted-foreground">
          <span className="size-2.5 rounded-sm" style={{ background: p.color }} />
          <span>{p.name}</span>
          <span className="ml-auto pl-3 font-semibold text-foreground tabular">{format(Number(p.value))}</span>
        </p>
      ))}
    </div>
  );
}

export const AXIS = { fontSize: 11, fill: "var(--muted-foreground)" };
