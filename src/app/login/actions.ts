"use server";

import { redirect } from "next/navigation";
import { staffHome } from "@/lib/auth/access";
import { readProfile } from "@/lib/auth/authorize";
import { createSessionClient } from "@/lib/auth/session";

export async function login(_previous: string, form: FormData) {
  const email = form.get("email");
  const password = form.get("password");
  if (typeof email !== "string" || !email.trim() || email.length > 254
    || typeof password !== "string" || !password || password.length > 1024) {
    return "Enter a valid email address and password.";
  }

  let role: "admin" | "driver";
  try {
    const client = await createSessionClient(true);
    const { data, error } = await client.auth.signInWithPassword({ email: email.trim(), password });
    if (error || !data.user) {
      if (error?.status === 429) return "Too many sign-in attempts. Try again later.";
      if (error?.status && error.status >= 500) return "Sign-in is temporarily unavailable.";
      return "Could not sign in with those credentials.";
    }

    let profile;
    try {
      profile = await readProfile(client, data.user.id);
    } catch {
      await client.auth.signOut({ scope: "local" });
      return "Staff access could not be verified. Try again later.";
    }
    if (!profile?.is_active || (profile.role !== "admin" && profile.role !== "driver")) {
      await client.auth.signOut({ scope: "local" });
      return "This account does not have active staff access.";
    }
    role = profile.role;
  } catch {
    return "Sign-in is temporarily unavailable.";
  }
  redirect(staffHome(role));
}

export async function logout() {
  try {
    const client = await createSessionClient(true);
    const { error } = await client.auth.signOut({ scope: "local" });
    if (error) return "Could not sign out. Try again.";
  } catch {
    return "Could not sign out. Try again.";
  }
  redirect("/login");
}
