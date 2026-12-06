import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Badge, Card, PageHeader, Table } from "@/components/ui";
import { requirePageRole } from "@/lib/auth/authorize";
import { isCalendarDate } from "@/lib/parking/calendar";
import { allPaymentMethods, paymentKinds, reviewLabels, type PaymentRecord } from "@/lib/payments/model";
import { formatMyr } from "@/lib/payments/money";

export const metadata: Metadata = { title: "Payments | AmanVilla Parking" };

type Query = Record<string, string | string[] | undefined>;
const path = "/admin/payments";
const input = "mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm";

function value(query: Query, key: string) {
  const raw = query[key];
  return typeof raw === "string" ? raw.trim() : "";
}

function Filter({ label, name, selected, options }: {
  label: string; name: string; selected: string; options: Record<string, string>;
}) {
  return <label className="text-sm font-medium">{label}
    <select className={input} name={name} defaultValue={selected}>
      <option value="">All</option>
      {Object.entries(options).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>
  </label>;
}

async function PaymentResults({ searchParams }: { searchParams: Promise<Query> }) {
  const client = await requirePageRole("admin");
  const query = await searchParams;
  const dates = [value(query, "from"), value(query, "to")].map(date => isCalendarDate(date) ? date : "");
  const [from, to] = dates;
  const rawMethod = value(query, "method");
  const rawStatus = value(query, "status");
  const method = Object.hasOwn(allPaymentMethods, rawMethod) ? rawMethod : "";
  const status = Object.hasOwn(reviewLabels, rawStatus) ? rawStatus : "";
  const booking = value(query, "booking").slice(0, 120);
  const rawPage = value(query, "page");
  const page = /^\d{1,7}$/.test(rawPage) ? Math.max(1, Math.min(1000000, Number(rawPage))) : 1;
  const invalidRange = from && to && from > to;
  const result = invalidRange ? null : await client.rpc("admin_list_payments", {
    p_from: from || null, p_to: to || null, p_method: method || null, p_status: status || null,
    p_booking: booking || null, p_page: page,
  });
  const data = result?.data as { total: number; records: PaymentRecord[] } | null | undefined;
  const lastPage = Math.max(1, Math.ceil((data?.total ?? 0) / 25));

  function pageHref(target: number) {
    const params = new URLSearchParams();
    for (const [key, text] of Object.entries({ from, to, method, status, booking })) {
      if (text) params.set(key, text);
    }
    if (target !== 1) params.set("page", String(target));
    return path + (params.size ? "?" + params.toString() : "");
  }

  return (
    <>
      <PageHeader title="Payments" description="Review the MYR transaction ledger. Open a booking to record or verify entries." />
      <Card className="mb-5 p-4 sm:p-5">
        <form method="get" action={path} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <label className="text-sm font-medium sm:col-span-2">Booking reference or ID
            <input className={input} name="booking" maxLength={120} defaultValue={booking} placeholder="AVP-000212" />
          </label>
          <label className="text-sm font-medium">Payment date from<input className={input} name="from" type="date" defaultValue={from} /></label>
          <label className="text-sm font-medium">Payment date through<input className={input} name="to" type="date" defaultValue={to} /></label>
          <Filter label="Method" name="method" options={allPaymentMethods} selected={method} />
          <Filter label="Verification status" name="status" options={reviewLabels} selected={status} />
          <div className="flex items-end gap-3">
            <button className="min-h-10 rounded-lg bg-teal-700 px-4 text-sm font-semibold text-white">Apply filters</button>
            <Link href={path} className="mb-2.5 text-sm text-teal-800 underline">Clear</Link>
          </div>
        </form>
      </Card>
      {invalidRange ? <p role="alert">The end date must be on or after the start date.</p>
      : !data ? <p role="alert">Payments could not be loaded. Refresh to try again.</p>
      : (
        <Card>
          {data.records.length === 0 ? <p className="p-5 text-sm">No payment records found on this page.</p> : (
            <Table headers={["Booking", "Date (MYT)", "Type", "Amount", "Method", "Reference", "Verification"]}
              rows={data.records.map(record => [
                <Link key={record.id} href={"/admin/bookings/" + record.booking_id + "#payment-" + record.id} className="font-semibold text-teal-800 underline">{record.booking_reference ?? "View booking"}</Link>,
                record.payment_date ?? "Date unknown", paymentKinds[record.kind], formatMyr(record.amount), allPaymentMethods[record.method],
                record.reference ?? "—", <Badge key="status" tone={record.verification_status === "verified" && !record.is_reversed ? "teal" : "slate"}>
                  {record.is_reversed ? "Reversed" : reviewLabels[record.verification_status]}
                </Badge>,
              ])} />
          )}
          <nav className="flex flex-wrap items-center justify-between gap-3 border-t p-4 text-sm" aria-label="Payment pages">
            <p>{data.total} {data.total === 1 ? "entry" : "entries"} · Page {page} of {lastPage}</p>
            <div className="flex gap-4">
              {page > 1 && <Link className="text-teal-800 underline" href={pageHref(Math.min(page - 1, lastPage))}>Previous</Link>}
              {page < lastPage && <Link className="text-teal-800 underline" href={pageHref(page + 1)}>Next</Link>}
            </div>
          </nav>
        </Card>
      )}
    </>
  );
}

export default function PaymentsPage({ searchParams }: { searchParams: Promise<Query> }) {
  return <Suspense fallback={<Card className="p-5"><p role="status">Loading payments…</p></Card>}>
    <PaymentResults searchParams={searchParams} />
  </Suspense>;
}
