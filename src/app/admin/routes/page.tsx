import { Card, PageHeader } from "@/components/ui";
import { requirePageRole } from "@/lib/auth/authorize";
import { addLocation, saveRoute } from "./actions";
import { RouteSettingsFields } from "./route-fields";
import { RouteRow } from "./route-row";

const input = "block w-full rounded-md border border-slate-300 bg-white px-3 py-2";
const button = "rounded-md bg-teal-700 px-4 py-2 text-sm font-semibold text-white";
const messages: Record<string, string> = {
  saved: "Changes saved.",
  invalid: "Check the locations, minutes, and optional MYR fare.",
  duplicate: "That location or route already exists.",
  error: "Changes could not be saved. Try again.",
};

export default async function RoutesPage({ searchParams }: { searchParams: Promise<{ result?: string }> }) {
  const client = await requirePageRole("admin");
  const [{ result }, locations, routes] = await Promise.all([
    searchParams,
    client.from("shuttle_locations").select("id,name").order("name"),
    client.from("shuttle_routes").select("id,origin,destination,estimated_duration_minutes,buffer_minutes,fare_myr,is_active").order("origin").order("destination"),
  ]);
  const names = new Map(locations.data?.map(location => [location.id, location.name]));
  const savedRoutes = (routes.data ?? []).map(route => ({
    route, origin: names.get(route.origin) ?? "Unknown origin", destination: names.get(route.destination) ?? "Unknown destination",
  })).sort((a, b) => a.origin.localeCompare(b.origin) || a.destination.localeCompare(b.destination));
  return <div className="space-y-5">
    <PageHeader title="Shuttle routes" description="Manage locations, travel times, scheduling buffers, and fares for each direction." />
    {result && Object.hasOwn(messages, result) && <p role="status">{messages[result]}</p>}
    {locations.error || routes.error ? <p role="alert">Shuttle routes could not be loaded.</p> : <>
      <Card>
        <h2 className="border-b border-slate-200 px-4 py-3 font-semibold sm:px-5">Saved routes</h2>
        <p className="px-4 pt-3 text-sm text-slate-600 sm:px-5">Set a fare for each direction before it can be booked. Enter 0.00 for a free trip.</p>
        {savedRoutes.length ? <ul className="divide-y divide-slate-200">
          {savedRoutes.map(({ route, origin, destination }) => <RouteRow key={route.id} route={route} origin={origin} destination={destination} />)}
        </ul> : <p className="px-4 py-3 text-sm text-slate-600">No shuttle routes have been saved.</p>}
      </Card>
      <Card className="space-y-3 p-4">
        <h2 className="font-semibold">Add a location</h2>
        <form action={addLocation} className="flex flex-wrap items-end gap-3">
          <label>Location name<input className={input} name="name" required maxLength={120} /></label>
          <label className="flex items-center gap-2 py-2"><input type="checkbox" name="airport" />Airport terminal</label>
          <button className={button}>Add location</button>
        </form>
      </Card>
      <Card className="space-y-3 p-4">
        <h2 className="font-semibold">Add a route</h2>
        <form action={saveRoute} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            {(["origin", "destination"] as const).map(field => <label key={field} className="capitalize">{field}
              <select className={input} name={field} required defaultValue="">
                <option value="">Select a location</option>
                {locations.data?.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}
              </select>
            </label>)}
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <RouteSettingsFields />
            <label className="flex items-center gap-2"><input name="active" type="checkbox" defaultChecked />Active</label>
          </div>
          <button className={button}>Add route</button>
        </form>
      </Card>
    </>}
  </div>;
}
