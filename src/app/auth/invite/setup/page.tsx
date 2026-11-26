import Link from "next/link";
import { Suspense } from "react";
import { Card } from "@/components/ui";
import { readEnrollment } from "@/lib/auth/invitation";
import { SetPasswordForm } from "../forms";

async function Setup() {
  let enrollment;
  try {
    enrollment = await readEnrollment();
  } catch {
    return <p role="alert">Password setup is temporarily unavailable. Try again shortly.</p>;
  }
  if (!enrollment) return <div className="space-y-3">
    <p role="alert">Your setup session is missing or expired. Open your most recent invitation or ask an administrator for a new link.</p>
    <Link href="/login" className="text-sm text-teal-800 underline">Go to sign in</Link>
  </div>;
  return <SetPasswordForm />;
}

export default function SetupPage() {
  return (
    <main className="grid min-h-screen place-items-center bg-slate-50 px-5">
      <Card className="w-full max-w-md p-7">
        <h1 className="mb-4 text-2xl font-semibold">Set your staff password</h1>
        <Suspense fallback={<p role="status">Checking invitation...</p>}><Setup /></Suspense>
      </Card>
    </main>
  );
}
