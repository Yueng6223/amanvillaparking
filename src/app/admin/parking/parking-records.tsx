import Link from "next/link";
import { Card, PrimaryButton } from "@/components/ui";
import { basePath as bookingPath, displayDate, parkingLabels } from "@/lib/admin-bookings/model";
import { requirePageRole } from "@/lib/auth/authorize";
import { isCalendarDate } from "@/lib/parking/calendar";
import type { Reservation } from "@/lib/parking/model";

type Records = {
  total: number;
  vehicles: number;
  page_size: number;
  rows: (Pick<Reservation, "id" | "reference" | "customer" | "parking_type"> & {
    plates: string[];
    entry_at: string;
    exit_at: string | null;
  })[];
};

const input = "mt-1 block h-10 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm font-normal";
const path = "/admin/parking";
const shortDate = new Intl.DateTimeFormat("en-MY", { dateStyle: "medium", timeZone: "UTC" });
const format = (value: string) => shortDate.format(new Date(value + "T00:00:00Z"));

export async function ParkingRecords({ day, query }: {
  day: string; query: Record<string, string | string[] | undefined>;
}) {
  const client = await requirePageRole("admin");
  const filtered = query.from !== undefined || query.to !== undefined || query.view !== undefined;
  const from = filtered ? (typeof query.from === "string" ? query.from : "") : day;
  const to = filtered ? (typeof query.to === "string" ? query.to : "") : day;
  const actual = query.view === "actual";
  const page = typeof query.page === "string" && /^[1-9]\d{0,8}$/.test(query.page) ? Number(query.page) : 1;
  const invalid = !isCalendarDate(from) || !isCalendarDate(to) ? "Choose valid start and end dates."
    : from > to ? "The end date must be on or after the start date." : null;
  const { data, error } = invalid ? { data: null, error: null } : await client.rpc("admin_parking_records", {
    p_from: from, p_to: to, p_actual: actual, p_page: page,
  });
  const records = data as Records | null;
  const pages = records ? Math.ceil(records.total / records.page_size) : 0;
  const params = new URLSearchParams({ day, from, to, view: actual ? "actual" : "confirmed" });
  const pageLink = (n: number) => path + "?" + params + "&page=" + n + "#parking-records";

  return <div id="parking-records" className="scroll-mt-16 lg:scroll-mt-6">
    <Card className="space-y-4 p-4 sm:p-5">
      <h3 className="font-semibold">Parking records</h3>
      <form key={params.toString()} action={path + "#parking-records"} method="get"
        className="grid grid-cols-2 items-end gap-3 text-sm font-medium md:flex md:flex-wrap">
        <input type="hidden" name="day" value={day} />
        <label className="min-w-0">From<input className={input} type="date" name="from" required defaultValue={from} /></label>
        <label className="min-w-0">To<input className={input} type="date" name="to" required defaultValue={to} /></label>
        <label className="col-span-2">Show
          <select className={input} name="view" defaultValue={actual ? "actual" : "confirmed"}>
            <option value="confirmed">Confirmed reservations</option>
            <option value="actual">Actual stays</option>
          </select>
        </label>
        <PrimaryButton type="submit">Apply filter</PrimaryButton>
        <Link href={path + "?day=" + day + "#parking-records"} className="py-2 text-center text-teal-800 underline">Reset</Link>
      </form>
      <p className="text-sm text-slate-600">Includes any stay overlapping these dates in Malaysia time. The calendar and daily totals stay on the selected day.</p>
      {invalid || error || !records ? <p role="alert" className="text-sm text-red-700">{invalid ?? "Parking records could not be loaded. Try again."}</p> :
        <details open={filtered}>
          <summary className="cursor-pointer rounded font-semibold focus-visible:outline-2 focus-visible:outline-teal-700">
            {actual ? "Actual stays" : "Confirmed reservations occupying spaces"}
            <span className="ml-2 text-sm font-normal text-slate-600">
              {format(from)}{from !== to && " – " + format(to)} · {records.total} {records.total === 1 ? "booking" : "bookings"} · {records.vehicles} {records.vehicles === 1 ? "vehicle" : "vehicles"}
            </span>
          </summary>
          {actual && <p className="mt-2 text-sm text-slate-600">Based on staff check-ins and check-outs for each booking. A missing check-out counts through now.</p>}
          <div className="mt-3">
            {!records.rows.length ? <p className="text-sm text-slate-600">{records.total ? "No records on this page."
              : actual ? "No recorded stays in this date range." : "No confirmed reservations in this date range."}</p> :
              <StayTable actual={actual} rows={records.rows} />}
          </div>
          {(pages > 1 || page > 1) && <nav aria-label="Parking records" className="mt-3 flex gap-4 text-sm">
            {page > 1 && <Link className="text-teal-800 underline" href={pageLink(Math.min(page - 1, pages || 1))}>Previous</Link>}
            {page <= pages && <span>Page {page} of {pages}</span>}
            {page < pages && <Link className="text-teal-800 underline" href={pageLink(page + 1)}>Next</Link>}
          </nav>}
        </details>}
    </Card>
  </div>;
}

function StayTable({ rows, actual }: { rows: Records["rows"]; actual: boolean }) {
  const headers = ["Booking", "Customer", "Number Plate", "Parking", "Spaces",
    actual ? "Actual check-in" : "Scheduled check-in", actual ? "Actual check-out" : "Scheduled check-out"];
  return <div className="overflow-x-auto">
    <table className="w-full text-left text-sm text-slate-700 max-md:block">
      <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500 max-md:sr-only">
        <tr>{headers.map(label => <th key={label} scope="col" className="px-3 py-3 font-medium">{label}</th>)}</tr>
      </thead>
      <tbody className="divide-y divide-slate-200 max-md:block">
        {rows.map(row => <tr key={row.id} className="hover:bg-slate-50 max-md:block max-md:py-3">
          {[
            <Link key="booking" href={bookingPath + "/" + row.id} className="font-semibold text-teal-800 underline">{row.reference ?? "View booking"}</Link>,
            row.customer ?? "—", row.plates.join(", "), parkingLabels[row.parking_type], row.plates.length,
            displayDate(row.entry_at), row.exit_at ? displayDate(row.exit_at) : "No check-out recorded",
          ].map((value, index) => <td key={headers[index]} className="max-md:grid max-md:grid-cols-[40%_1fr] max-md:gap-2 max-md:py-1 md:px-3 md:py-4">
            <span aria-hidden="true" className="text-slate-500 md:hidden">{headers[index]}</span>
            <span className="wrap-anywhere">{value}</span>
          </td>)}
        </tr>)}
      </tbody>
    </table>
  </div>;
}
