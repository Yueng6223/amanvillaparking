import "server-only";

import { cache } from "react";
import { redirect } from "next/navigation";
import { accessStatus, staffHome, type StaffRole } from "./access";
import { createSessionClient } from "./session";

export async function readProfile(client: Awaited<ReturnType<typeof createSessionClient>>, id: string) {
  const { data, error } = await client.from("user_profiles").select("role, is_active").eq("id", id).maybeSingle();
  if (error) throw new Error("Could not verify staff permissions.");
  return data;
}

export async function checkAccess(role: StaffRole) {
  const client = await createSessionClient();
  const { data } = await client.auth.getClaims();
  const userId = data?.claims.sub ?? null;
  const profile = userId ? await readProfile(client, userId) : null;
  return { client, profile, status: accessStatus(userId, profile, role) };
}

export const requirePageRole = cache(async (role: StaffRole) => {
  const access = await checkAccess(role);
  if (access.status !== 200) {
    const profile = access.profile;
    if (profile?.is_active && (profile.role === "admin" || profile.role === "driver")) {
      redirect(staffHome(profile.role));
    }
    redirect("/login");
  }
  return access.client;
});
