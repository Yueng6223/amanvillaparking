import { publicSupabaseConfig } from "@/lib/auth/config";
import { createClient } from "@supabase/supabase-js";
import { isCalendarDate } from "@/lib/parking/calendar";
import { parsePreview, pricedShuttleDemand, queryShuttleSelection, validShuttleSelection } from "@/lib/booking/pricing";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const shuttle = queryShuttleSelection(query, "shuttle");
  const returnShuttle = queryShuttleSelection(query, "shuttleReturn");
  const type = query.get("type");
  if ((returnShuttle && (!shuttle || !validShuttleSelection(returnShuttle)))
    || (shuttle ? !validShuttleSelection(shuttle) : type !== "covered" && type !== "uncovered")) {
    return Response.json({ error: "invalid" }, { status: 400 });
  }

  const month = query.get("month");
  const preview = !shuttle && !month && (type === "covered" || type === "uncovered")
    ? parsePreview(type, query.get("start") ?? "", query.get("end") ?? "", Number(query.get("spaces")),
      queryShuttleSelection(query, "departure"), queryShuttleSelection(query, "returning"), query.get("customer") === "true")
    : null;
  if (!shuttle && (month ? !/^\d{4}-\d{2}$/.test(month) || !isCalendarDate(month + "-01") : !preview)) {
    return Response.json({ error: "invalid" }, { status: 400 });
  }

  const headers = { "Cache-Control": "no-store" };
  try {
    const { url, key } = publicSupabaseConfig();
    const client = createClient(url, key, { auth: { persistSession: false } });
    const { data, error } = shuttle && returnShuttle ? await client.rpc("preview_shuttle_pair_quote", {
      p_departure_route: shuttle.routeId, p_return_route: returnShuttle.routeId,
      p_departure_demand: pricedShuttleDemand(shuttle), p_return_demand: pricedShuttleDemand(returnShuttle),
    }) : shuttle ? await client.rpc("preview_shuttle_vehicle_quote", { p_route: shuttle.routeId, p_demand: pricedShuttleDemand(shuttle) })
      : preview
      ? await client.rpc("preview_booking_quote", preview)
      : await client.rpc("booking_calendar", { p_month: month + "-01", p_type: type });
    if (!error) return Response.json(data, { headers });
    if (error.code === "PR001") return Response.json({ error: "pricing" }, { status: 409, headers });
    if (error.code === "PR005") return Response.json({ error: "routeFare" }, { status: 409, headers });
    if (error.code === "PR006") return Response.json({ error: "shuttleCapacity" }, { status: 409, headers });
    console.error("Booking availability or quote preview failed", { code: error.code });
  } catch {
    console.error("Booking availability or quote preview could not be loaded");
  }
  return Response.json({ error: "unavailable" }, { status: 503, headers });
}
