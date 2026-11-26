import "server-only";

import { createClient } from "@supabase/supabase-js";
import { publicSupabaseConfig } from "./config";

export { createPrivilegedClient as createInviteClient } from "./privileged-client";

export function createInvitationAuthClient() {
  const { url, key } = publicSupabaseConfig();
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

export function inviteRedirectUrl(flow: "invite" | "recovery" = "invite") {
  const site = process.env.APP_ORIGIN;
  if (!site) throw new Error("Missing application origin.");
  const origin = new URL(site);
  const loopback = origin.hostname === "localhost" || origin.hostname === "127.0.0.1";
  if (origin.protocol !== "https:" && !(loopback && origin.protocol === "http:")) {
    throw new Error("The application origin must use HTTPS.");
  }
  return new URL(flow === "recovery" ? "/auth/invite/recovery" : "/auth/invite", origin.origin).href;
}
