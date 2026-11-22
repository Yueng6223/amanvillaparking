import { Suspense } from "react";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Card } from "@/components/ui";
import { copy } from "@/lib/booking/copy";
import { receiptCookie } from "@/lib/booking/receipt";
import { ClearSubmission } from "./clear-submission";

async function Confirmation() {
  const receipt = (await cookies()).get(receiptCookie)?.value;
  const match = /^(en|ms):(AV-\d{4}-\d{6,})$/.exec(receipt ?? "");
  if (!match) redirect("/book");
  const language = match[1] === "ms" ? "ms" : "en";
  const t = copy[language];
  return (
    <Card className="space-y-4 p-6 sm:p-8">
      <div lang={language} className="space-y-4">
        <ClearSubmission />
        <p className="w-fit rounded-full bg-amber-100 px-3 py-1 text-sm font-medium text-amber-950">{t.pending}</p>
        <h1 className="text-2xl font-semibold">{t.received}</h1>
        <p className="text-sm">{t.reference} <strong className="ml-2 text-lg tabular-nums">{match[2]}</strong></p>
        <p>{t.next}</p>
        <p className="text-sm text-slate-600">{t.guarantee}</p>
        <Link href="/book" className="inline-block font-medium text-teal-800 underline">{t.another}</Link>
      </div>
    </Card>
  );
}

export default function ConfirmationPage() {
  return (
    <main className="mx-auto max-w-xl px-4 py-10">
      <Suspense fallback={<p role="status">Loading booking reference...</p>}><Confirmation /></Suspense>
    </main>
  );
}
