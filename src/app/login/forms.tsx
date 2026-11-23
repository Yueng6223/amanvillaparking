"use client";

import { useActionState } from "react";
import { login, logout } from "./actions";

export function LoginForm() {
  const [error, action, pending] = useActionState(login, "");
  return (
    <form action={action} className="space-y-4">
      <label className="block text-sm font-medium">
        Email
        <input name="email" type="email" autoComplete="username" required maxLength={254}
          className="mt-2 h-11 w-full rounded-lg border border-slate-300 px-3" />
      </label>
      <label className="block text-sm font-medium">
        Password
        <input name="password" type="password" autoComplete="current-password" required maxLength={1024}
          className="mt-2 h-11 w-full rounded-lg border border-slate-300 px-3" />
      </label>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <button disabled={pending} className="h-11 w-full rounded-lg bg-teal-700 font-medium text-white disabled:opacity-60">
        {pending ? "Signing in..." : "Sign in"}
      </button>
    </form>
  );
}

export function LogoutForm({ labels }: { labels?: { idle: string; pending: string; error: string } }) {
  const [error, action, pending] = useActionState(logout, "");
  return (
    <form action={action}>
      <button disabled={pending} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium disabled:opacity-60">
        {pending ? labels?.pending ?? "Signing out..." : labels?.idle ?? "Sign out"}
      </button>
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{labels?.error ?? error}</p>}
    </form>
  );
}
