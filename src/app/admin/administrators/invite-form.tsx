"use client";

import { useActionState } from "react";
import { inviteAdministrator, removeAdministrator, resendAdministratorInvitation } from "./actions";

const input = "mt-1.5 min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm";

export function AdministratorInviteForm() {
  const [result, action, pending] = useActionState(inviteAdministrator, { ok: false, message: "" });

  return <form action={action} className="space-y-4">
    <fieldset disabled={pending} className="space-y-4">
      <label className="block text-sm font-medium">
        Full name<input className={input} name="name" required minLength={2} maxLength={120} autoComplete="off" />
      </label>
      <label className="block text-sm font-medium">
        Work email<input className={input} name="email" type="email" required maxLength={254} autoComplete="off" />
      </label>
      <button type="submit" className="min-h-11 rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">
        {pending ? "Sending invitation…" : "Send invitation"}
      </button>
    </fieldset>
    {result.message && <p role={result.ok ? "status" : "alert"} className={result.ok ? "text-sm text-teal-800" : "text-sm text-red-700"}>
      {result.message}
    </p>}
  </form>;
}

export function ResendAdministratorInvitation({ id, name }: { id: string; name: string }) {
  const [result, action, pending] = useActionState(resendAdministratorInvitation, { ok: false, message: "" });
  return <form action={action}>
    <input type="hidden" name="administratorId" value={id} />
    <button type="submit" disabled={pending} aria-label={"Resend invitation for " + name}
      className="rounded-lg border border-teal-200 px-3 py-2 text-sm font-semibold text-teal-800 hover:bg-teal-50 disabled:opacity-60">
      {pending ? "Sending…" : "Resend invitation"}
    </button>
    {result.message && <p role={result.ok ? "status" : "alert"} className={result.ok ? "mt-2 text-sm text-teal-800" : "mt-2 text-sm text-red-700"}>
      {result.message}
    </p>}
  </form>;
}

export function RemoveAdministrator({ id, name }: { id: string; name: string }) {
  const [message, action, pending] = useActionState(removeAdministrator, "");
  return <form action={action} onSubmit={event => {
    if (!window.confirm("Remove administrator access for " + name + "?")) event.preventDefault();
  }}>
    <input type="hidden" name="administratorId" value={id} />
    <button type="submit" disabled={pending} aria-label={"Remove admin access for " + name}
      className="rounded-lg border border-red-200 px-3 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60">
      {pending ? "Removing…" : "Remove access"}
    </button>
    {message && <p role="alert" className="mt-2 text-sm text-red-700">{message}</p>}
  </form>;
}
