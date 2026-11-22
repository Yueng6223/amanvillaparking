import { NextResponse } from "next/server";
import { privateCacheControl } from "@/lib/auth/access";
import { checkAccess } from "@/lib/auth/authorize";
import { readDriverSchedule } from "@/lib/auth/driver-jobs";

const headers = { "Cache-Control": privateCacheControl };

export async function GET() {
  try {
    const { client, status } = await checkAccess("driver");
    if (status !== 200) {
      return NextResponse.json({ error: status === 401 ? "Sign-in required." : "Driver access required." }, { status, headers });
    }
    const { schedule, denied } = await readDriverSchedule(client);
    if (denied) return NextResponse.json({ error: "Active driver access required." }, { status: 403, headers });
    if (schedule) return NextResponse.json(schedule, { headers });
  } catch {
    return unavailable();
  }
  return unavailable();
}

function unavailable() {
  return NextResponse.json({ error: "Could not load the driver schedule." }, { status: 503, headers });
}
