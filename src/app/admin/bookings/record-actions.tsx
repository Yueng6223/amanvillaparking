"use client";

import { useActionState, useId, useRef, useState } from "react";
import { displayDate, undoLabels, type UndoOption } from "@/lib/admin-bookings/model";
import { undoBooking, updateBookingRecord } from "./actions";

type Operation = "editReference" | "delete";
const secondary = "rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold";
const destructive = "rounded-lg border border-red-300 bg-white px-4 py-2.5 text-sm font-semibold text-red-700";

function RecordForm({ id, version, reference, operation, close }: {
  id: string; version: string; reference: string; operation: Operation; close: () => void;
}) {
  const [result, submit, pending] = useActionState(updateBookingRecord.bind(null, id, version, operation), "");
  const deleting = operation === "delete";
  const [value, setValue] = useState(deleting ? "" : reference);
  const warning = typeof result !== "string" && result.input === value.trim().toUpperCase() ? result : null;
  const [accepted, setAccepted] = useState("");
  const acknowledged = !!warning && accepted === warning.challenge;
  return (
    <form action={submit} aria-busy={pending} className="space-y-4">
      <p className="text-sm text-slate-700">
        {deleting
          ? "This removes the booking, payments and assignments. You can undo deletion from Bookings if the number and resources are still available. A private recovery copy and activity history are retained."
          : "Enter a new number, such as 212 or AVP-000212. The old reference will still find this booking."}
      </p>
      <label className="block text-sm font-medium">
        {deleting ? <>Type <strong>{reference}</strong> to confirm</> : "New booking number"}
        <input autoComplete="off" maxLength={23} name="reference" required value={value} disabled={pending}
          onChange={event => { setValue(event.target.value); setAccepted(""); }}
          className="mt-1.5 min-h-11 w-full rounded-lg border border-slate-300 px-3" />
      </label>
      {warning && <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
        <div role="alert">
          <p className="font-semibold">Duplicate booking number · {warning.number}</p>
          <p>{warning.currentCount > 0
            ? "Another booking currently uses this number."
            : warning.aliasCount > 0 ? "Another booking previously used this number and is still searchable by it."
            : "This number is reserved by a deleted booking."} Check the customer and vehicle plate before continuing.</p>
        </div>
        <label className="flex items-start gap-2 font-medium">
          <input type="checkbox" name="duplicateConfirmed" required disabled={pending} className="mt-1"
            checked={acknowledged} onChange={event => setAccepted(event.target.checked ? warning.challenge : "")} />
          I understand and want to reuse {warning.number}.
        </label>
      </div>}
      {typeof result === "string" && result && <p role="alert" className="text-sm text-red-700">{result}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={secondary + " disabled:opacity-60"} onClick={close} disabled={pending}>Cancel</button>
        <button type="submit" disabled={pending || (!!warning && !acknowledged) || (deleting && value.trim().toUpperCase() !== reference)}
          className={"rounded-lg px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60 " + (deleting ? "bg-red-700" : "bg-teal-700")}>
          {deleting ? (pending ? "Deleting…" : "Delete booking") : (pending ? "Saving…" : warning ? "Confirm duplicate number" : "Save booking number")}
        </button>
      </div>
    </form>
  );
}

export function BookingRecordActions({ id, version, reference }: { id: string; version: string; reference: string }) {
  const [operation, setOperation] = useState<Operation>("editReference");
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();

  function show(value: Operation) {
    setOperation(value);
    setOpen(true);
    dialog.current?.showModal();
  }

  return <>
    <button type="button" className={secondary + " text-teal-800"} onClick={() => show("editReference")}>Edit booking number</button>
    <button type="button" className={destructive} onClick={() => show("delete")}>Delete booking</button>
    <dialog ref={dialog} aria-labelledby={heading} onClose={() => setOpen(false)}
      onCancel={event => { if (event.currentTarget.querySelector('form[aria-busy="true"]')) event.preventDefault(); }}
      className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-lg overflow-auto rounded-xl border border-slate-200 bg-white p-5 shadow-xl backdrop:bg-slate-950/50">
      <h2 id={heading} className="mb-3 text-lg font-semibold">{operation === "delete" ? "Delete booking" : "Edit booking number"}</h2>
      {open && <RecordForm id={id} version={version} reference={reference} operation={operation} close={() => dialog.current?.close()} />}
    </dialog>
  </>;
}

export function UndoBookingAction({ option }: { option: UndoOption }) {
  const [error, action, pending] = useActionState(undoBooking.bind(null, option.token), "");
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const label = undoLabels[option.operation];
  return <>
    <button type="button" className={secondary + " text-teal-800"} onClick={() => dialog.current?.showModal()}>{label}</button>
    <dialog ref={dialog} aria-labelledby={heading} onCancel={event => { if (pending) event.preventDefault(); }}
      className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-lg overflow-auto rounded-xl border border-slate-200 bg-white p-5 shadow-xl backdrop:bg-slate-950/40">
      <form action={action} className="space-y-4">
        <h2 className="font-semibold" id={heading}>{label} for {option.reference}?</h2>
        <p className="text-sm">Reverse this action from {displayDate(option.performed_at)} (MYT). The activity history keeps a record of each change.</p>
        {!!option.later?.length && <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <p className="font-semibold">This also reverses the following later actions</p>
          <ul className="ml-5 list-disc">
            {option.later.map(operation => <li key={operation}>{undoLabels[operation]}</li>)}
          </ul>
        </div>}
        <input type="hidden" name="confirmed" value="on" />
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={secondary} disabled={pending} onClick={() => dialog.current?.close()}>Go back</button>
          <button type="submit" className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white" disabled={pending}>
            {pending ? "Restoring…" : label}
          </button>
        </div>
      </form>
    </dialog>
  </>;
}
