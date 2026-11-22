"use client";

import { startTransition, useActionState, useEffect, useRef, type FormEvent, type ReactNode } from "react";
import { managePayment } from "./actions";


export function PaymentForm({ booking, operation, children, label, reset = false }: {
  booking: string; operation: "total" | "record" | "verify" | "reject" | "reverse"; children?: ReactNode; label: string; reset?: boolean;
}) {
  const [result, dispatch, pending] = useActionState(managePayment.bind(null, booking), { ok: false, message: "" });
  const formRef = useRef<HTMLFormElement>(null);
  const entryId = useRef("");

  useEffect(() => {
    if (result.ok && reset) {
      formRef.current?.reset();
      entryId.current = "";
    }
  }, [result, reset]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    data.set("operation", operation);
    if (operation === "record") {
      if (!entryId.current) entryId.current = crypto.randomUUID();
      data.set("entryId", entryId.current);
    }
    startTransition(() => dispatch(data));
  }

  return (
    <form method="post" ref={formRef} onSubmit={submit} className="space-y-2">
      <fieldset disabled={pending} className="space-y-3">
        {children}
        <button type="submit" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold hover:bg-slate-50 disabled:opacity-60">
          {pending ? "Saving..." : label}
        </button>
      </fieldset>
      {result.message && <p role={result.ok ? "status" : "alert"} className={result.ok ? "text-sm text-teal-800" : "text-sm text-red-700"}>{result.message}</p>}
    </form>
  );
}
