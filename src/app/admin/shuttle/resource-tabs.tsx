import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Card } from "@/components/ui";
import { DriverEditor, VehicleEditor } from "@/components/resources/management";
import { ActiveBadge, actionButton, ManagementTable } from "./management-table";
import { AddResource } from "./management-modal";

const nameLink = "font-semibold text-teal-800 underline";

export async function DriversTab({ client }: { client: SupabaseClient }) {
  const { data, error } = await client.from("drivers")
    .select("id,full_name,phone,licence_number,is_active,profile_id").order("full_name").order("id");

  return <Card>
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
      <div>
        <h2 className="font-semibold">Driver roster</h2>
        <p className="mt-0.5 text-sm text-slate-600">Manage driver details and login access. Check availability from each driver’s details.</p>
      </div>
      <AddResource label="Add driver"><DriverEditor /></AddResource>
    </div>
    {error ? <p role="alert" className="border-t border-slate-200 px-4 py-3 text-sm text-red-700">Could not load the driver roster. Refresh to try again.</p>
      : !data.length ? <p className="border-t border-slate-200 px-4 py-3 text-sm text-slate-600">No drivers have been registered.</p>
      : <ManagementTable label="Driver roster" headers={["Driver name", "Phone number", "Licence", "Status", "Login access", "Actions"]}
        rows={data.map(driver => {
          const href = "/admin/drivers/" + driver.id;
          return { id: driver.id, cells: [
            <Link key="name" href={href} className={nameLink}>{driver.full_name}</Link>,
            driver.phone ?? "—", driver.licence_number,
            <ActiveBadge key="status" active={driver.is_active} />,
            driver.profile_id ? "Account linked" : "No login linked",
            <Link key="details" href={href} aria-label={"View details for " + driver.full_name} className={actionButton}>View details</Link>,
          ] };
        })} />}
  </Card>;
}

export async function VehiclesTab({ client }: { client: SupabaseClient }) {
  const { data, error } = await client.from("shuttle_vehicles")
    .select("id,name,registration_number,vehicle_type,passenger_capacity,large_suitcase_capacity,small_suitcase_capacity,is_active").order("name").order("id");

  return <Card>
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
      <div>
        <h2 className="font-semibold">Shuttle fleet</h2>
        <p className="mt-0.5 text-sm text-slate-600">Passenger capacity excludes the driver.</p>
      </div>
      <AddResource label="Add vehicle"><VehicleEditor /></AddResource>
    </div>
    {error ? <p role="alert" className="border-t border-slate-200 px-4 py-3 text-sm text-red-700">Could not load the fleet. Refresh to try again.</p>
      : !data.length ? <p className="border-t border-slate-200 px-4 py-3 text-sm text-slate-600">No vehicles have been registered.</p>
      : <ManagementTable label="Shuttle fleet" headers={["Vehicle name", "Registration plate", "Vehicle type", "Passenger capacity", "Luggage capacity", "Status", "Actions"]}
        rows={data.map(vehicle => {
          const href = "/admin/vehicles/" + vehicle.id;
          return { id: vehicle.id, cells: [
            <Link key="name" href={href} className={nameLink}>{vehicle.name}</Link>,
            vehicle.registration_number, vehicle.vehicle_type, vehicle.passenger_capacity,
            <span key="luggage">{vehicle.large_suitcase_capacity} large · {vehicle.small_suitcase_capacity ?? 0} small suitcases</span>,
            <ActiveBadge key="status" active={vehicle.is_active} />,
            <Link key="details" href={href} aria-label={"View details for " + vehicle.name} className={actionButton}>View details</Link>,
          ] };
        })} />}
  </Card>;
}
