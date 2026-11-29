import { createServerClient } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";
import { privateCacheControl } from "@/lib/auth/access";
import { authCookieOptions, publicSupabaseConfig } from "@/lib/auth/config";
import { confirmationPath } from "@/lib/booking/receipt";

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });
  if (request.nextUrl.pathname === confirmationPath) {
    response.headers.set("Cache-Control", privateCacheControl);
    return response;
  }
  const { url, key } = publicSupabaseConfig();
  const supabase = createServerClient(url, key, {
    cookieOptions: authCookieOptions,
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(updates, headers) {
        for (const { name, value } of updates) request.cookies.set(name, value);
        const previous = response;
        response = NextResponse.next({ request });
        for (const cookie of previous.cookies.getAll()) response.cookies.set(cookie);
        for (const { name, value, options } of updates) response.cookies.set(name, value, options);
        for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
      },
    },
  });

  const { data } = await supabase.auth.getClaims();
  if (!data?.claims.sub && /^\/(admin|driver)(\/|$)/.test(request.nextUrl.pathname)
    && (request.method === "GET" || request.method === "HEAD")) {
    const redirect = NextResponse.redirect(new URL("/login", request.url));
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
    response = redirect;
  }
  response.headers.set("Cache-Control", privateCacheControl);
  // Preserve the Origin header on native form POSTs without sharing invitation URLs.
  response.headers.set("Referrer-Policy", "strict-origin");
  return response;
}

export const config = {
  matcher: ["/login", "/admin/:path*", "/api/admin/bookings/:path*", "/api/admin/dispatch/export", "/driver/:path*", "/api/driver/:path*", "/auth/:path*", "/book/confirmation"],
};
