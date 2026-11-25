"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
import { primaryButton } from "./management-table";

export function ManagementModal({ title, children, onClose, pending = false }: {
  title: string; children: ReactNode; onClose: () => void; pending?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => { dialog.current?.showModal(); }, []);

  return <dialog ref={dialog} aria-labelledby={heading} onClose={onClose}
    onCancel={event => { if (pending) event.preventDefault(); }}
    className="fixed inset-0 m-auto max-h-[90dvh] w-[92vw] max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 shadow-xl backdrop:bg-slate-950/50 sm:p-5">
    <div className="mb-4 flex items-center justify-between gap-3">
      <h3 id={heading} className="text-lg font-semibold">{title}</h3>
      <button type="button" aria-label="Close dialog" className="rounded-md p-2 text-slate-600 hover:bg-slate-100 disabled:opacity-60"
        disabled={pending} onClick={() => dialog.current?.close()}><X size={18} aria-hidden="true" /></button>
    </div>
    {children}
  </dialog>;
}

export function AddResource({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={primaryButton} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Plus size={16} aria-hidden="true" />{label}
    </button>
    {open && <ManagementModal title={label} onClose={() => setOpen(false)}>{children}</ManagementModal>}
  </>;
}
