"use client";

import { CalendarDays } from "lucide-react";
import Link from "next/link";
import { useId, useRef, useState, type ReactNode } from "react";
import { isCalendarDate, monthLabel } from "@/lib/parking/calendar";

const input = "min-h-10 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const monthFormatter = new Intl.DateTimeFormat("en-MY", { month: "long", timeZone: "UTC" });
const months = Array.from({ length: 12 }, (_, index) => ({
  value: String(index + 1).padStart(2, "0"),
  label: monthFormatter.format(new Date(Date.UTC(2000, index, 1))),
}));

function ParkingMonthPicker({ currentMonth }: { currentMonth: string }) {
  const picker = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [year, setYear] = useState(currentMonth.slice(0, 4));
  const [month, setMonth] = useState(currentMonth.slice(5, 7));
  const draftMonth = year + "-" + month;
  const valid = isCalendarDate(draftMonth + "-01");

  return <>
    <button type="button" aria-haspopup="dialog" className={input + " inline-flex items-center gap-2"}
      onClick={() => {
        setYear(currentMonth.slice(0, 4));
        setMonth(currentMonth.slice(5, 7));
        picker.current?.showModal();
      }}>
      <CalendarDays className="size-4" aria-hidden="true" />{monthLabel(currentMonth)}
    </button>
    <dialog ref={picker} aria-labelledby={title}
      className="fixed inset-0 m-auto max-h-[90dvh] w-[min(94vw,24rem)] overflow-auto rounded-xl border border-slate-200 bg-white p-4 shadow-xl backdrop:bg-slate-950/50">
      <form action="/admin/parking" method="get" className="space-y-3">
        <h2 id={title} className="font-semibold">Choose month and year</h2>
        <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-3">
          <label className="text-sm font-medium">Month
            <select className={input + " mt-1 w-full"} value={month} onChange={event => setMonth(event.target.value)}>
              {months.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="text-sm font-medium">Year
            <input type="text" inputMode="numeric" className={input + " mt-1 w-full"}
              maxLength={4} value={year} onChange={event => setYear(event.target.value)} />
          </label>
        </div>
        <input type="hidden" name="month" value={draftMonth} />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={input} onClick={() => picker.current?.close()}>Cancel</button>
          <Link href="/admin/parking" className={input + " inline-flex items-center"}
            onClick={() => picker.current?.close()}>This Month</Link>
          <button type="submit" disabled={!valid}
            className="min-h-10 rounded-lg bg-teal-700 px-3 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60">View Month</button>
        </div>
      </form>
    </dialog>
  </>;
}

export function CalendarControls({ month, children }: { month: string; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();

  return (
    <div className="flex flex-wrap items-center gap-2">
      <ParkingMonthPicker key={month} currentMonth={month} />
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
