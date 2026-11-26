import Link from "next/link";
import type { ReactNode } from "react";
import { DateTimeFields, TimeSelect } from "@/components/date-time-fields";
import { Badge, Card, Table } from "@/components/ui";
import { displayDate, localInputDate } from "@/lib/admin-bookings/model";
import {
  daysOfWeek, resourceIssues, type Block, type Driver, type ResourceKind, type ResourceOption,
  type ScheduledAssignment, type Shift, type Vehicle, type VehicleCapacityProfile,
} from "@/lib/resources/model";
import { ResourceForm } from "./resource-form";

const input = "mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const grid = "grid gap-3 sm:grid-cols-2";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block text-sm font-medium">{label}{children}</label>;
}

export function DriverEditor({ driver }: { driver?: Driver }) {
  return (
    <ResourceForm kind="driver" id={driver?.id} operation="save" label={driver ? "Save driver" : "Add driver"} confirmDeactivation={driver?.is_active}>
      <div className={grid}>
        <Field label="Full name"><input className={input} name="name" defaultValue={driver?.full_name ?? ""} minLength={2} maxLength={120} required /></Field>
        <Field label="Phone (optional)"><input className={input} name="phone" type="tel" defaultValue={driver?.phone ?? ""} maxLength={30} /></Field>
        <Field label="Licence number"><input className={input} name="licence" defaultValue={driver?.licence_number ?? ""} maxLength={60} required /></Field>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={driver?.is_active ?? true} /> Active driver</label>
      {driver && <p className="text-sm text-slate-600">Deactivation disables linked login access and flags upcoming assignments for review.</p>}
    </ResourceForm>
  );
}

export function VehicleEditor({ vehicle }: { vehicle?: Vehicle }) {
  return (
    <ResourceForm kind="vehicle" id={vehicle?.id} operation="save" label={vehicle ? "Save vehicle" : "Add vehicle"} confirmDeactivation={vehicle?.is_active}>
      <div className={grid}>
        <Field label="Vehicle name"><input className={input} name="name" defaultValue={vehicle?.name ?? ""} maxLength={120} required /></Field>
        <Field label="Registration plate"><input className={input} name="plate" defaultValue={vehicle?.registration_number ?? ""} maxLength={24} required /></Field>
        <Field label="Vehicle type"><input className={input} name="type" defaultValue={vehicle?.vehicle_type ?? ""} placeholder="Van, sedan, minibus" maxLength={80} required /></Field>
        <Field label="Passenger capacity (excluding driver)"><input className={input} name="passengers" type="number" min={1} max={32767} step={1} defaultValue={vehicle?.passenger_capacity} required /></Field>
        <Field label="Large-suitcase capacity"><input className={input} name="suitcases" type="number" min={0} max={32767} step={1} defaultValue={vehicle?.large_suitcase_capacity ?? 0} required /></Field>
        <Field label="Small-suitcase capacity"><input className={input} name="smallSuitcases" type="number" min={0} max={32767} step={1} defaultValue={vehicle?.small_suitcase_capacity ?? 0} required /></Field>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={vehicle?.is_active ?? true} /> Active vehicle</label>
    </ResourceForm>
  );
}

function CapacityProfileForm({ vehicleId, profile }: { vehicleId: string; profile?: VehicleCapacityProfile }) {
  return <ResourceForm kind="vehicle" id={vehicleId} operation="profile" label={profile ? "Save profile" : "Add profile"} reset={!profile}>
    <input type="hidden" name="entry" value={profile?.id ?? ""} />
    <div className={grid}>
      <Field label="Profile name"><input className={input} name="name" maxLength={80} defaultValue={profile?.name} required /></Field>
      <Field label="Passengers (excluding driver)"><input className={input} name="passengers" type="number" min={1} max={32767} defaultValue={profile?.passenger_capacity} required /></Field>
      <Field label="Large suitcases"><input className={input} name="suitcases" type="number" min={0} max={32767} defaultValue={profile?.large_suitcase_capacity ?? 0} required /></Field>
      <Field label="Small suitcases"><input className={input} name="smallSuitcases" type="number" min={0} max={32767} defaultValue={profile?.small_suitcase_capacity ?? 0} required /></Field>
    </div>
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={profile?.is_active ?? true} /> Active profile</label>
  </ResourceForm>;
}

