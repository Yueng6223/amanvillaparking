import Link from "next/link";
import { Badge, Card, PageHeader, Table } from "@/components/ui";
import { requirePageRole } from "@/lib/auth/authorize";
import { listFilters } from "@/lib/admin-bookings/input";
import { basePath, displayDate, parkingLabels, paymentLabels, sortLabels, staffingLabels, statusLabels, type BookingRow } from "@/lib/admin-bookings/model";

type Query = Record<string, string | string[] | undefined>;
const input = "mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm";

function Filter({ label, name, selected, options, all = true }: {
  label: string; name: string; selected: string | null; options: Record<string, string>; all?: boolean;
}) {
  return (
    <label className="text-sm font-medium">{label}
      <select className={input} name={name} defaultValue={selected ?? ""}>
        {all && <option value="">All</option>}
        {Object.entries(options).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </label>
  );
}

function pageLink(query: Query, page: number) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (key !== "page" && typeof value === "string" && value) params.set(key, value);
  }
  if (page > 1) params.set("page", String(page));
  return basePath + (params.size ? "?" + params.toString() : "");
}

export default async function BookingsPage({ searchParams }: { searchParams: Promise<Query> }) {
  const client = await requirePageRole("admin");
  const query = await searchParams;
  const filters = listFilters(query);
  const reversed = filters.p_from && filters.p_to && filters.p_from > filters.p_to;
  const result = reversed ? null : await client.rpc("admin_list_bookings", filters);
  const data = result?.data as { total: number; rows: BookingRow[] } | null | undefined;
  const page = filters.p_page;
  const pageCount = Math.max(1, Math.ceil((data?.total ?? 0) / 25));

  return (
    <>
      <PageHeader title="Bookings" description="Manage parking and shuttle reservations. Dates are shown in Malaysia time."
        action={<div className="flex flex-wrap gap-2">
          <a href="/api/admin/bookings/export" className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-teal-800">
            Export all bookings (CSV)
          </a>
          <Link href={basePath + "/new"} className="rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white">New booking</Link>
        </div>} />
      <Card className="mb-5 p-4 sm:p-5">
        <form action={basePath} method="GET" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <label className="text-sm font-medium sm:col-span-2">Search
            <input name="q" defaultValue={filters.p_query ?? ""} maxLength={100}
              placeholder="Reference, customer, phone or plate" className={input} />
          </label>
          <label className="text-sm font-medium">Check-in from<input name="from" type="date" className={input} defaultValue={filters.p_from ?? ""} /></label>
          <label className="text-sm font-medium">Check-in through<input name="to" type="date" className={input} defaultValue={filters.p_to ?? ""} /></label>
          <Filter label="Booking status" name="status" selected={filters.p_status} options={statusLabels} />
          <Filter label="Parking type" name="parking" selected={filters.p_parking} options={parkingLabels} />
          <Filter label="Payment status" name="payment" selected={filters.p_payment} options={paymentLabels} />
          <Filter label="Shuttle staffing" name="assignment" selected={filters.p_assignment} options={staffingLabels} />
          <Filter label="Sort by" name="sort" selected={filters.p_sort} options={sortLabels} all={false} />
          <div className="flex items-end gap-4">
            <button className="min-h-10 rounded-lg bg-teal-700 px-4 text-sm font-semibold text-white">Apply filters</button>
            <Link href={basePath} className="mb-2.5 text-sm text-teal-800 underline">Clear</Link>
          </div>
        </form>
      </Card>
      {reversed ? <p role="alert">The end date must be on or after the start date.</p>
      : !data ? <p role="alert">Bookings could not be loaded. Refresh to try again.</p>
      : (
        <Card>
          {data.rows.length === 0 ? <p className="p-5">No bookings found on this page.</p> : (
            <Table headers={["Booking", "Customer", "Check-in", "Check-out", "Spaces", "Payment", "Booking status", "Shuttle staffing"]}
              rows={data.rows.map(booking => [
                <Link key="ref" href={basePath + "/" + booking.id} className="font-semibold text-teal-800 underline">{booking.reference ?? "View booking"}</Link>,
                <div key="customer"><p>{booking.customer_name ?? "Unknown customer"}</p><p className="text-xs text-slate-500">{booking.customer_phone}</p></div>,
                displayDate(booking.parking_start_at), displayDate(booking.parking_end_at),
                <div key="spaces">{booking.spaces} {booking.parking_type && <p className="text-xs text-slate-500">{parkingLabels[booking.parking_type]}</p>}</div>,
                paymentLabels[booking.payment_status],
                <Badge key="status" tone={booking.status === "confirmed" ? "teal" : booking.status === "pending_confirmation" ? "amber" : "slate"}>
                  {statusLabels[booking.status]}
                </Badge>,
                <Badge key="staffing" tone={booking.staffing === "unassigned" || booking.staffing === "partial" ? "amber" : "slate"}>{staffingLabels[booking.staffing]}</Badge>,
              ])}
            />
          )}
          <nav aria-label="Booking pages" className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 p-4 text-sm">
            <p>{data.total} {data.total === 1 ? "booking" : "bookings"} · Page {page} of {pageCount}</p>
            <div className="flex gap-4">
              {page > 1 && <Link href={pageLink(query, Math.min(page - 1, pageCount))} className="font-medium text-teal-800 underline">Previous</Link>}
              {page < pageCount && <Link href={pageLink(query, page + 1)} className="font-medium text-teal-800 underline">Next</Link>}
            </div>
          </nav>
        </Card>
      )}
    </>
  );
}
