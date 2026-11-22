import { Suspense } from "react";
import { LogoutForm } from "@/app/login/forms";
import { PageHeader } from "@/components/ui";
import { requirePageRole } from "@/lib/auth/authorize";
import { readDriverSchedule } from "@/lib/auth/driver-jobs";
import { DriverPortal } from "./portal";

async function DriverDashboard() {
  const client = await requirePageRole("driver");
  const { schedule, denied } = await readDriverSchedule(client);
  return (
    <main className="mx-auto min-h-screen max-w-xl px-4 py-6">
      <PageHeader title="Driver portal" description="Assigned shuttle trips · Malaysia time (MYT)" action={<LogoutForm />} />
      <DriverPortal initialSchedule={schedule} initialDenied={denied} />
    </main>
  );
}

export default function DriverPage() {
  return <Suspense fallback={<p className="p-6" role="status">Loading your schedule...</p>}><DriverDashboard /></Suspense>;
}
