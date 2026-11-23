"use client";

import { Check } from "lucide-react";
import { useEffect, useState } from "react";

export function AssignmentToast() {
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setVisible(false);
      const url = new URL(window.location.href);
      if (url.searchParams.get("notice") === "assignment-saved") {
        url.searchParams.delete("notice");
        window.history.replaceState(null, "", url);
      }
    }, 3000);
    return () => window.clearTimeout(timeout);
  }, []);

  return visible ? (
    <div role="status" className="fixed inset-x-4 bottom-4 z-50 flex items-center gap-2 rounded-lg bg-teal-900 px-4 py-3 text-sm font-medium text-white shadow-lg sm:left-auto sm:right-6">
      <Check aria-hidden="true" className="size-4" />
      Assignment saved
    </div>
  ) : null;
}
