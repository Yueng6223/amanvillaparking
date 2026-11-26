import Link from "next/link";
import { Suspense } from "react";
import { Card } from "@/components/ui";
import { validInvitationToken, type InvitationFlow } from "@/lib/auth/invitation";
import { AcceptInviteForm } from "./forms";

export type InviteProps = { searchParams: Promise<{ token_hash?: string | string[] }> };

async function Invitation({ searchParams, flow }: InviteProps & { flow: InvitationFlow }) {
  const { token_hash: token } = await searchParams;
  if (!validInvitationToken(token)) {
    return <p role="alert">This invitation link is invalid. Use the link in the most recent invitation email.</p>;
  }
  return <AcceptInviteForm token={token} flow={flow} />;
}

export function InvitationPage(props: InviteProps & { flow: InvitationFlow }) {
  return <main className="grid min-h-screen place-items-center bg-slate-50 px-5">
    <Card className="w-full max-w-md space-y-4 p-7">
      <h1 className="text-2xl font-semibold">AmanVilla staff invitation</h1>
      <p className="text-sm text-slate-700">Accept your invitation to set your password.</p>
      <Suspense fallback={<p role="status">Loading invitation...</p>}><Invitation {...props} /></Suspense>
      <Link href="/login" className="inline-block text-sm text-teal-800 underline">Go to sign in</Link>
    </Card>
  </main>;
}
