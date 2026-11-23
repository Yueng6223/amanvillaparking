"use client";

import { useId, useState, useTransition, type FormEvent } from "react";
import { saveRouteTiming, setRouteActive } from "./actions";
import { RouteTimingFields, type RouteTiming } from "./route-fields";

const secondary = "rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-60";

export function RouteRow({ route, origin, destination }: {
  route: RouteTiming & { id: string; is_active: boolean }; origin: string; destination: string;
}) {
  const [editing, setEditing] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [pending, run] = useTransition();
  const editorId = useId();
  const title = origin + " to " + destination;

  function saveTiming(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    run(async () => {
      const response = await saveRouteTiming(route.id, form);
      setResult(response);
      if (response.ok) setEditing(false);
    });
  }

  return <li className="px-4 py-3 sm:px-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 flex-1">
        <p className="break-words font-semibold">{origin} → {destination}</p>
        <p className="text-sm text-slate-600">Duration {route.estimated_duration_minutes} min · Buffer {route.buffer_minutes} min</p>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <label className="inline-flex items-center gap-1.5 text-sm font-medium">
          <input type="checkbox" checked={route.is_active} disabled={pending} aria-label={"Active: " + title}
            onChange={event => {
              const active = event.target.checked;
              run(async () => setResult(await setRouteActive(route.id, active)));
            }} />
          Active
        </label>
        <button type="button" className={secondary} aria-label={"Edit: " + title} aria-expanded={editing}
          aria-controls={editorId} disabled={pending} onClick={() => { setEditing(value => !value); setResult(null); }}>Edit</button>
      </div>
    </div>
    <div id={editorId} hidden={!editing}>
      {editing && <form method="post" onSubmit={saveTiming} className="mt-3 rounded-md bg-slate-50 p-3">
        <fieldset disabled={pending} className="grid gap-3 text-sm sm:grid-cols-2">
          <RouteTimingFields timing={route} />
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <button className="rounded-md bg-teal-700 px-3 py-2 font-semibold text-white disabled:opacity-60">Save timing</button>
            <button type="button" className={secondary} onClick={() => { setEditing(false); setResult(null); }}>Cancel</button>
          </div>
        </fieldset>
      </form>}
    </div>
    {result && <p role={result.ok ? "status" : "alert"} className={"mt-2 text-sm " + (result.ok ? "text-teal-800" : "text-red-700")}>
      {result.message}
    </p>}
  </li>;
}
