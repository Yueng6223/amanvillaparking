import "server-only";

export function publicSupabaseConfig() {
  // This client runs only on the server, where deployment config is read at runtime.
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
    || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error("Missing Supabase URL or public API key.");

  let isAnon = false;
  try {
    isAnon = JSON.parse(Buffer.from(key.split(".")[1] ?? "", "base64url").toString()).role === "anon";
  } catch {
    // A publishable key is not a JWT.
  }
  if (!key.startsWith("sb_publishable_") && !isAnon) {
    throw new Error("The Supabase public API key must be publishable or anon.");
  }

  return { url, key };
}

export const authCookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
};
