import type { BookingQuote } from "@/lib/booking/pricing";

export type SourceKind = "register" | "form" | "schedule";
export type Mapping = Record<SourceKind, {
  headers: string[]; mapping: Record<string, number>; fields: Record<string, string>;
}>;
export type ImportLeg = {
  direction: "departure" | "return"; route: string; pickup: string | null; passengers: number | null;
  unsizedBags?: number | null;
  large: number | null; small: number | null; vehicleCount: number | null; charge?: number | null;
  status?: "completed" | "pending" | "cancelled"; conflict?: boolean; unresolved?: boolean; driver?: string | null;
};
export type PreviewRow = {
  bookingReference?: string;
  row: number; legacyId: string; name: string; type: "covered" | "uncovered" | null; quantity: number;
  start: string | null; end: string | null; vehicles: { plate: string | null; model: string | null }[];
  source: { corrected: Record<string, string> }; errors: string[]; warnings: string[];
  decision: "ready" | "blocked" | "existing" | "changed" | "duplicate";
  status?: "completed" | "parked" | "confirmed" | "cancelled";
  quote?: BookingQuote | null; legs: ImportLeg[]; paid?: number; outstanding?: number;
};
export type Preview = {
  cutoff: string; reviewedAt: string; checksum: string; rows: PreviewRow[]; mapping: Mapping;
  supplementalWarnings: { source: string; rows: number[] }[];
  ignoredPlaceholders?: number;
};
export type ImportIssue = Pick<PreviewRow, "row" | "legacyId" | "decision" | "errors" | "warnings">;
export type BatchReport = {
  batch?: string; sourceCount?: number; inserted: number; skipped: number; failed: number;
  review?: number; historicalValue?: number; historicalPaid?: number; issues?: ImportIssue[];
  historicalRevenueByCheckout?: { day: string; bookings: number; value: number }[];
};
export type ImportBatch = {
  id: string; source_file: string; imported_at: string; cutoff_at: string | null; rolled_back_at: string | null;
  booking_count: number; operator: string | null; version: number; report: BatchReport | null;
};
