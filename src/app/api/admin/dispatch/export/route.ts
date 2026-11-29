import { connection } from "next/server";
import { privateCacheControl } from "@/lib/auth/access";
import { checkAccess } from "@/lib/auth/authorize";
import { readDispatchBoard, readTripReports, upcomingTrips } from "@/lib/dispatch/board";
import { tripsPdfFilename } from "@/lib/dispatch/export-name";
import { dispatchFilters } from "@/lib/dispatch/model";
import { renderTripsPdf } from "@/lib/dispatch/trips-pdf";
import { isCalendarDate } from "@/lib/parking/calendar";

const headers = { "Cache-Control": privateCacheControl, "X-Content-Type-Options": "nosniff" };

export async function GET(request: Request) {
  await connection();
  try {
    const { client, status } = await checkAccess("admin");
    if (status !== 200) return Response.json({ error: "Admin access required." }, { status, headers });

    const params = new URL(request.url).searchParams;
    const from = params.get("from") ?? "";
    const to = params.get("to") ?? "";
    const filter = params.get("filter") ?? "";
    if (!isCalendarDate(from) || !isCalendarDate(to) || from > to || (filter && !Object.hasOwn(dispatchFilters, filter))) {
      return Response.json({ error: "Invalid dispatch date range or filter." }, { status: 400, headers });
    }
    const now = Date.now();
    const jobs = await readDispatchBoard(client, from, to);
    if (jobs) {
      const { reports, failed } = await readTripReports(client, jobs);
      if (!failed) {
        const trips = upcomingTrips(jobs, reports, filter, now);
        if (!trips.length) return Response.json({ error: "No upcoming trips match this view." }, { status: 404, headers });
        const pdf = await renderTripsPdf(trips, from, to);
        return new Response(new Uint8Array(pdf), { headers: { ...headers, "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="${tripsPdfFilename(from, to)}"` } });
      }
    }
  } catch (error) {
    console.error("Upcoming trips PDF generation failed", error instanceof Error ? error.name : "Unknown error");
  }
  return Response.json({ error: "The PDF could not be generated. Try again." }, { status: 503, headers });
}
