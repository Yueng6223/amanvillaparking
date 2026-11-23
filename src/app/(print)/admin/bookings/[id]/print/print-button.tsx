"use client";

export function PrintButton() {
  return <button type="button" onClick={() => window.print()}
    className="rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800">
    Print / Save as PDF
  </button>;
}
