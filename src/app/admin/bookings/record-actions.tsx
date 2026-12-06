"use client";

import { useActionState, useId, useRef, useState } from "react";
import { updateBookingRecord } from "./actions";

type Operation = "editReference" | "delete";
const secondary = "rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold";
const destructive = "rounded-lg border border-red-300 bg-white px-4 py-2.5 text-sm font-semibold text-red-700";

function RecordForm({ id, version, reference, operation, close }: {
  id: string; version: string; reference: string; operation: Operation; close: () => void;
}) {
  const [error, submit, pending] = useActionState(updateBookingRecord.bind(null, id, version, operation), "");
  const deleting = operation === "delete";
  const [value, setValue] = useState(deleting ? "" : reference);
  return (
    <form action={submit} aria-busy={pending} className="space-y-4">
      <p className="text-sm text-slate-700">
        {deleting
          ? "This permanently removes the booking, payments, parking vehicles and shuttle assignments from AmanVilla. The audit log retains a record. This action cannot be undone here."
          : "Enter a new number, such as 212 or AVP-000212. The old reference will still find this booking."}
      </p>
      <label className="block text-sm font-medium">
        {deleting ? <>Type <strong>{reference}</strong> to confirm</> : "New booking number"}
        <input autoComplete="off" maxLength={23} name="reference" required value={value} disabled={pending}
          onChange={event => setValue(event.target.value)}
          className="mt-1.5 min-h-11 w-full rounded-lg border border-slate-300 px-3" />
      </label>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={secondary + " disabled:opacity-60"} onClick={close} disabled={pending}>Cancel</button>
        <button type="submit" disabled={pending || (deleting && value.trim().toUpperCase() !== reference)}
          className={"rounded-lg px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60 " + (deleting ? "bg-red-700" : "bg-teal-700")}>
          {deleting ? (pending ? "Deleting…" : "Permanently delete booking") : (pending ? "Saving…" : "Save booking number")}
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
