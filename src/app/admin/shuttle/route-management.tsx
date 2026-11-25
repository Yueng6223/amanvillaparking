"use client";

import { useState, useTransition, type FormEvent } from "react";
import { MapPin, Plus } from "lucide-react";
import { Card } from "@/components/ui";
import { formatMyr } from "@/lib/payments/money";
import { addLocation, saveRoute, saveRouteSettings, setRouteActive } from "../routes/actions";
import { RouteSettingsFields, type RouteSettings } from "../routes/route-fields";
import { ActiveBadge, actionButton, ManagementTable, primaryButton } from "./management-table";
import { ManagementModal } from "./management-modal";

type Location = { id: string; name: string; is_airport: boolean };
type Route = RouteSettings & { id: string; origin: string; destination: string; is_active: boolean };
type Editor = { kind: "locations" | "add" } | { kind: "edit"; route: Route };
type Result = { ok: boolean; message: string };

const field = "mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2";
const headings = ["Origin", "Destination", "Travel duration", "Scheduling buffer", "Fare per vehicle per trip", "Status", "Actions"];

function Feedback({ result }: { result: Result | null }) {
  return result && <p role={result.ok ? "status" : "alert"} className={result.ok ? "text-sm text-teal-800" : "text-sm text-red-700"}>{result.message}</p>;
}

export function RouteManagement({ routes, locations }: { routes: Route[]; locations: Location[] }) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [modalResult, setModalResult] = useState<Result | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [pending, run] = useTransition();
  const names = new Map(locations.map(location => [location.id, location.name]));
  const locationName = (id: string) => names.get(id) ?? "Unknown location";
  const describe = (route: Route) => locationName(route.origin) + " to " + locationName(route.destination);

  function open(next: Editor) {
    setResult(null);
    setModalResult(null);
    setEditor(next);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || pending) return;
    const formElement = event.currentTarget;
    const data = new FormData(formElement);
    setModalResult(null);
    run(async () => {
      const response = editor.kind === "edit" ? await saveRouteSettings(editor.route.id, data)
        : editor.kind === "add" ? await saveRoute(data) : await addLocation(data);
      if (editor.kind === "locations") {
        setModalResult(response);
        if (response.ok) formElement.reset();
      } else if (response.ok) {
        formElement.closest("dialog")?.close();
        setResult(response);
      } else {
        setModalResult(response);
      }
    });
  }

  function toggle(route: Route) {
    if (route.is_active && !window.confirm("Disable " + describe(route) + " for future bookings?")) return;
    setResult(null);
    run(async () => setResult(await setRouteActive(route.id, !route.is_active)));
  }

  return <Card>
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
      <div>
        <h2 className="font-semibold">Shuttle routes</h2>
        <p className="mt-0.5 text-sm text-slate-600">Set a fare for each direction before it can be booked. Enter 0.00 for a free trip.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={actionButton} disabled={pending} aria-haspopup="dialog" onClick={() => open({ kind: "locations" })}>
          <MapPin size={16} aria-hidden="true" />Manage locations
        </button>
        <button type="button" className={primaryButton} disabled={pending} aria-haspopup="dialog" onClick={() => open({ kind: "add" })}>
          <Plus size={16} aria-hidden="true" />Add route
        </button>
      </div>
    </div>
    {result && <div className="px-4 pb-3 sm:px-5"><Feedback result={result} /></div>}
    {routes.length ? <ManagementTable label="Shuttle routes" headers={headings} rows={routes.map(route => ({
      id: route.id,
      cells: [
        <span key="origin" className="font-semibold">{locationName(route.origin)}</span>,
        locationName(route.destination),
        route.estimated_duration_minutes + " min",
        route.buffer_minutes + " min",
        route.fare_myr == null ? "Not configured" : formatMyr(String(route.fare_myr)),
        <ActiveBadge key="status" active={route.is_active} />,
        <div key="actions" className="flex flex-wrap gap-1.5">
          <button type="button" className={actionButton} aria-haspopup="dialog" disabled={pending}
            aria-label={"Edit " + describe(route)} onClick={() => open({ kind: "edit", route })}>Edit</button>
          <button type="button" className={actionButton} disabled={pending} onClick={() => toggle(route)}
            aria-label={(route.is_active ? "Disable " : "Enable ") + describe(route)}>{route.is_active ? "Disable" : "Enable"}</button>
        </div>,
      ],
    }))} /> : <p className="border-t border-slate-200 px-4 py-3 text-sm text-slate-600">No shuttle routes have been saved.</p>}
    {editor && <ManagementModal title={editor.kind === "locations" ? "Manage locations" : editor.kind === "add" ? "Add route" : "Edit route"}
      pending={pending} onClose={() => setEditor(null)}>
      {editor.kind === "locations" && <ul className="mb-4 max-h-40 divide-y divide-slate-200 overflow-y-auto rounded-lg border border-slate-200 text-sm">
        {locations.length ? locations.map(location => <li key={location.id} className="flex flex-wrap justify-between gap-1 px-3 py-2">
          <span>{location.name}</span>{location.is_airport && <span className="text-slate-600">Airport terminal</span>}
        </li>) : <li className="px-3 py-2 text-slate-600">No locations have been saved.</li>}
      </ul>}
      {editor.kind === "edit" && <p className="mb-3 text-sm text-slate-600">{describe(editor.route)}</p>}
      <form method="post" onSubmit={submit} className="space-y-3 text-sm">
        <fieldset disabled={pending} className="grid gap-3 sm:grid-cols-2">
          {editor.kind === "locations" ? <>
            <label className="sm:col-span-2">Location name<input className={field} name="name" required maxLength={120} /></label>
            <label className="flex items-center gap-2"><input type="checkbox" name="airport" />Airport terminal</label>
          </> : <>
            {editor.kind === "add" && (["origin", "destination"] as const).map(name => <label key={name} className="capitalize">{name}
              <select className={field} name={name} required defaultValue="">
                <option value="">Select a location</option>
                {locations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}
              </select>
            </label>)}
            <RouteSettingsFields timing={editor.kind === "edit" ? editor.route : undefined} />
            {editor.kind === "add" && <label className="flex items-center gap-2"><input type="checkbox" name="active" defaultChecked />Active</label>}
          </>}
        </fieldset>
        <Feedback result={modalResult} />
        <div className="flex justify-end gap-2">
          <button type="button" className={actionButton} disabled={pending} onClick={event => event.currentTarget.closest("dialog")?.close()}>Cancel</button>
          <button type="submit" className={primaryButton} disabled={pending}>
            {pending ? "Saving…" : editor.kind === "locations" ? "Add location" : editor.kind === "add" ? "Add route" : "Save changes"}
          </button>
        </div>
      </form>
    </ManagementModal>}
  </Card>;
}
