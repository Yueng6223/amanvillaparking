import type { Metadata } from "next";
import { Suspense } from "react";
import { Card, PageHeader } from "@/components/ui";
import { requirePageRole } from "@/lib/auth/authorize";
import { AdministratorInviteForm, RemoveAdministrator, ResendAdministratorInvitation } from "./invite-form";

export const metadata: Metadata = { title: "Administrators | AmanVilla Parking" };

async function AdministratorAccess() {
  const client = await requirePageRole("admin");
  const [{ data: admins, error }, { data: auth }, { data: pending, error: pendingError }] = await Promise.all([
    client.from("user_profiles").select("id,full_name,email").eq("role", "admin").eq("is_active", true).order("full_name").order("id"),
    client.auth.getClaims(),
    client.rpc("admin_pending_invitations"),
  ]);
  const currentId = auth?.claims.sub;
  const pendingIds = new Set((pending as { id: string }[] | null)?.map(invitation => invitation.id));

  return <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
    <Card className="space-y-3 p-5">
      <h2 className="font-semibold">Current administrators</h2>
      {pendingError && <p role="status" className="text-sm text-slate-600">Invitation status could not be loaded.</p>}
      {error || !currentId ? <p role="alert" className="text-sm text-red-700">The administrator list could not be loaded.</p>
        : !admins?.length ? <p className="text-sm text-slate-600">No active administrators found.</p>
        : <ul className="divide-y divide-slate-200">
          {admins.map(admin => <li key={admin.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0">
              <p className="break-words text-sm font-medium">{admin.full_name}</p>
              <p className="break-all text-sm text-slate-600">{admin.email}</p>
              {pendingIds.has(admin.id) && <p className="text-xs font-medium text-amber-800">Password setup pending</p>}
            </div>
            {admin.id === currentId ? <span className="text-sm text-slate-600">You</span>
              : <div className="flex flex-wrap gap-2">
                {pendingIds.has(admin.id) && <ResendAdministratorInvitation id={admin.id} name={admin.full_name} />}
                <RemoveAdministrator id={admin.id} name={admin.full_name} />
              </div>}
          </li>)}
        </ul>}
    </Card>
    <Card className="space-y-4 p-5">
      <h2 className="font-semibold">Invite an administrator</h2>
      <p className="text-sm text-slate-600">This grants full AmanVilla admin access. The recipient can open the email to set their own password.</p>
      <AdministratorInviteForm />
    </Card>
  </div>;
}

export default function AdministratorsPage() {
  return <>
    <PageHeader title="Administrators" description="Invite administrators and manage who has access." />
    <Suspense fallback={<p role="status">Checking admin access…</p>}><AdministratorAccess /></Suspense>
  </>;
}
