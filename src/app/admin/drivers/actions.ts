"use server";

import { revalidatePath } from "next/cache";
import { checkAccess } from "@/lib/auth/authorize";
import { createInviteClient, inviteRedirectUrl } from "@/lib/auth/invite-client";
import { formText, isUuid } from "@/lib/admin-bookings/input";

export async function inviteDriver(id: string, _previous: { message: string; ok: boolean }, form: FormData) {
  try {
    const { client, status } = await checkAccess("admin");
    if (status !== 200) return { ok: false, message: "Active admin access is required." };
    const email = formText(form, "email").toLowerCase();
    if (!isUuid(id) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      return { ok: false, message: "Enter a valid driver and email address." };
    }

    const { data: driver, error: lookupError } = await client.from("drivers").select("profile_id, is_active").eq("id", id).maybeSingle();
    if (lookupError || !driver) return { ok: false, message: "Could not find this driver." };
    if (!driver.is_active || driver.profile_id) return { ok: false, message: "Only active drivers without a linked account can be invited." };

    const { data, error } = await createInviteClient().auth.admin.inviteUserByEmail(email, { redirectTo: inviteRedirectUrl() });
    if (error || !data.user) {
      return { ok: false, message: "The invitation could not be sent. Check the email and whether the account already exists." };
    }

    const { error: linkError } = await client.rpc("admin_link_driver_invite", {
      p_driver: id, p_user_id: data.user.id, p_email: email,
    });
    if (linkError) {
      return { ok: false, message: "The email was sent, but driver access could not be linked. Ask the Supabase project owner to finish setup." };
    }
    revalidatePath("/admin/drivers");
    revalidatePath("/admin/drivers/" + id);
    return { ok: true, message: "Driver invitation sent." };
  } catch {
    return { ok: false, message: "Driver invitations are temporarily unavailable." };
  }
}