export function CapacityProfiles({ vehicleId, profiles }: { vehicleId: string; profiles: VehicleCapacityProfile[] | null }) {
  return <Card className="space-y-3 p-4 sm:p-5">
    <h2 className="font-semibold">Capacity profiles</h2>
    <p className="text-sm text-slate-600">Standard uses the capacities in Vehicle details. Choose one profile for each vehicle on a trip.</p>
    {profiles ? <>
      {profiles.filter(profile => profile.name !== "Standard").map(profile => <details key={profile.id} className="rounded-lg border p-3">
        <summary className="cursor-pointer text-sm font-medium">{profile.name} · {profile.is_active ? "Active" : "Inactive"}
          {" · "}{profile.passenger_capacity} seats, {profile.large_suitcase_capacity} large, {profile.small_suitcase_capacity} small</summary>
        <div className="mt-3"><CapacityProfileForm vehicleId={vehicleId} profile={profile} /></div>
      </details>)}
      <details className="rounded-lg border p-3">
        <summary className="cursor-pointer text-sm font-medium">Add capacity profile</summary>
        <div className="mt-3"><CapacityProfileForm vehicleId={vehicleId} /></div>
      </details>
    </> : <p role="alert" className="text-sm text-red-700">Capacity profiles could not be loaded.</p>}
  </Card>;
}

function shiftTime(value?: string) {
  return value?.endsWith(":00") && value.length === 8 ? value.slice(0, 5) : value ?? "";
}

function ShiftEditor({ driverId, shift }: { driverId: string; shift?: Shift }) {
  return (
    <ResourceForm kind="driver" id={driverId} operation="shift" label={shift ? "Save shift" : "Add shift"} reset={!shift}>
      <input type="hidden" name="entry" value={shift?.id ?? ""} />
      <div className={grid}>
        <Field label="Working day">
          <select className={input} name="day" defaultValue={shift?.day_of_week ?? 1}>
            {daysOfWeek.map((day, index) => <option key={day} value={index}>{day}</option>)}
          </select>
        </Field>
        <Field label="Starts (24-hour time)"><TimeSelect className={input} name="shiftStart" defaultValue={shiftTime(shift?.start_time)} required /></Field>
        <Field label="Ends (24-hour time)"><TimeSelect className={input} name="shiftEnd" defaultValue={shiftTime(shift?.end_time)} allowEndOfDay required /></Field>
        <Field label="Effective from (optional)"><input className={input} name="from" type="date" defaultValue={shift?.effective_from ?? ""} /></Field>
        <Field label="Effective through (optional)"><input className={input} name="to" type="date" defaultValue={shift?.effective_to ?? ""} /></Field>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={shift?.is_active ?? true} /> Active rule</label>
    </ResourceForm>
  );
}

export function WorkingHours({ driverId, shifts }: { driverId: string; shifts: Shift[] }) {
  return (
    <Card className="space-y-3 p-4 sm:p-5">
      <h2 className="font-semibold">Working days and hours</h2>
      <p className="text-sm text-slate-600">Use Malaysia time. An end time earlier than the start continues into the next day. Use 24:00 for an end at midnight.</p>
      {shifts.map(shift => (
        <details key={shift.id} className="rounded-lg border p-3">
          <summary className="cursor-pointer text-sm font-medium">{daysOfWeek[shift.day_of_week]} {shiftTime(shift.start_time)} to {shiftTime(shift.end_time)}
            {shift.effective_from && " · From " + shift.effective_from}{shift.effective_to && " through " + shift.effective_to}
            {!shift.is_active && " · Inactive"}</summary>
          <div className="mt-3"><ShiftEditor driverId={driverId} shift={shift} /></div>
        </details>
      ))}
      <details className="rounded-lg border p-3">
        <summary className="cursor-pointer text-sm font-medium">Add working hours</summary>
        <div className="mt-3"><ShiftEditor driverId={driverId} /></div>
      </details>
    </Card>
  );
}

