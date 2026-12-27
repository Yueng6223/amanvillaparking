import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ArrowRight, BusFront } from "lucide-react";
import { requirePageRole } from "@/lib/auth/authorize";
import { Card, PageHeader } from "@/components/ui";
import { malaysiaDate } from "@/lib/parking/calendar";
import { Discounts, ParkingRates, ScheduledRates, type Discount, type Rates, type ScheduledRate } from "./pricing-forms";

export const metadata: Metadata = { title: "Pricing & Discounts | AmanVilla Parking" };

async function PricingSettings() {
  const client = await requirePageRole("admin");
  const [rateResult, tiersResult, scheduleResult] = await Promise.all([
    client.from("booking_rates").select("covered,uncovered").maybeSingle(),
    client.from("long_stay_discounts").select("id,min_days,max_days,percentage,discount_mode,manual_only,active,validity_type,start_date,end_date").order("min_days").order("id"),
    client.from("scheduled_parking_rates").select("id,name,parking_type,daily_rate,start_date,end_date,is_active").order("start_date").order("name"),
  ]);
  if (rateResult.error || tiersResult.error || scheduleResult.error) return <p role="alert">Pricing settings could not be loaded.</p>;
  const rates = rateResult.data as Rates | null;
  const tiers = tiersResult.data as Discount[];
  const today = malaysiaDate(new Date());

  return <div className="space-y-4">
    <ParkingRates rates={rates} />
    <ScheduledRates rates={rates} promotions={scheduleResult.data as ScheduledRate[]} today={today} />
    <Card className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3 p-4 sm:px-5">
      <div className="flex min-w-0 items-center gap-3">
        <span className="rounded-lg bg-teal-50 p-2.5 text-teal-800"><BusFront size={20} aria-hidden="true" /></span>
        <div>
          <h2 className="font-semibold text-slate-900">Shuttle fares</h2>
          <p className="mt-0.5 text-sm text-slate-600">Manage the fare per vehicle per trip for each shuttle route.</p>
        </div>
      </div>
      <Link href="/admin/shuttle?tab=routes" className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-900 hover:bg-slate-50">
        Manage fares <ArrowRight size={16} aria-hidden="true" />
      </Link>
    </Card>
    <Discounts tiers={tiers} today={today} />
  </div>;
}

export default function PricingPage() {
  return <div className="max-w-5xl">
    <PageHeader title="Pricing &amp; Discounts" description="Manage parking rates, shuttle fares and automatic discounts." />
    <Suspense fallback={<p role="status">Loading pricing and discounts…</p>}><PricingSettings /></Suspense>
  </div>;
}
