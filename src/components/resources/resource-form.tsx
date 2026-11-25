"use client";

import { startTransition, useActionState, useEffect, useRef, type FormEvent, type ReactNode } from "react";
import type { ResourceKind } from "@/lib/resources/model";
import { manageResource } from "@/app/admin/drivers/resource-actions";

export function ResourceForm({ kind, id, operation, label, children, reset = false, confirmDeactivation = false }: {
  kind: ResourceKind; id?: string; operation: string; label: string; children?: ReactNode; reset?: boolean; confirmDeactivation?: boolean;
}) {
  const [result, dispatch, pending] = useActionState(manageResource.bind(null, kind, id ?? null), { ok: false, message: "" });
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (reset && result.ok) form.current?.reset();
  }, [reset, result]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    if (confirmDeactivation && !data.has("active") &&
      !window.confirm("Deactivate this " + kind + "? Upcoming assignments may need review.")) return;
    data.set("operation", operation);
    startTransition(() => dispatch(data));
  }
  return (
    <form method="post" onSubmit={submit} ref={form} className="space-y-2">
      <fieldset disabled={pending} className="space-y-3">
        {children}
        <button className="min-h-10 rounded-lg bg-teal-700 px-4 text-sm font-semibold text-white disabled:opacity-60">
          {pending ? "Saving..." : label}
        </button>
      </fieldset>
      {result.message && <p className={result.ok ? "text-sm text-teal-800" : "text-sm text-red-700"} role={result.ok ? "status" : "alert"}>{result.message}</p>}
    </form>
  );
}
