import { Suspense } from "react";
import { connection } from "next/server";
import type { Metadata } from "next";
import { activeShuttleRoutes } from "@/lib/booking/route-catalog";
import { BookingForm } from "./booking-form";

export const metadata: Metadata = { title: "New Booking | AmanVilla Parking" };

async function BookFormWithRoutes() {
  await connection();
  const routes = await activeShuttleRoutes().catch(() => []);
  return <BookingForm routes={routes} />;
}

export default function BookPage() {
  return (
    <main className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-5xl items-center gap-2 px-5">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-teal-700 text-sm font-semibold text-white">A</span>
          <span className="font-semibold text-slate-950">AmanVilla Parking</span>
        </div>
      </header>
      <Suspense fallback={<p className="p-5" role="status">Loading booking form?</p>}><BookFormWithRoutes /></Suspense>
    </main>
  );
}
