"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { authCookieOptions } from "@/lib/auth/config";
import { readProfile } from "@/lib/auth/authorize";
import { createSessionClient } from "@/lib/auth/session";
import { staffHome } from "@/lib/auth/access";

const enrollmentCookie = "amanvilla-invite-session";
const enrollmentPath = "/auth/invite";

export async function acceptInvite(_previous: string, form: FormData) {
  const tokenHash = form.get("token");
  if (typeof tokenHash !== "string" || !/^[A-Za-z0-9_-]{32,256}$/.test(tokenHash)) {
    return "This invitation link is invalid.";
  }

  try {
    const client = await createSessionClient(true);
    const { data, error } = await client.auth.verifyOtp({ token_hash: tokenHash, type: "invite" });
    if (error || !data.user || !data.session) return "This invitation is invalid or expired.";
    const { data: verified } = await client.auth.getClaims();
    const sessionId = verified?.claims.session_id;
    if (!sessionId) return "The invitation session could not be verified.";

    (await cookies()).set(enrollmentCookie, sessionId, {
      ...authCookieOptions, path: enrollmentPath, maxAge: 900,
    });
  } catch {
    return "Could not accept the invitation. Try again.";
  }
  redirect("/auth/invite/setup");
}

export async function setInvitedPassword(_previous: string, form: FormData) {
  const password = form.get("password");
  if (typeof password !== "string" || password.length < 12 || password.length > 72
    || new TextEncoder().encode(password).length > 72) {
    return "Use a password with at least 12 characters and at most 72 bytes.";
  }

  let role: "admin" | "driver";
  try {
    const store = await cookies();
    const enrollment = store.get(enrollmentCookie)?.value;
    const client = await createSessionClient(true);
    const { data } = await client.auth.getClaims();
    if (!enrollment || enrollment !== data?.claims.session_id || !data.claims.sub) {
      return "This setup session has expired. Ask an administrator for help.";
    }

    const profile = await readProfile(client, data.claims.sub);
    if (!profile?.is_active || (profile.role !== "driver" && profile.role !== "admin")) {
      return "Staff access is not ready. Ask an administrator to check your invitation.";
    }
    role = profile.role;

    const { error } = await client.auth.updateUser({ password });
    if (error?.code === "weak_password") return "Choose a stronger password.";
    if (error) return "Could not set the password. Try again or contact an administrator.";
    store.set(enrollmentCookie, "", { ...authCookieOptions, path: enrollmentPath, maxAge: 0 });
  } catch {
    return "Password setup is temporarily unavailable.";
  }
  redirect(staffHome(role));
}
