import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Badge, Card, PageHeader } from "@/components/ui";
import { AssignmentList, AvailabilityCheck, DriverEditor, Unavailability, WorkingHours } from "@/components/resources/management";
import { isUuid } from "@/lib/admin-bookings/input";
import { requirePageRole } from "@/lib/auth/authorize";
import { readDateTime } from "@/lib/booking/validation";
import { readDispatchResources } from "@/lib/resources/dispatch";
import { resourceInterval, type Driver, type ResourceDetail } from "@/lib/resources/model";
import { InviteDriverForm } from "../invite-form";

export const metadata: Metadata = { title: "Driver Details | AmanVilla Parking" };

type Query = Record<string, string | string[] | undefined>;

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Query> };

async function DriverDetails({ params, searchParams }: Props) {
  const client = await requirePageRole("admin");
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const query = await searchParams;
  const start = readDateTime(name => query[name], "start");
  const end = readDateTime(name => query[name], "end");
  const interval = resourceInterval(start, end);
  const [record, availability] = await Promise.all([
    client.rpc("admin_resource_detail", { p_kind: "driver", p_id: id }),
    interval ? readDispatchResources(client, interval, { kind: "driver", resourceId: id }) : null,
  ]);
  const back = <Link href="/admin/shuttle?tab=drivers" className="mb-3 inline-block text-sm font-medium text-teal-800 underline">Back to drivers</Link>;
  if (record.error) return <>{back}<p role="alert">Driver details could not be loaded.</p></>;
  if (!record.data) notFound();
  const detail = record.data as ResourceDetail<Driver>;
  const driver = detail.resource;
  return (
    <>
      {back}
      <PageHeader title={driver.full_name} description={"Licence " + driver.licence_number}
        action={<Badge tone={driver.is_active ? "teal" : "slate"}>{driver.is_active ? "Active" : "Inactive"}</Badge>} />
      <div className="space-y-4">
        <Card className="space-y-4 p-4 sm:p-5"><h2 className="font-semibold">Driver details</h2><DriverEditor driver={driver} /></Card>
        <Card className="space-y-3 p-4 sm:p-5">
          <h2 className="font-semibold">Driver login</h2>
          {driver.profile_id ? <p className="text-sm">{driver.email ?? "Driver account linked"}</p>
            : driver.is_active ? <InviteDriverForm driverId={id} />
            : <p className="text-sm text-slate-600">Reactivate this driver before sending an invitation.</p>}
        </Card>
        <AvailabilityCheck path={"/admin/drivers/" + id} start={start} end={end} attempted={!!(start || end)} option={availability?.drivers[0]} />
        <WorkingHours driverId={id} shifts={detail.shifts} />
        <Unavailability kind="driver" id={id} blocks={detail.blocks} />
        <AssignmentList title="Upcoming shuttle assignments" assignments={detail.upcoming} />
        <AssignmentList title="Schedule history" assignments={detail.history} />
      </div>
    </>
  );
}

export default function DriverDetailPage(props: Props) {
  return <Suspense fallback={<p role="status" className="text-sm text-slate-600">Loading driver details…</p>}>
    <DriverDetails {...props} />
  </Suspense>;
}
