import Link from "next/link";
import { Badge, Card } from "@/components/ui";
import { displayDate } from "@/lib/admin-bookings/model";
import { allPaymentMethods, financialLabels, paymentKinds, paymentMethods, reviewLabels, type PaymentRecord, type PaymentSummary } from "@/lib/payments/model";
import { formatMyr } from "@/lib/payments/money";
import { PaymentForm } from "./payment-form";

const paymentInput = "mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";

function Amount({ label, value }: { label: string; value?: string }) {
  return <label className="block text-sm font-medium">{label}
    <input className={paymentInput} name="amount" inputMode="decimal" pattern="[0-9]{1,10}(\.[0-9]{1,2})?" maxLength={13} placeholder="0.00" defaultValue={value} required />
  </label>;
}

function PaymentOperations({ record }: { record: PaymentRecord }) {
  const idField = <input type="hidden" name="paymentId" value={record.id} />;
  const reason = <label className="block text-sm font-medium">Reason<textarea className={paymentInput} name="reason" maxLength={500} rows={2} required /></label>;
  if (record.verification_status === "unverified") {
    return (
      <div className="flex flex-col items-start gap-3 sm:flex-row">
        <PaymentForm booking={record.booking_id} operation="verify" label="Verify entry">{idField}</PaymentForm>
        <details className="w-full max-w-sm rounded-lg border p-2">
          <summary className="cursor-pointer text-sm font-medium">Reject entry</summary>
          <div className="mt-2"><PaymentForm booking={record.booking_id} operation="reject" label="Confirm rejection">{idField}{reason}</PaymentForm></div>
        </details>
      </div>
    );
  }
  if (record.verification_status !== "verified" || record.kind === "reversal" || record.is_reversed) return null;
  return (
    <details className="max-w-sm rounded-lg border p-2">
      <summary className="cursor-pointer text-sm font-medium">Reverse incorrect entry</summary>
      <p className="my-2 text-xs text-slate-600">Use this to correct the ledger. Record a separate refund if money was returned.</p>
      <PaymentForm booking={record.booking_id} operation="reverse" label="Confirm reversal">{idField}{reason}</PaymentForm>
    </details>
  );
}

export function PaymentSection({ booking, summary, today, legacy }: { booking: string; summary: PaymentSummary | null; today: string; legacy?: boolean }) {
  if (!summary) return <Card className="space-y-2 p-5" ><h2 className="font-semibold">Payments</h2><p role="alert">Payment details could not be loaded. Refresh to try again.</p></Card>;
  return (
    <Card className="space-y-5 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Payments</h2>
        <Badge tone={summary.state === "paid" ? "teal" : summary.state === "refunded" ? "slate" : "amber"}>{financialLabels[summary.state]}</Badge>
      </div>
      <dl className="grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 text-sm sm:grid-cols-3">
        {[
          ["Booking total", summary.total], ["Verified payments", summary.received], ["Verified refunds", summary.refunded],
          ["Net verified", summary.net], ["Remaining balance", summary.balance], ["Overpayment credit", summary.credit],
        ].map(([label, value]) => <div key={label}><dt className="text-slate-600">{label}</dt><dd className="font-semibold tabular-nums">{value === null ? "Not set" : formatMyr(value)}</dd></div>)}
      </dl>

      <div className="grid gap-3 lg:grid-cols-2">
        {!legacy && <details className="rounded-lg border border-slate-200 p-3">
          <summary className="cursor-pointer font-medium">Set booking total</summary>
          <div className="mt-3">
            <PaymentForm booking={booking} operation="total" label="Save total">
              <Amount label="Total amount (MYR)" value={summary.total ?? undefined} />
              <label className="block text-sm font-medium">Reason {summary.total === null ? "(optional)" : "for changing the total"}
                <textarea className={paymentInput} name="reason" maxLength={500} rows={2} required={summary.total !== null} />
              </label>
            </PaymentForm>
          </div>
        </details>}
        <details className="rounded-lg border border-slate-200 p-3">
          <summary className="cursor-pointer font-medium">Record payment, deposit or refund</summary>
          <div className="mt-3">
            <PaymentForm booking={booking} operation="record" label="Record entry" reset>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-sm font-medium">Transaction type
                  <select className={paymentInput} name="kind">
                    <option value="payment">Payment</option><option value="deposit">Deposit</option><option value="refund">Refund</option>
                  </select>
                </label>
                <label className="block text-sm font-medium">Method
                  <select className={paymentInput} name="method">
                    {Object.entries(paymentMethods).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
                  </select>
                </label>
                <Amount label="Amount (MYR)" />
                <label className="block text-sm font-medium">Payment date (MYT)<input className={paymentInput} name="date" type="date" max={today} defaultValue={today} required /></label>
              </div>
              <label className="block text-sm font-medium">Reference number (optional)<input className={paymentInput} name="reference" maxLength={120} /></label>
              <label className="block text-sm font-medium">Remarks (optional)<textarea className={paymentInput} name="remarks" maxLength={1000} rows={2} /></label>
            </PaymentForm>
          </div>
        </details>
      </div>

      <div className="space-y-3">
        <h3 className="font-semibold">Transaction history</h3>
        {summary.records.length === 0 && <p className="text-sm text-slate-600">No transactions have been recorded.</p>}
        {summary.records.map(record => (
          <article id={"payment-" + record.id} key={record.id} className="scroll-mt-6 space-y-2 rounded-lg border border-slate-200 p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-semibold">{paymentKinds[record.kind]} · {formatMyr(record.amount)}</h4>
              <Badge tone={record.is_reversed || record.verification_status === "rejected" ? "slate" : record.verification_status === "verified" ? "teal" : "amber"}>
                {record.is_reversed ? "Reversed" : reviewLabels[record.verification_status]}
              </Badge>
            </div>
            <p>{allPaymentMethods[record.method]} · {record.payment_date ?? "Payment date unknown"}{record.reference && " · Ref " + record.reference}</p>
            {record.remarks && <p className="whitespace-pre-wrap break-words text-slate-600">{record.remarks}</p>}
            {record.verified_at && <p className="text-slate-600">Verified by {record.verifier_name ?? record.verified_by ?? "Unknown admin"} · {displayDate(record.verified_at)}</p>}
            {record.reverses_payment_id && <Link href={"#payment-" + record.reverses_payment_id} className="text-teal-800 underline">View original entry</Link>}
            <PaymentOperations record={record} />
          </article>
        ))}
      </div>
    </Card>
  );
}
