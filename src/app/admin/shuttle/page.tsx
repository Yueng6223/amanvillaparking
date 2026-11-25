import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { BusFront, Route, Users } from "lucide-react";
import { Card, cn, PageHeader } from "@/components/ui";
import { requirePageRole } from "@/lib/auth/authorize";
import { RouteManagement } from "./route-management";
import { DriversTab, VehiclesTab } from "./resource-tabs";

export const metadata: Metadata = { title: "Shuttle Management | AmanVilla Parking" };

const tabs = [
  { id: "routes", title: "Routes", icon: Route, table: "shuttle_routes", description: "Total configured" },
  { id: "drivers", title: "Drivers", icon: Users, table: "drivers", description: "Total registered" },
  { id: "vehicles", title: "Vehicles", icon: BusFront, table: "shuttle_vehicles", description: "Total registered" },
] as const;
type Tab = (typeof tabs)[number]["id"];
type Query = Promise<{ tab?: string | string[] }>;
type Client = Awaited<ReturnType<typeof requirePageRole>>;

async function Summary({ client }: { client: Client }) {
  const results = await Promise.all(tabs.map(({ table }) => client.from(table).select("id", { count: "exact", head: true })));
  return <div className="grid grid-cols-3 gap-2 sm:gap-3">
    {tabs.map(({ id, title, icon: Icon, description }, index) => {
      const { count, error } = results[index];
      return <Link key={id} href={"/admin/shuttle?tab=" + id} className="min-w-0 rounded-xl border border-slate-200 bg-white p-2.5 hover:border-teal-400 sm:p-4">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-slate-700">
          <Icon size={16} aria-hidden="true" className="text-teal-800" />{title}
        </span>
        <span className="mt-1 block text-xl font-semibold tabular-nums text-slate-950">
          {error || count === null ? <span className="text-xs font-medium text-slate-600">Count unavailable</span> : count}
        </span>
        <span className="block text-xs text-slate-600">{description}</span>
      </Link>;
    })}
  </div>;
}

async function RoutesTab({ client }: { client: Client }) {
  const [locations, routes] = await Promise.all([
    client.from("shuttle_locations").select("id,name,is_airport").order("name"),
    client.from("shuttle_routes").select("id,origin,destination,estimated_duration_minutes,buffer_minutes,fare_myr,is_active"),
  ]);
  if (locations.error || routes.error) {
    return <Card className="p-4"><p role="alert" className="text-sm text-red-700">Could not load shuttle routes and locations. Refresh to try again.</p></Card>;
  }

  const names = new Map(locations.data.map(location => [location.id, location.name]));
  const name = (id: string) => names.get(id) ?? id;
  const grouped = routes.data.map(route => ({
    route,
    pair: [name(route.origin), name(route.destination)].sort((a, b) => a.localeCompare(b)),
  })).sort((a, b) => a.pair[0].localeCompare(b.pair[0]) || a.pair[1].localeCompare(b.pair[1])
    || name(a.route.origin).localeCompare(name(b.route.origin)));

  return <RouteManagement routes={grouped.map(({ route }) => route)} locations={locations.data} />;
}

async function ShuttleManagement({ searchParams }: { searchParams: Query }) {
  const client = await requirePageRole("admin");
  const { tab } = await searchParams;
  const selected: Tab = tab === "drivers" || tab === "vehicles" ? tab : "routes";

  return <div className="space-y-4">
    <Suspense fallback={<p role="status" className="text-sm text-slate-600">Loading resource counts…</p>}>
      <Summary client={client} />
    </Suspense>
    <nav aria-label="Shuttle management sections" className="flex gap-1 border-b border-slate-200 sm:gap-3">
      {tabs.map(({ id, title }) => <Link key={id} href={"/admin/shuttle?tab=" + id}
        aria-current={id === selected ? "page" : undefined}
        className={cn("border-b-2 px-3 py-2 text-sm font-medium sm:px-4",
          id === selected ? "border-teal-700 text-teal-800" : "border-transparent text-slate-600 hover:text-slate-900")}>
        {title}
      </Link>)}
    </nav>
    <Suspense key={selected} fallback={<p role="status" className="text-sm text-slate-600">Loading {selected}…</p>}>
      {selected === "drivers" ? <DriversTab client={client} /> : selected === "vehicles" ? <VehiclesTab client={client} /> : <RoutesTab client={client} />}
    </Suspense>
  </div>;
}

export default function ShuttleManagementPage({ searchParams }: { searchParams: Query }) {
  return <>
    <PageHeader title="Shuttle Management" description="Manage shuttle routes, drivers and fleet resources." />
    <Suspense fallback={<p role="status" className="text-sm text-slate-600">Loading shuttle management…</p>}>
      <ShuttleManagement searchParams={searchParams} />
    </Suspense>
  </>;
}
