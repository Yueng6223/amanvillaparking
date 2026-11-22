export type StaffRole = "admin" | "driver";

export const privateCacheControl = "private, no-store, max-age=0, must-revalidate";

export function staffHome(role: StaffRole) {
  return role === "admin" ? "/admin" : "/driver";
}

export function accessStatus(
  userId: string | null,
  profile: { role: string; is_active: boolean } | null,
  required: StaffRole,
) {
  if (!userId) return 401;
  return profile?.is_active && profile.role === required ? 200 : 403;
}
