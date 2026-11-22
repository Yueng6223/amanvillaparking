import { Suspense } from "react";
import { Card } from "@/components/ui";
import { AcceptInviteForm } from "./forms";

type InviteProps = { searchParams: Promise<{ token_hash?: string | string[] }> };

async function Invite({ searchParams }: InviteProps) {
  const { token_hash: token } = await searchParams;
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{32,256}$/.test(token)) {
    return <p role="alert">This invitation link is invalid.</p>;
  }
  return <AcceptInviteForm token={token} />;
}

export default function InvitePage(props: InviteProps) {
  return (
    <main className="grid min-h-screen place-items-center bg-slate-50 px-5">
      <Card className="w-full max-w-md p-7">
        <h1 className="mb-4 text-2xl font-semibold">AmanVilla staff invitation</h1>
        <Suspense fallback={<p role="status">Loading invitation...</p>}><Invite {...props} /></Suspense>
      </Card>
    </main>
  );
}
