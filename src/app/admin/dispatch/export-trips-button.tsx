"use client";

import { FileDown, LoaderCircle } from "lucide-react";
import { useState } from "react";
import { tripsPdfFilename } from "@/lib/dispatch/export-name";

export function ExportTripsButton({ from, to, filter, disabled }: { from: string; to: string; filter: string; disabled: boolean }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function download() {
    if (pending || disabled) return;
    setPending(true);
    setError("");
    try {
      const query = new URLSearchParams({ from, to, filter });
      const response = await fetch(`/api/admin/dispatch/export?${query}`, { cache: "no-store" });
      if (!response.ok || response.headers.get("content-type") !== "application/pdf") {
        setError(response.status === 404 ? "No upcoming trips match this view." : "The PDF could not be generated. Try again.");
        return;
      }
      const file = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = file;
      link.download = tripsPdfFilename(from, to);
      try {
        document.body.append(link);
        link.click();
      } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(file), 30_000);
      }
    } catch {
      setError("The PDF could not be generated. Try again.");
    } finally {
      setPending(false);
    }
  }

  return <div className="ml-auto text-right">
    <button type="button" disabled={disabled || pending} aria-busy={pending} onClick={() => void download()}
      className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-teal-800 hover:bg-slate-50 disabled:opacity-50">
      {pending ? <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden="true" /> : <FileDown className="size-4" aria-hidden="true" />}
      {pending ? "Generating PDF…" : "Export PDF"}
    </button>
    {error && <p role="alert" className="mt-1 text-sm text-red-800">{error}</p>}
  </div>;
}
