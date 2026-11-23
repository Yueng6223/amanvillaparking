"use client";

import { useId, useRef, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { isCalendarDate } from "@/lib/parking/calendar";

export function CalendarControls({ month, children }: { month: string; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const router = useRouter();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input type="month" aria-label="Choose calendar month" key={month} defaultValue={month}
        className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
        onChange={event => {
          const selected = event.target.value;
          if (selected !== month && isCalendarDate(selected + "-01")) router.push("/admin/parking?month=" + selected);
        }} />
      <button type="button" onClick={() => dialog.current?.showModal()} aria-haspopup="dialog"
        className="min-h-10 rounded-lg bg-teal-700 px-3 py-2 text-sm font-semibold text-white hover:bg-teal-800">
        Change Capacity
      </button>
      <dialog ref={dialog} aria-labelledby={title}
        className="fixed inset-0 m-auto max-h-[90dvh] w-[min(94vw,52rem)] overflow-auto rounded-xl border border-slate-200 bg-slate-50 p-4 shadow-xl backdrop:bg-slate-950/50 sm:p-5">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 id={title} className="text-lg font-semibold">Parking capacity</h2>
          <button type="button" onClick={() => dialog.current?.close()}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium">Close</button>
        </div>
        <div className="space-y-4">{children}</div>
      </dialog>
    </div>
  );
}
