import { privateCacheControl } from "@/lib/auth/access";
import { checkAccess } from "@/lib/auth/authorize";

const headers = { "Cache-Control": privateCacheControl };

export async function GET(request: Request) {
  try {
    const { client, status } = await checkAccess("admin");
    if (status !== 200) {
      return Response.json({ error: status === 401 ? "Sign-in required." : "Admin access required." }, { status, headers });
    }

    const checkedAt = new Date().toISOString();
    const since = new URL(request.url).searchParams.get("since");
    // The first check establishes a baseline for this open admin session.
    if (since === null) return Response.json({ checkedAt, bookings: [] }, { headers });

    const timestamp = Date.parse(since);
    if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== since || since > checkedAt) {
      return Response.json({ error: "Invalid notification timestamp." }, { status: 400, headers });
    }

    const { data, error } = await client.from("bookings")
      .select("id,reference,created_at")
      .not("submission_key", "is", null)
      .gt("created_at", since).lte("created_at", checkedAt)
      .order("created_at", { ascending: false }).order("id");
    if (!error) return Response.json({ checkedAt, bookings: data }, { headers });
  } catch {
    // A later poll can retry without advancing the last successful check.
  }
  return Response.json({ error: "Booking notifications are temporarily unavailable." }, { status: 503, headers });
}
