import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { authCookieOptions } from "./config";
import { supabaseServerSecret } from "./privileged-client";
import { createSessionClient } from "./session";
import { readProfile } from "./authorize";

export const enrollmentCookie = "amanvilla-invite-session";
const enrollmentPath = "/auth/invite";
const lifetime = 900;
export type InvitationFlow = "invite" | "recovery";
export const validInvitationToken = (token: unknown): token is string =>
  typeof token === "string" && /^[A-Za-z0-9_-]{32,256}$/.test(token);

function sign(value: string) {
  return createHmac("sha256", supabaseServerSecret()).update("amanvilla-staff-enrollment:" + value).digest("hex");
}

export async function rememberEnrollment(sessionId: string, flow: InvitationFlow) {
  const value = [flow, sessionId, Math.floor(Date.now() / 1000) + lifetime].join(".");
  (await cookies()).set(enrollmentCookie, value + "." + sign(value), {
    ...authCookieOptions, path: enrollmentPath, maxAge: lifetime,
  });
}

export async function clearEnrollment() {
  (await cookies()).set(enrollmentCookie, "", { ...authCookieOptions, path: enrollmentPath, maxAge: 0 });
}

export async function readEnrollment(writable = false) {
  const raw = (await cookies()).get(enrollmentCookie)?.value ?? "";
  const [flow, sessionId, expires, signature, extra] = raw.split(".");
  if ((flow !== "invite" && flow !== "recovery") || !sessionId || !/^[0-9]+$/.test(expires ?? "")
    || Number(expires) <= Date.now() / 1000 || !/^[0-9a-f]{64}$/.test(signature ?? "") || extra !== undefined
    || !timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(sign([flow, sessionId, expires].join(".")), "hex"))) {
    return null;
  }
  const client = await createSessionClient(writable);
  const { data } = await client.auth.getClaims();
  if (data?.claims.session_id !== sessionId || !data.claims.sub) return null;
  const profile = await readProfile(client, data.claims.sub);
  if (!profile?.is_active || (profile.role !== "admin" && profile.role !== "driver")) return null;
  if (flow === "recovery") {
    const { data: allowed } = await client.rpc("can_complete_admin_invitation");
    if (profile.role !== "admin" || allowed !== true) return null;
  }
  return { client, role: profile.role as "admin" | "driver" };
}