function BlockEditor({ kind, id, block }: { kind: ResourceKind; id: string; block?: Block }) {
  return (
    <ResourceForm kind={kind} id={id} operation="block" label={block ? "Save period" : "Record period"} reset={!block}>
      <input type="hidden" name="entry" value={block?.id ?? ""} />
      <div className={grid}>
        <DateTimeFields label="Starts (MYT)" className={input} name="start" defaultValue={localInputDate(block?.unavailable_start_at)} required />
        <DateTimeFields label="Ends (MYT)" className={input} name="end" defaultValue={localInputDate(block?.unavailable_end_at)} required />
      </div>
      <Field label="Reason"><textarea className={input} name="reason" maxLength={500} rows={2} defaultValue={block?.reason ?? ""} required /></Field>
    </ResourceForm>
  );
}

export function Unavailability({ kind, id, blocks }: { kind: ResourceKind; id: string; blocks: Block[] }) {
  return (
    <Card className="space-y-3 p-4 sm:p-5">
      <h2 className="font-semibold">{kind === "driver" ? "Leave and unavailability" : "Maintenance and unavailability"}</h2>
      {blocks.map(block => (
        <details className="rounded-lg border p-3" key={block.id}>
          <summary className="cursor-pointer text-sm font-medium">{displayDate(block.unavailable_start_at)} to {displayDate(block.unavailable_end_at)}
            {block.cancelled_at && " · Withdrawn"}</summary>
          <div className="mt-3 space-y-3">
            {block.cancelled_at ? <p className="text-sm">{block.reason}</p> : <>
              <BlockEditor kind={kind} id={id} block={block} />
              <ResourceForm kind={kind} id={id} operation="cancelBlock" label="Withdraw period">
                <input type="hidden" name="entry" value={block.id} />
              </ResourceForm>
            </>}
          </div>
        </details>
      ))}
      <details className="rounded-lg border p-3">
        <summary className="cursor-pointer text-sm font-medium">Add unavailable period</summary>
        <div className="mt-3"><BlockEditor kind={kind} id={id} /></div>
      </details>
    </Card>
  );
}

export function AvailabilityCheck({ path, start, end, option, attempted }: {
  path: string; start: string; end: string; option?: ResourceOption; attempted: boolean;
}) {
  return (
    <Card className="space-y-3 p-4 sm:p-5">
      <h2 className="font-semibold">Check availability</h2>
      <form method="get" action={path} className={grid}>
        <DateTimeFields label="Scheduled start (MYT)" className={input} name="start" defaultValue={start} required />
        <DateTimeFields label="Scheduled end (MYT)" className={input} name="end" defaultValue={end} required />
        <button className="min-h-10 justify-self-start rounded-lg border border-slate-300 px-4 text-sm font-medium">Check interval</button>
      </form>
      {attempted && (option ? <p role="status"><Badge tone={option.issue ? "amber" : "teal"}>{option.issue ? resourceIssues[option.issue] : "Available for the complete interval"}</Badge></p>
        : <p className="text-sm text-red-700" role="alert">Availability could not be checked. Enter a valid start and later end time.</p>)}
    </Card>
  );
}

export function AssignmentList({ title, assignments }: { title: string; assignments: ScheduledAssignment[] }) {
  return (
    <Card className="space-y-3 p-4 sm:p-5">
      <h2 className="font-semibold">{title}</h2>
      {assignments.length === 0 ? <p className="text-sm text-slate-600">No assigned jobs in this list.</p> : (
        <Table headers={["Booking", "Trip", "Scheduled start", "Scheduled end", "Status"]} rows={assignments.map(assignment => [
          <Link href={"/admin/bookings/" + assignment.booking_id} key="booking" className="font-semibold text-teal-800 underline">{assignment.reference ?? "View booking"}</Link>,
          assignment.pickup_location + " to " + assignment.destination,
          displayDate(assignment.scheduled_pickup_at), displayDate(assignment.expected_end_at),
          <div key="status" className="space-y-1">
            <p className="capitalize">{assignment.released_at ? "Released" : assignment.status.replaceAll("_", " ")}</p>
            {assignment.issue && <Badge tone="amber">Reassignment needed · {resourceIssues[assignment.issue]}</Badge>}
          </div>,
        ])} />
      )}
    </Card>
  );
}
