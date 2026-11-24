import { Suspense } from "react";
import { requirePageRole } from "@/lib/auth/authorize";
import { Card, CardHeader, PageHeader, PrimaryButton } from "@/components/ui";
import { DiscountForm, RateForm, type Discount, type Rates } from "./pricing-forms";

async function PricingSettings() {
  const client = await requirePageRole("admin");
  const [rateResult, tiersResult] = await Promise.all([
    client.from("booking_rates").select("covered,uncovered").maybeSingle(),
    client.from("long_stay_discounts").select("id,min_days,max_days,percentage,active").order("min_days").order("id"),
  ]);
  if (rateResult.error || tiersResult.error) return <p role="alert">Pricing settings could not be loaded.</p>;
  const rates = rateResult.data as Rates | null;
  const tiers = tiersResult.data as Discount[];
  const active = tiers.filter(tier => tier.active);
  const overlapping = active.some((tier, index) => active.slice(index + 1).some(other =>
    other.min_days <= (tier.max_days ?? Infinity) && tier.min_days <= (other.max_days ?? Infinity)));

  return <section id="pricing" className="space-y-4">
    <Card className="space-y-3 p-5">
      <h2 className="text-lg font-semibold">Pricing &amp; Discounts</h2>
      {!rates && <p className="text-sm text-amber-800">Set both parking rates to enable booking quotes. Enter 0.00 for free parking.</p>}
      <RateForm rates={rates} />
      <a href="/admin/routes" className="text-sm text-teal-800 underline">Manage shuttle fares in Shuttle Routes</a>
    </Card>
    <Card className="space-y-3 p-5">
      <h3 className="font-semibold">Long-stay discounts</h3>
      <p className="text-sm text-slate-700">Both parking dates count. Where active tiers overlap, the highest eligible percentage applies to parking.</p>
      {overlapping && <p role="status" className="text-sm text-amber-800">Some active discount ranges overlap. Check that the higher percentage is intended.</p>}
      {tiers.map(tier => <DiscountForm key={[tier.id, tier.min_days, tier.max_days, tier.percentage, tier.active].join(":")} tier={tier} />)}
      <h4 className="pt-2 font-semibold">Add discount tier</h4>
      <DiscountForm />
    </Card>
  </section>;
}

export default function SettingsPage() {
  return <>
    <PageHeader title="Settings" description="Configure booking rates and long-stay discounts." />
    <Suspense fallback={<p role="status">Loading pricing settings…</p>}><PricingSettings /></Suspense>
    <div className="mt-6"><div className="grid gap-6 lg:grid-cols-2"><Card><CardHeader title="General" description="Mock facility details"/><div className="space-y-4 p-5"><label className="block text-sm font-medium">Facility name<input className="mt-2 h-10 w-full rounded-lg border border-slate-200 px-3 font-normal" defaultValue="AmanVilla Parking"/></label><label className="block text-sm font-medium">Timezone<input className="mt-2 h-10 w-full rounded-lg border border-slate-200 px-3 font-normal" defaultValue="Asia/Kuala_Lumpur" readOnly/></label><label className="block text-sm font-medium">Currency<input className="mt-2 h-10 w-full rounded-lg border border-slate-200 px-3 font-normal" defaultValue="MYR — Malaysian Ringgit" readOnly/></label><PrimaryButton>Save changes</PrimaryButton></div></Card><Card><CardHeader title="Operations" description="Mock operating rules"/><div className="space-y-4 p-5 text-sm"><label className="flex items-center justify-between"><span>Booking confirmation</span><input type="checkbox" defaultChecked/></label><label className="flex items-center justify-between"><span>Dispatch notifications</span><input type="checkbox" defaultChecked/></label><label className="flex items-center justify-between"><span>Maintenance alerts</span><input type="checkbox"/></label></div></Card></div></div>
  </>;
}
