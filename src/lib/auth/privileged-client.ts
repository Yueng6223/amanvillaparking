import "server-only";

import { createClient } from "@supabase/supabase-js";
import { publicSupabaseConfig } from "./config";

export function supabaseServerSecret() {
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!secret?.startsWith("sb_secret_")) throw new Error("Missing Supabase server secret key.");
  return secret;
}

export function createPrivilegedClient() {
  return createClient(publicSupabaseConfig().url, supabaseServerSecret(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
