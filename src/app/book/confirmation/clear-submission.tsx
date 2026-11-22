"use client";

import { useEffect } from "react";
import { submissionStorageKey } from "@/lib/booking/receipt";

export function ClearSubmission() {
  useEffect(() => {
    try { sessionStorage.removeItem(submissionStorageKey); } catch {}
  }, []);
  return null;
}
