"use server";

import { revalidatePath } from "next/cache";
import { formText, isUuid } from "@/lib/admin-bookings/input";
import { checkAccess } from "@/lib/auth/authorize";
import { createInvitationAuthClient, createInviteClient, inviteRedirectUrl } from "@/lib/auth/invite-client";

const path = "/admin/administrators";

export async function inviteAdministrator(_previous: { ok: boolean; message: string }, form: FormData) {
  try {
    const { client, status } = await checkAccess("admin");
    if (status !== 200) return { ok: false, message: "Active admin access is required." };

    const name = formText(form, "name");
    const email = formText(form, "email").toLowerCase();
    if (name.length < 2 || name.length > 120 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { ok: false, message: "Enter the administrator's full name and a valid email address." };
    }

    const { data: ready, error: checkError } = await client.rpc("admin_prepare_admin_invite", { p_email: email });
    if (checkError) return { ok: false, message: "Admin invitations are temporarily unavailable." };
    if (ready !== true) return { ok: false, message: "That email already has an account. Use Resend invitation if it is listed as pending." };

    const { data, error } = await createInviteClient().auth.admin.inviteUserByEmail(email, { redirectTo: inviteRedirectUrl() });
    if (error || !data.user) {
      return { ok: false, message: "The invitation could not be sent. Check the email address and the project's Auth email settings." };
    }

    const { error: linkError } = await client.rpc("admin_link_admin_invite", {
      p_user_id: data.user.id, p_email: email, p_full_name: name,
    });
    if (linkError) {
      return { ok: false, message: "The email was sent, but admin access could not be linked. Ask the Supabase project owner to verify and finish setup." };
    }
    revalidatePath(path);
    return { ok: true, message: "Administrator invitation sent. They can open the email to set their password." };
  } catch {
    return { ok: false, message: "Admin invitations are temporarily unavailable." };
  }
}

export async function resendAdministratorInvitation(_previous: { ok: boolean; message: string }, form: FormData) {
  try {
    const { client, status } = await checkAccess("admin");
    if (status !== 200) return { ok: false, message: "Active admin access is required." };
    const id = formText(form, "administratorId");
    if (!isUuid(id)) return { ok: false, message: "Choose a valid administrator invitation." };
    const { data: pending, error: lookupError } = await client.rpc("admin_pending_invitations", { p_user_id: id }).maybeSingle<{
      id: string; email: string; email_confirmed: boolean;
    }>();
    if (lookupError) return { ok: false, message: "Pending invitations are temporarily unavailable." };
    if (!pending) return { ok: false, message: "This account no longer has a pending invitation." };

    // Supabase reuses an unconfirmed user. A confirmed invitation needs a recovery
    // link so the same passwordless account can finish enrollment.
    const error = pending.email_confirmed
      ? (await createInvitationAuthClient().auth.resetPasswordForEmail(pending.email, { redirectTo: inviteRedirectUrl("recovery") })).error
      : (await createInviteClient().auth.admin.inviteUserByEmail(pending.email, { redirectTo: inviteRedirectUrl() })).error;
    if (error?.status === 429 || error?.code === "over_email_send_rate_limit") {
      return { ok: false, message: "An email was sent recently or the project reached its email limit. Wait and try again." };
    }
    if (error?.code === "email_exists") {
      revalidatePath(path);
      return { ok: false, message: "The invitation status changed. Refresh and try again." };
    }
    if (error) return { ok: false, message: "The link could not be resent. Check the project's Auth email settings." };
    revalidatePath(path);
    return { ok: true, message: "A new password setup link was sent to the administrator." };
  } catch {
    return { ok: false, message: "Pending invitations are temporarily unavailable." };
  }
}

export async function removeAdministrator(_previous: string, form: FormData) {
  const { client, status } = await checkAccess("admin");
  if (status !== 200) return "Active admin access is required.";
  const id = formText(form, "administratorId");
  if (!isUuid(id)) return "Choose a valid administrator.";

  const { error } = await client.rpc("admin_remove_administrator", { p_user_id: id });
  if (error?.code === "42501") return "Active admin access is required.";
  if (error?.code === "AD001") return "You cannot remove your own admin access.";
  if (error?.code === "AD002") return "At least one active administrator must remain.";
  if (error?.code === "AD003") return "This administrator is no longer active.";
  if (error) return "Admin access could not be removed. Try again.";
  revalidatePath(path);
  return "";
}
