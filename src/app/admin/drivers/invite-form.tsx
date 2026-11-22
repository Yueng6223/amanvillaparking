"use client";

import { useActionState } from "react";
import { inviteDriver } from "./actions";

export function InviteDriverForm({ driverId }: { driverId: string }) {
  const [result, action, pending] = useActionState(inviteDriver.bind(null, driverId), { message: "", ok: false });
  return (
    <form action={action} className="space-y-3">
      <label className="block text-sm font-medium">Driver email
        <input className="mt-1.5 min-h-10 w-full max-w-md rounded-lg border border-slate-300 px-3 text-sm" name="email" type="email" required maxLength={254} />
      </label>
      <button disabled={pending} className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">
        {pending ? "Sending invitation..." : "Send secure invitation"}
      </button>
      {result.message && <p className="text-sm" role={result.ok ? "status" : "alert"}>{result.message}</p>}
    </form>
  );
}
