import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/ui";
import { requirePageRole } from "@/lib/auth/authorize";
import type { ImportBatch } from "@/lib/legacy-import/model";
import { LegacyImport } from "./legacy-import";

export const metadata: Metadata = { title: "Legacy Booking Import | AmanVilla Parking" };

async function ImportWorkspace() {
  const client = await requirePageRole("admin");
  const { data, error } = await client.rpc("admin_legacy_import_history");
  return <>
    <PageHeader title="Legacy Booking Import" description="Review historical bookings, charges, and shuttle journeys before importing." />
    {error && <p role="alert" className="mb-4 text-sm text-red-700">Import history is unavailable. Check that the import migration is installed.</p>}
    <LegacyImport initialHistory={(data ?? []) as ImportBatch[]} />
  </>;
}

export default function LegacyImportPage() {
  return <Suspense fallback={<p role="status">Loading legacy booking importer…</p>}><ImportWorkspace /></Suspense>;
}
