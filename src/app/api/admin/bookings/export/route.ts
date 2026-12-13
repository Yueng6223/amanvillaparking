import { listFilters } from "@/lib/admin-bookings/input";
import { bookingsCsv } from "@/lib/admin-bookings/csv";
import type { BookingRow } from "@/lib/admin-bookings/model";
import { privateCacheControl } from "@/lib/auth/access";
import { checkAccess } from "@/lib/auth/authorize";
import { malaysiaDate } from "@/lib/parking/calendar";

const headers = { "Cache-Control": privateCacheControl };
const pageSize = 25;

function unavailable() {
  return Response.json({ error: "The bookings export could not be completed. Try again." }, { status: 503, headers });
}

export async function GET() {
  try {
    const { client, status } = await checkAccess("admin");
    if (status !== 200) {
      return Response.json({ error: status === 401 ? "Sign-in required." : "Admin access required." }, { status, headers });
    }
    const filters = listFilters({ sort: "submitted" });
    const bookings = new Map<string, BookingRow>();
    let total = 0;
    let pages = 1;
    for (let page = 1; page <= pages; page++) {
      const { data, error } = await client.rpc("admin_list_bookings", { ...filters, p_page: page });
      if (error || !data) return unavailable();
      const result = data as { total: number; rows: BookingRow[] };
      if (page === 1) {
        total = result.total;
        pages = Math.ceil(total / pageSize);
        if (pages > 1_000_000) return unavailable();
      } else if (result.total !== total) return unavailable();
      for (const booking of result.rows) bookings.set(booking.id, booking);
    }
    if (bookings.size !== total) return unavailable();

    const filename = "amanvilla-bookings-" + malaysiaDate(new Date()) + ".csv";
    return new Response(bookingsCsv([...bookings.values()]), {
      headers: {
        ...headers,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="' + filename + '"',
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return unavailable();
  }
}
