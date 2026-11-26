export type PricePreviewResult<T> = {
  data?: T;
  error?: "pricing" | "routeFare" | "shuttleCapacity" | "unavailable";
};

export async function loadPricePreview<T>(
  key: string, signal: AbortSignal, publish: (result: PricePreviewResult<T>) => void, request = fetch,
) {
  try {
    const response = await request("/api/book/availability?" + key, { signal });
    const data = await response.json();
    if (signal.aborted) return;
    if (response.ok) publish({ data });
    else publish({ error: data.error === "pricing" || data.error === "routeFare" || data.error === "shuttleCapacity"
      ? data.error : "unavailable" });
  } catch {
    if (!signal.aborted) publish({ error: "unavailable" });
  }
}
