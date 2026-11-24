import { publicSupabaseConfig } from "@/lib/auth/config";
import { createClient } from "@supabase/supabase-js";
import { isCalendarDate } from "@/lib/parking/calendar";
import { parsePreview } from "@/lib/booking/pricing";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const type = query.get("type");
  if (type !== "covered" && type !== "uncovered") return Response.json({ error: "invalid" }, { status: 400 });

  const month = query.get("month");
  const preview = month ? null : parsePreview(type, query.get("start") ?? "", query.get("end") ?? "", Number(query.get("spaces")),
    query.get("departure") || null, query.get("returning") || null, query.get("customer") === "true");
  if (month ? !/^\d{4}-\d{2}$/.test(month) || !isCalendarDate(month + "-01") : !preview) {
    return Response.json({ error: "invalid" }, { status: 400 });
  }

  const headers = { "Cache-Control": "no-store" };
  try {
    const { url, key } = publicSupabaseConfig();
    const client = createClient(url, key, { auth: { persistSession: false } });
    const { data, error } = preview
      ? await client.rpc("preview_booking_quote", preview)
      : await client.rpc("booking_calendar", { p_month: month + "-01", p_type: type });
    if (!error) return Response.json(data, { headers });
    if (error.code === "PR001") return Response.json({ error: "pricing" }, { status: 409, headers });
    if (error.code === "PR005") return Response.json({ error: "routeFare" }, { status: 409, headers });
    console.error("Booking availability or quote preview failed", { code: error.code });
  } catch {
    console.error("Booking availability or quote preview could not be loaded");
  }
  return Response.json({ error: "unavailable" }, { status: 503, headers });
}
