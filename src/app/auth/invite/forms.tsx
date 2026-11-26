"use client";

import { useActionState } from "react";
import { acceptInvite, setInvitedPassword } from "./actions";

export function AcceptInviteForm({ token, flow }: { token: string; flow: "invite" | "recovery" }) {
  const [error, action, pending] = useActionState(acceptInvite, "");
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="flow" value={flow} />
      {error && <p role="alert" className="text-red-700">{error}</p>}
      <button disabled={pending} className="rounded-lg bg-teal-700 px-4 py-2 text-white disabled:opacity-60">
        {pending ? "Accepting invitation..." : "Accept invitation"}
      </button>
    </form>
  );
}

export function SetPasswordForm() {
  const [error, action, pending] = useActionState(setInvitedPassword, "");
  return (
    <form action={action} className="space-y-4">
      <label className="block text-sm font-medium">
        Password
        <input name="password" type="password" autoComplete="new-password" required minLength={12} maxLength={72}
          className="mt-2 h-11 w-full rounded-lg border border-slate-300 px-3" />
      </label>
      <label className="block text-sm font-medium">
        Confirm password
        <input name="confirmation" type="password" autoComplete="new-password" required minLength={12} maxLength={72}
          className="mt-2 h-11 w-full rounded-lg border border-slate-300 px-3" />
      </label>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      <button disabled={pending} className="rounded-lg bg-teal-700 px-4 py-2 text-white disabled:opacity-60">
        {pending ? "Saving password..." : "Set password"}
      </button>
    </form>
  );
}
