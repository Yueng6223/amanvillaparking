import { Suspense } from "react";
import Link from "next/link";
import { LogoutForm } from "@/app/login/forms";
import { PageHeader } from "@/components/ui";
import { requirePageRole } from "@/lib/auth/authorize";
import { readDriverSchedule } from "@/lib/auth/driver-jobs";
import { driverCopy, driverLanguage } from "@/lib/driver/copy";
import { DriverPortal } from "./portal";

type Props = { searchParams: Promise<{ lang?: string | string[] }> };
const languages = [
  { key: "en", label: "English", href: "/driver" },
  { key: "ms", label: "Bahasa Malaysia", href: "/driver?lang=ms" },
] as const;

async function DriverDashboard({ searchParams }: Props) {
  const client = await requirePageRole("driver");
  const [params, { schedule, denied }] = await Promise.all([searchParams, readDriverSchedule(client)]);
  const language = driverLanguage(params.lang);
  const t = driverCopy[language];

  return (
    <main lang={language} className="mx-auto min-h-screen max-w-xl px-4 py-6">
      <PageHeader title={t.title} description={t.subtitle} action={<LogoutForm labels={t.signOut} />} />
      <nav aria-label={t.language} className="mb-4 flex flex-wrap gap-2">
        {languages.map(option => <Link key={option.key} href={option.href} lang={option.key} hrefLang={option.key} prefetch={false}
          aria-current={language === option.key ? "page" : undefined}
          className={"rounded-lg border px-3 py-2 text-sm font-medium " +
            (language === option.key ? "border-teal-700 bg-teal-50 text-teal-900" : "border-slate-300")}>
          {option.label}
        </Link>)}
      </nav>
      <DriverPortal key={language} initialSchedule={schedule} initialDenied={denied} language={language} />
    </main>
  );
}

export default function DriverPage(props: Props) {
  return <Suspense fallback={<p className="p-6" role="status">Loading your schedule... <span lang="ms">Memuatkan jadual anda...</span></p>}>
    <DriverDashboard {...props} />
  </Suspense>;
}
