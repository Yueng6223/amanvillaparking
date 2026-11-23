import Link from "next/link";
import { Badge, Card, PageHeader, Table } from "@/components/ui";
import { AssignmentList, AvailabilityCheck, Unavailability, VehicleEditor } from "@/components/resources/management";
import { VehicleSelector } from "@/components/resources/selectors";
import { isUuid } from "@/lib/admin-bookings/input";
import { requirePageRole } from "@/lib/auth/authorize";
import { readDateTime } from "@/lib/booking/validation";
import { readDispatchResources } from "@/lib/resources/dispatch";
import { resourceInterval, type ResourceDetail, type ResourceOption, type Vehicle } from "@/lib/resources/model";

type Query = Record<string, string | string[] | undefined>;
const path = "/admin/vehicles";

export default async function VehiclesPage({ searchParams }: { searchParams: Promise<Query> }) {
  const client = await requirePageRole("admin");
  const query = await searchParams;
  const requested = typeof query.vehicle === "string" && isUuid(query.vehicle) ? query.vehicle : null;
  const start = readDateTime(name => query[name], "start");
  const end = readDateTime(name => query[name], "end");
  const interval = resourceInterval(start, end);
  const [list, record, availability] = await Promise.all([
    client.from("shuttle_vehicles").select("id, name, registration_number, vehicle_type, passenger_capacity, large_suitcase_capacity, is_active").order("name"),
    requested ? client.rpc("admin_resource_detail", { p_kind: "vehicle", p_id: requested }) : null,
    requested && interval ? readDispatchResources(client, interval, { kind: "vehicle", resourceId: requested }) : null,
  ]);
  const vehicles = (list.data ?? []) as Vehicle[];
  const detail = record?.data as ResourceDetail<Vehicle> | null | undefined;
  const options: ResourceOption[] = vehicles.map(vehicle => ({
    id: vehicle.id, name: vehicle.name, detail: vehicle.registration_number, issue: vehicle.is_active ? null : "inactive",
    passenger_capacity: vehicle.passenger_capacity, large_suitcase_capacity: vehicle.large_suitcase_capacity,
  }));

  return (
    <>
      <PageHeader title="Shuttle vehicles" description="Manage fleet capacity, maintenance, and assignments. Passenger seats exclude the driver." />
      <div className="space-y-4">
        <Card className="p-4 sm:p-5">
          <details>
            <summary className="cursor-pointer font-semibold">Add a vehicle</summary>
            <div className="mt-3"><VehicleEditor /></div>
          </details>
        </Card>
        <Card className="space-y-3 p-4 sm:p-5">
          <h2 className="font-semibold">Fleet</h2>
          {list.error ? <p role="alert">Could not load the fleet. Refresh to try again.</p>
          : vehicles.length === 0 ? <p className="text-sm">No vehicles found.</p>
          : (
            <>
              <form method="get" action={path} className="flex flex-wrap items-end gap-3">
                <VehicleSelector name="vehicle" options={options} defaultValue={requested ?? ""} allowUnavailable required />
                <button className="min-h-10 rounded-lg border px-4 text-sm font-medium">Open vehicle</button>
              </form>
              <Table headers={["Vehicle", "Plate", "Type", "Passengers", "Large suitcases", "Status"]}
                rows={vehicles.map(vehicle => [
                  <Link key={vehicle.id} href={path + "?vehicle=" + vehicle.id + "#vehicle-details"} className="font-semibold text-teal-800 underline">{vehicle.name}</Link>,
                  vehicle.registration_number, vehicle.vehicle_type, vehicle.passenger_capacity, vehicle.large_suitcase_capacity,
                  <Badge key="status" tone={vehicle.is_active ? "teal" : "slate"}>{vehicle.is_active ? "Active" : "Inactive"}</Badge>,
                ])} />
            </>
          )}
        </Card>
        {requested && !detail && <p role="alert">Could not load the selected vehicle.</p>}
        {detail && <section id="vehicle-details" className="scroll-mt-6 space-y-4" key={detail.resource.id}>
          <Card className="space-y-3 p-4 sm:p-5"><h2 className="font-semibold">{detail.resource.name}</h2><VehicleEditor vehicle={detail.resource} /></Card>
          <AvailabilityCheck path={path} start={start} end={end} attempted={!!(start || end)} option={availability?.vehicles[0]} vehicle={detail.resource.id} />
          <Unavailability kind="vehicle" id={detail.resource.id} blocks={detail.blocks} />
          <AssignmentList title="Upcoming shuttle assignments" assignments={detail.upcoming} />
          <AssignmentList title="Assignment history" assignments={detail.history} />
        </section>}
      </div>
    </>
  );
}
