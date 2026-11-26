"use server";

import { redirect } from "next/navigation";
import { readProfile } from "@/lib/auth/authorize";
import { createSessionClient } from "@/lib/auth/session";
import { staffHome } from "@/lib/auth/access";
import { createInvitationAuthClient } from "@/lib/auth/invite-client";
import { clearEnrollment, readEnrollment, rememberEnrollment, validInvitationToken } from "@/lib/auth/invitation";

export async function acceptInvite(_previous: string, form: FormData) {
  const tokenHash = form.get("token");
  const flow = form.get("flow") ?? "invite";
  if (!validInvitationToken(tokenHash) || (flow !== "invite" && flow !== "recovery")) {
    return "This invitation link is invalid.";
  }

  try {
    // Verify in memory so an ineligible recipient cannot replace a browser's existing session.
    const client = createInvitationAuthClient();
    const { data, error } = await client.auth.verifyOtp({ token_hash: tokenHash, type: flow });
    if (error?.status === 429) return "Too many attempts. Wait a moment and try again.";
    if (error?.status && error.status >= 500) return "Invitation verification is temporarily unavailable.";
    if (error || !data.user || !data.session) {
      return "This invitation is invalid, expired, or already used. Sign in if you set a password, or ask an administrator to resend the link.";
    }
    const profile = await readProfile(client, data.user.id);
    if (!profile?.is_active || (profile.role !== "admin" && profile.role !== "driver")) {
      return "Staff access is not ready. Ask an administrator to check your invitation.";
    }
    if (flow === "recovery") {
      const { data: allowed } = await client.rpc("can_complete_admin_invitation");
      if (profile.role !== "admin" || allowed !== true) {
        return "This setup link is no longer available. Try signing in or ask an administrator for help.";
      }
    }

    const sessionClient = await createSessionClient(true);
    const { error: sessionError } = await sessionClient.auth.setSession({
      access_token: data.session.access_token, refresh_token: data.session.refresh_token,
    });
    if (sessionError) return "The invitation session could not be started. Ask an administrator for a new link.";
    const { data: verified } = await sessionClient.auth.getClaims();
    const sessionId = verified?.claims.session_id;
    if (!sessionId || verified.claims.sub !== data.user.id) {
      await sessionClient.auth.signOut({ scope: "local" });
      return "The invitation session could not be verified.";
    }
    await rememberEnrollment(sessionId, flow);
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
  if (form.get("confirmation") !== password) return "The passwords do not match.";

  let role: "admin" | "driver";
  try {
    const enrollment = await readEnrollment(true);
    if (!enrollment) {
      return "This setup session has expired. Ask an administrator for help.";
    }
    const { client } = enrollment;
    role = enrollment.role;

    const { error } = await client.auth.updateUser({ password });
    if (error?.code === "weak_password") return "Choose a stronger password.";
    if (error) return "Could not set the password. Try again or contact an administrator.";
    await clearEnrollment();
  } catch {
    return "Password setup is temporarily unavailable.";
  }
  redirect(staffHome(role));
}
