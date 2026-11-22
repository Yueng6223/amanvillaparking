"use client";

import { startTransition, useActionState, type FormEvent } from "react";
import { Card } from "@/components/ui";
import { setParkingCapacity } from "./actions";

const input = "mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm";

export function CapacityForm({ today, selectedDay }: { today: string; selectedDay: string }) {
  const [result, dispatch, pending] = useActionState(setParkingCapacity, { ok: false, message: "" });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => dispatch(data));
  }
  return (
    <Card className="space-y-3 p-4 sm:p-5">
      <h2 className="font-semibold">Change capacity</h2>
      <p className="text-sm text-slate-600">Changes dated today take effect immediately. Future changes start at midnight MYT. Earlier capacity and any later scheduled changes are kept.</p>
      <form method="post" onSubmit={submit}>
        <fieldset disabled={pending} className="grid gap-3 sm:grid-cols-3">
          <label className="text-sm font-medium">Parking type
            <select className={input} name="type"><option value="covered">Covered</option><option value="uncovered">Uncovered</option></select>
          </label>
          <label className="text-sm font-medium">Effective date
            <input className={input} name="date" type="date" min={today} defaultValue={selectedDay < today ? today : selectedDay} required />
          </label>
          <label className="text-sm font-medium">Total spaces
            <input className={input} type="number" name="capacity" min="0" max="2147483647" step="1" required />
          </label>
          <button className="min-h-10 justify-self-start rounded-lg bg-teal-700 px-4 text-sm font-semibold text-white disabled:opacity-60">
            {pending ? "Saving..." : "Save capacity"}
          </button>
        </fieldset>
      </form>
      {result.message && <p role={result.ok ? "status" : "alert"} className={result.ok ? "text-sm text-teal-800" : "text-sm text-red-700"}>{result.message}</p>}
    </Card>
  );
}
