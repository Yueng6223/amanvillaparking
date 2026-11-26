import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Badge, Card, PageHeader } from "@/components/ui";
import { AssignmentList, AvailabilityCheck, CapacityProfiles, Unavailability, VehicleEditor } from "@/components/resources/management";
import { isUuid } from "@/lib/admin-bookings/input";
import { requirePageRole } from "@/lib/auth/authorize";
import { readDateTime } from "@/lib/booking/validation";
import { readDispatchResources } from "@/lib/resources/dispatch";
import { resourceInterval, type ResourceDetail, type Vehicle } from "@/lib/resources/model";

export const metadata: Metadata = { title: "Vehicle Details | AmanVilla Parking" };

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

async function VehicleDetails({ params, searchParams }: Props) {
  const client = await requirePageRole("admin");
  const { id } = await params;
  if (!isUuid(id)) notFound();

  const query = await searchParams;
  const start = readDateTime(name => query[name], "start");
  const end = readDateTime(name => query[name], "end");
  const interval = resourceInterval(start, end);
  const [record, availability, profiles] = await Promise.all([
    client.rpc("admin_resource_detail", { p_kind: "vehicle", p_id: id }),
    interval ? readDispatchResources(client, interval, { kind: "vehicle", resourceId: id }) : null,
    client.from("shuttle_vehicle_capacity_profiles").select("id,name,passenger_capacity,large_suitcase_capacity,small_suitcase_capacity,is_active")
      .eq("vehicle_id", id).order("name"),
  ]);
  const back = <Link href="/admin/shuttle?tab=vehicles" className="mb-3 inline-block text-sm font-medium text-teal-800 underline">Back to vehicles</Link>;
  if (record.error) return <>{back}<p role="alert">Vehicle details could not be loaded.</p></>;
  if (!record.data) notFound();
  const detail = record.data as ResourceDetail<Vehicle>;
  const vehicle = detail.resource;

  return <div id="vehicle-details">
    {back}
    <PageHeader title={vehicle.name} description={vehicle.registration_number}
      action={<Badge tone={vehicle.is_active ? "teal" : "slate"}>{vehicle.is_active ? "Active" : "Inactive"}</Badge>} />
    <div className="space-y-4">
      <Card className="space-y-3 p-4 sm:p-5"><h2 className="font-semibold">Vehicle details</h2><VehicleEditor vehicle={vehicle} /></Card>
      <CapacityProfiles vehicleId={id} profiles={profiles.error ? null : profiles.data} />
      <AvailabilityCheck path={"/admin/vehicles/" + id} start={start} end={end} attempted={!!(start || end)} option={availability?.vehicles[0]} />
      <Unavailability kind="vehicle" id={id} blocks={detail.blocks} />
      <AssignmentList title="Upcoming shuttle assignments" assignments={detail.upcoming} />
      <AssignmentList title="Assignment history" assignments={detail.history} />
    </div>
  </div>;
}

export default function VehicleDetailPage(props: Props) {
  return <Suspense fallback={<p role="status" className="text-sm text-slate-600">Loading vehicle details…</p>}>
    <VehicleDetails {...props} />
  </Suspense>;
}
