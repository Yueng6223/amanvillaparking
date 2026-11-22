import "server-only";

import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { authCookieOptions, publicSupabaseConfig } from "./config";

export async function createSessionClient(writable = false) {
  // Supabase Auth reads the clock to validate session expiry.
  await connection();
  const store = await cookies();
  const { url, key } = publicSupabaseConfig();
  return createServerClient(url, key, {
    cookieOptions: authCookieOptions,
    cookies: {
      getAll: () => store.getAll(),
      setAll(updates) {
        // Proxy writes refreshed cookies for Server Component renders.
        if (writable) {
          for (const { name, value, options } of updates) store.set(name, value, options);
        }
      },
    },
  });
}
