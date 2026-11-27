"use client";

import { Bell, Volume2, VolumeX } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";

type Booking = { id: string; reference: string | null; created_at: string };
type Feed = { checkedAt: string; bookings: Booking[] };
type Banner = { latest: Booking; count: number };
const pollInterval = 15_000;
const overlap = 60_000;

function playChime(audio: AudioContext) {
  if (audio.state !== "running") return;

  const start = audio.currentTime;
  for (const [index, frequency] of [659.25, 880].entries()) {
    const note = audio.createOscillator();
    const volume = audio.createGain();
    const time = start + index * 0.14;
    note.frequency.value = frequency;
    volume.gain.setValueAtTime(0, time);
    volume.gain.linearRampToValueAtTime(0.12, time + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.001, time + 0.2);
    note.connect(volume).connect(audio.destination);
    note.start(time);
    note.stop(time + 0.21);
  }
}

export function BookingNotifications({ children }: { children: ReactNode }) {
  const audio = useRef<AudioContext | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [soundUnavailable, setSoundUnavailable] = useState(false);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [feedUnavailable, setFeedUnavailable] = useState(false);

  async function toggleSound() {
    if (audio.current) {
      const context = audio.current;
      audio.current = null;
      setSoundEnabled(false);
      await context.close().catch(() => {});
      return;
    }

    let context: AudioContext | undefined;
    try {
      context = new AudioContext();
      audio.current = context;
      await context.resume();
      if (audio.current !== context) return;
      setSoundEnabled(true);
      setSoundUnavailable(false);
    } catch {
      if (audio.current === context) {
        audio.current = null;
        await context.close().catch(() => {});
      }
      setSoundUnavailable(true);
    }
  }

  useEffect(() => {
    let openedAt: string | undefined;
    let since: string | undefined;
    let pending: AbortController | undefined;
    let denied = false;
    const seen = new Map<string, string>();

    async function checkBookings() {
      if (pending || denied) return;
      const controller = new AbortController();
      pending = controller;
      try {
        const query = since ? "?since=" + encodeURIComponent(since) : "";
        const response = await fetch("/api/admin/bookings/notifications" + query, {
          cache: "no-store", signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403) {
          denied = true;
          setBanner(null);
          setFeedUnavailable(false);
          return;
        }
        if (!response.ok) throw new Error("Booking notifications unavailable");
        const feed = await response.json() as Feed;
        if (controller.signal.aborted) return;
        setFeedUnavailable(false);

        openedAt ??= feed.checkedAt;
        // Look back briefly to catch bookings committed after the previous query started.
        since = new Date(Math.max(Date.parse(openedAt), Date.parse(feed.checkedAt) - overlap)).toISOString();
        const fresh = feed.bookings.filter(booking => !seen.has(booking.id));
        for (const booking of fresh) seen.set(booking.id, booking.created_at);
        for (const [id, timestamp] of seen) {
          if (Date.parse(timestamp) < Date.parse(since)) seen.delete(id);
        }

        if (fresh.length) {
          setBanner(current => ({ latest: fresh[0], count: (current?.count ?? 0) + fresh.length }));
          if (audio.current) playChime(audio.current);
        }
      } catch {
        if (!controller.signal.aborted) setFeedUnavailable(true);
      } finally {
        pending = undefined;
      }
    }

    void checkBookings();
    const timer = window.setInterval(checkBookings, pollInterval);
    window.addEventListener("focus", checkBookings);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", checkBookings);
      pending?.abort();
      const context = audio.current;
      audio.current = null;
      if (context) void context.close().catch(() => {});
    };
  }, []);

  const title = banner?.count === 1 ? "New booking received" : banner ? `${banner.count} new bookings received` : "";
  return <div className="mb-4 space-y-2">
    <div className="flex flex-wrap items-start justify-end gap-2">
      <button type="button" onClick={() => void toggleSound()}
        className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-white">
        {soundEnabled ? <VolumeX className="size-4" aria-hidden="true" /> : <Volume2 className="size-4" aria-hidden="true" />}
        {soundEnabled ? "Disable sound" : "Enable sound"}
      </button>
      {children}
    </div>
    {soundUnavailable && <p role="status" className="text-right text-sm text-amber-800">Sound could not be enabled.</p>}
    {feedUnavailable && <p role="status" className="text-sm text-amber-800">Booking notifications are temporarily unavailable. Retrying automatically.</p>}
    <span role="status" className="sr-only">{title}{banner?.latest.reference ? ` ${banner.latest.reference}` : ""}</span>
    {banner && <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-950">
      <div className="flex items-center gap-2">
        <Bell className="size-4 shrink-0" aria-hidden="true" />
        <div><p className="font-semibold">{title}</p>{banner.latest.reference && <p>{banner.latest.reference}</p>}</div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Link href={banner.count === 1 ? `/admin/bookings/${banner.latest.id}` : "/admin/bookings"}
          className="font-semibold underline" onClick={() => setBanner(null)}>{banner.count === 1 ? "View booking" : "View bookings"}</Link>
        <button type="button" className="rounded-md border border-teal-300 px-2 py-1 hover:bg-white"
          onClick={() => setBanner(null)}>Dismiss</button>
      </div>
    </div>}
  </div>;
}
