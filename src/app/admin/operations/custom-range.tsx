"use client";

import { useId, useState, type ReactNode } from "react";

const input = "mt-1 block min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm";

export function CustomRange({ children, endAction, selected, from, to, button, action = "/admin", navLabel = "Operations view",
  fields = { view: "custom" }, activeButton = button + " border-teal-700 bg-teal-50 text-teal-900" }: {
  children: ReactNode; endAction?: ReactNode; selected: boolean; from: string; to: string; button: string;
  action?: string; navLabel?: string; fields?: Record<string, string>; activeButton?: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <>
    <nav aria-label={navLabel} className="flex flex-wrap gap-2">
      {children}
      <button type="button" className={selected || open ? activeButton : button}
        aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>Custom Range</button>
      {endAction}
    </nav>
    <div id={id} hidden={!open}>
      {open && <form method="get" action={action} className="flex flex-wrap items-end gap-2">
        {Object.entries(fields).filter(([, value]) => value).map(([name, value]) =>
          <input type="hidden" key={name} name={name} value={value} />)}
        <label className="text-sm font-medium">From<input type="date" name="from" defaultValue={from} className={input} required /></label>
        <label className="text-sm font-medium">Through<input type="date" name="to" defaultValue={to} className={input} required /></label>
        <button className={button}>Apply custom range</button>
      </form>}
    </div>
  </>;
}
