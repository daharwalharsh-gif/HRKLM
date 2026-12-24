import { Download, FileSpreadsheet, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { logAudit } from "@/services/audit";

/** "Export" dropdown with Excel and PDF actions (each logged to the audit trail). */
export function ExportMenu({ onExcel, onPdf, label = "Export", entity = "report", disabled }: { onExcel?: () => void; onPdf?: () => void; label?: string; entity?: string; disabled?: boolean }) {
  const run = (fn: () => void, kind: string) => {
    fn();
    void logAudit("export", entity, null, null, `Exported ${entity} (${kind})`).catch(() => undefined);
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" disabled={disabled}>
          <Download /> {label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {onExcel && (
          <DropdownMenuItem onClick={() => run(onExcel, "Excel")}>
            <FileSpreadsheet className="text-emerald-600" /> Excel (.xlsx)
          </DropdownMenuItem>
        )}
        {onPdf && (
          <DropdownMenuItem onClick={() => run(onPdf, "PDF")}>
            <FileText className="text-red-600" /> PDF
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
