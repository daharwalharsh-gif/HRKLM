import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

interface ConfirmOptions {
  title: string;
  description?: ReactNode;
  confirmText?: string;
  destructive?: boolean;
  /** Ask for a remark; the promise resolves with the text (or null when cancelled). */
  withInput?: { label: string; placeholder?: string; required?: boolean };
}

type Resolver = (v: string | boolean | null) => void;

const Ctx = createContext<(o: ConfirmOptions) => Promise<string | boolean | null>>(async () => false);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [opts, setOpts] = useState<ConfirmOptions | null>(null);
  const [text, setText] = useState("");
  const resolver = useRef<Resolver | null>(null);

  const confirm = useCallback((o: ConfirmOptions) => {
    setOpts(o);
    setText("");
    return new Promise<string | boolean | null>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const close = (v: string | boolean | null) => {
    resolver.current?.(v);
    resolver.current = null;
    setOpts(null);
  };

  const inputMissing = !!opts?.withInput?.required && !text.trim();

  return (
    <Ctx.Provider value={confirm}>
      {children}
      <AlertDialog open={!!opts} onOpenChange={(o) => !o && close(opts?.withInput ? null : false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{opts?.title}</AlertDialogTitle>
            {opts?.description && <AlertDialogDescription asChild><div>{opts.description}</div></AlertDialogDescription>}
          </AlertDialogHeader>
          {opts?.withInput && (
            <div className="space-y-1.5">
              <label className="text-sm font-medium">{opts.withInput.label}</label>
              <Textarea autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder={opts.withInput.placeholder} rows={3} />
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => close(opts?.withInput ? null : false)}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={inputMissing}
              className={cn(opts?.destructive && "bg-destructive text-white hover:bg-destructive/90")}
              onClick={(e) => {
                if (inputMissing) {
                  e.preventDefault();
                  return;
                }
                close(opts?.withInput ? text.trim() : true);
              }}
            >
              {opts?.confirmText ?? "Confirm"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Ctx.Provider>
  );
}

/** `if (await confirm({ title: "Delete?" })) …` — with `withInput`, resolves to the entered text or null. */
export const useConfirm = () => useContext(Ctx);
