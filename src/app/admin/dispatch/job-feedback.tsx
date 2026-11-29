"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useTransition } from "react";

export function DispatchJobFeedback({ closeHref, failed = false }: { closeHref: string; failed?: boolean }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [retrying, retry] = useTransition();
  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => modal?.close();
  }, []);

  function close() {
    dialog.current?.close();
    router.replace(closeHref, { scroll: false });
  }

  return <dialog ref={dialog} aria-labelledby="dispatch-feedback-title" onCancel={event => { event.preventDefault(); close(); }}
    className="fixed inset-0 m-auto w-[min(94vw,32rem)] rounded-xl border border-slate-200 bg-white p-5 shadow-xl backdrop:bg-slate-950/50">
    <h2 id="dispatch-feedback-title" className="font-semibold">Shuttle assignment</h2>
    {failed && !retrying
      ? <p role="alert" className="mt-2 text-sm text-red-800">This shuttle job could not be loaded. Try again.</p>
      : <p role="status" className="mt-2 text-sm text-slate-700">Loading shuttle assignment…</p>}
    <div className="mt-4 flex justify-end gap-2 text-sm font-medium">
      <button type="button" className="rounded-lg border border-slate-300 px-3 py-2" onClick={close}>Close</button>
      {failed && <button type="button" className="rounded-lg bg-teal-700 px-3 py-2 text-white disabled:opacity-60" disabled={retrying}
        onClick={() => retry(() => router.refresh())}>Try again</button>}
    </div>
  </dialog>;
}
