import type { Metadata } from "next";
import Link from "next/link";
import { Card, CardHeader, PageHeader, PrimaryButton } from "@/components/ui";

export const metadata: Metadata = { title: "Settings | AmanVilla Parking" };

export default function SettingsPage() {
  return <>
    <PageHeader title="Settings" description="Facility information and operating preferences." />
    <Card>
      <CardHeader title="Legacy Booking Import" description="Preview and import archived bookings from CSV files."
        action={<Link className="w-fit rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white"
          href="/admin/settings/legacy-import">Open importer</Link>} />
    </Card>
    <div className="mt-6"><div className="grid gap-6 lg:grid-cols-2"><Card><CardHeader title="General" description="Mock facility details"/><div className="space-y-4 p-5"><label className="block text-sm font-medium">Facility name<input className="mt-2 h-10 w-full rounded-lg border border-slate-200 px-3 font-normal" defaultValue="AmanVilla Parking"/></label><label className="block text-sm font-medium">Timezone<input className="mt-2 h-10 w-full rounded-lg border border-slate-200 px-3 font-normal" defaultValue="Asia/Kuala_Lumpur" readOnly/></label><label className="block text-sm font-medium">Currency<input className="mt-2 h-10 w-full rounded-lg border border-slate-200 px-3 font-normal" defaultValue="MYR — Malaysian Ringgit" readOnly/></label><PrimaryButton>Save changes</PrimaryButton></div></Card><Card><CardHeader title="Operations" description="Mock operating rules"/><div className="space-y-4 p-5 text-sm"><label className="flex items-center justify-between"><span>Booking confirmation</span><input type="checkbox" defaultChecked/></label><label className="flex items-center justify-between"><span>Dispatch notifications</span><input type="checkbox" defaultChecked/></label><label className="flex items-center justify-between"><span>Maintenance alerts</span><input type="checkbox"/></label></div></Card></div></div>
  </>;
}
