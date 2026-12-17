"use client";

import { X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { DriverSelector, VehicleSelector } from "@/components/resources/selectors";
import { displayDate } from "@/lib/admin-bookings/model";
import { transferLabel } from "@/lib/booking/transfers";
import { draftPairs, profileFor, type DraftPair } from "@/lib/dispatch/draft";
import type { Availability, DispatchJob } from "@/lib/dispatch/model";
import { resourceIssues } from "@/lib/resources/model";
import { checkDispatch, saveDispatch } from "./actions";

const secondary = "rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-60";
const primary = "rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60";
const field = "mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const warning = "rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950";
const errorStyle = "rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800";
const unsavedMessage = "Discard unsaved assignment changes?";

function pairValues(pairs: DraftPair[]) {
  return JSON.stringify(pairs.map(({ driverId, vehicleId, profileId }) => [driverId, vehicleId, profileId]));
}

export function DispatchEditor({ job, initial, closeHref, savedHref }: {
  job: DispatchJob; initial: { result?: Availability; error?: string }; closeHref: string; savedHref: string;
}) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [version] = useState(job.version);
  const [pairs, setDraftPairs] = useState(() => draftPairs(job, initial.result));
  const [original, setOriginal] = useState(() => pairValues(pairs));
  const nextPair = useRef(0);
  const [availability, setAvailability] = useState(initial.result ?? null);
  const [checkError, setCheckError] = useState(initial.error ?? "");
  const [saveError, setSaveError] = useState("");
  const [override, setOverride] = useState(false);
  const [reason, setReason] = useState("");
  const [allowIncomplete, setAllowIncomplete] = useState(false);
  const [checking, runCheck] = useTransition();
  const [saving, runSave] = useTransition();
  const [closing, setClosing] = useState(false);

  const stale = version !== job.version;
  const canCheck = job.editable && !stale && !!job.dispatch_start && !!job.dispatch_end
    && job.passengers != null && job.suitcases != null && job.small_suitcases != null
    && job.legacy_review_state !== "unverified" && job.legacy_review_state !== "historical";
  const dirty = original !== pairValues(pairs) || override || !!reason || allowIncomplete;
  const required = job.confirmed_vehicle_count ?? (availability?.suggestedVehicles.length || null);
  const intervalStart = availability?.interval.start ?? job.dispatch_start;
  const intervalEnd = availability?.interval.end ?? job.dispatch_end;
  const estimatedMinutes = intervalStart && intervalEnd ? Math.ceil((Date.parse(intervalEnd) - Date.parse(intervalStart)) / 60_000) : null;
  const drivers = availability?.resources.drivers ?? [];
  const vehicles = availability?.resources.vehicles ?? [];
  const capacities = pairs.reduce((totals, pair) => {
    const profile = profileFor(vehicles.find(vehicle => vehicle.id === pair.vehicleId), pair.profileId);
    return { seats: totals.seats + (profile?.passenger_capacity ?? 0), large: totals.large + (profile?.large_suitcase_capacity ?? 0),
      small: totals.small + (profile?.small_suitcase_capacity ?? 0) };
  }, { seats: 0, large: 0, small: 0 });
  const missingDriver = pairs.some(pair => !pair.driverId);
  const missingVehicle = pairs.some(pair => !pair.vehicleId);
  const duplicates = [pairs.map(pair => pair.driverId), pairs.map(pair => pair.vehicleId)].some(ids => {
    const selected = ids.filter(Boolean);
    return new Set(selected).size !== selected.length;
  });
  const resourceProblems = pairs.flatMap((pair, index) => {
    const driver = drivers.find(driver => driver.id === pair.driverId);
    const vehicle = vehicles.find(vehicle => vehicle.id === pair.vehicleId);
    const problems: string[] = [];
    if (pair.driverId && (!driver || driver.issue)) problems.push(driver?.issue ? `Driver: ${resourceIssues[driver.issue]}` : "Driver is no longer available");
    if (pair.vehicleId && (!vehicle || vehicle.issue)) problems.push(vehicle?.issue ? `Vehicle: ${resourceIssues[vehicle.issue]}` : "Vehicle is no longer available");
    else if (pair.vehicleId && !profileFor(vehicle, pair.profileId)) problems.push("Choose an active capacity profile");
    return problems.map(problem => `Pair ${index + 1} · ${problem}`);
  });
  const shortage = !!availability && pairs.length > 0 && !missingVehicle && !resourceProblems.length && (
    capacities.seats < availability.passengers || capacities.large < availability.suitcases || capacities.small < availability.smallSuitcases);
  const belowConfirmed = pairs.length < (job.confirmed_vehicle_count ?? 0);
  const incomplete = !pairs.length || missingDriver || belowConfirmed;
  const pending = checking || saving || closing;
  const valid = canCheck && !!availability && !missingVehicle && !duplicates && !resourceProblems.length
    && (!incomplete || allowIncomplete) && (!shortage || (override && !!reason.trim()));

  useEffect(() => {
    const modal = dialog.current;
    const trigger = document.activeElement instanceof HTMLElement && document.activeElement.closest(`#trip-${job.id}`)
      ? document.activeElement : document.getElementById(`open-trip-${job.id}`);
    if (modal && !modal.open) modal.showModal();
    return () => {
      if (modal?.open) modal.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [job.id]);

  useEffect(() => {
    if (!dirty || closing) return;
    function warn(event: BeforeUnloadEvent) { event.preventDefault(); }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, closing]);

  function confirmClose() {
    return !saving && (!dirty || window.confirm(unsavedMessage));
  }

  function close(href: string) {
    setClosing(true);
    dialog.current?.close();
    router.replace(href, { scroll: false });
  }

  function check() {
    setSaveError("");
    runCheck(async () => {
      try {
        const response = await checkDispatch(job.id, version);
        if (!availability && !dirty && response.result) {
          const suggested = draftPairs(job, response.result);
          setOriginal(pairValues(suggested));
          setPairs(suggested);
        }
        setAvailability(response.result ?? null);
        setCheckError(response.error ?? "");
      } catch {
        setAvailability(null);
        setCheckError("Availability could not be loaded. Try again.");
      }
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || pending) return;
    const data = new FormData();
    for (const pair of pairs) {
      data.append("driverId", pair.driverId);
      data.append("vehicleId", pair.vehicleId);
      data.append("profileId", pair.profileId);
    }
    if (belowConfirmed && allowIncomplete && pairs.length && !missingDriver) data.set("acceptFewer", "on");
    if (shortage && override) {
      data.set("override", "on");
      data.set("reason", reason);
    }
    setSaveError("");
    runSave(async () => {
      try {
        const result = await saveDispatch(job.id, version, data);
        if (result.message) close(savedHref);
        else setSaveError(result.error ?? "Dispatch could not be saved. Try again.");
      } catch {
        setSaveError("Dispatch could not be saved. Try again.");
      }
    });
  }

  function setPairs(next: Parameters<typeof setDraftPairs>[0]) {
    setDraftPairs(next);
    setAllowIncomplete(false);
    setOverride(false);
    setReason("");
  }

  function updatePair(key: string, fieldName: "driverId" | "vehicleId" | "profileId", value: string) {
    setPairs(current => current.map(pair => pair.key !== key ? pair :
      fieldName === "vehicleId" ? { ...pair, vehicleId: value, profileId: "" } : { ...pair, [fieldName]: value }));
  }

  function applyVehicles(suggested: { id: string; profileId?: string }[]) {
    setPairs(suggested.map(vehicle => ({ key: `pair-${nextPair.current++}`, vehicleId: vehicle.id, profileId: vehicle.profileId ?? "",
      driverId: pairs.find(pair => pair.vehicleId === vehicle.id)?.driverId ?? "" })));
  }

  const status = saving ? "Saving assignment…" : checking ? "Checking availability…" : stale ? "Trip changed. Reopen to continue."
    : !availability ? "Availability not verified" : valid ? incomplete ? "Ready to save without full staffing" : "Ready to save"
      : resourceProblems.length || duplicates ? "Resolve assignment conflicts" : missingVehicle ? "Select a vehicle for each pair"
        : belowConfirmed && !allowIncomplete ? "Review the vehicle count or add another pair"
          : incomplete && !allowIncomplete ? "Select a driver for each pair" : "Review the capacity warning";

  return <dialog ref={dialog} id="dispatch-editor" aria-labelledby="dispatch-editor-title"
    onCancel={event => { event.preventDefault(); if (confirmClose()) close(closeHref); }}
    className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-hidden bg-white p-0 shadow-xl backdrop:bg-slate-950/50 sm:m-auto sm:h-auto sm:max-h-[90dvh] sm:w-[min(94vw,720px)] sm:rounded-2xl sm:border sm:border-slate-200">
    <form onSubmit={submit} className="flex h-full min-h-0 flex-col sm:max-h-[90dvh]">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 sm:px-5">
        <h2 id="dispatch-editor-title" className="text-lg font-semibold">{job.editable ? "Assign driver & vehicle" : "Trip details"}</h2>
        <button type="button" aria-label="Close dialog" className="rounded-lg p-2 hover:bg-slate-100 disabled:opacity-60" disabled={saving}
          onClick={() => { if (confirmClose()) close(closeHref); }}><X className="size-5" aria-hidden="true" /></button>
      </header>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-3 sm:px-5">
        <div className="space-y-2 text-sm">
          <p className="text-slate-600">{job.customer ?? "Unknown customer"} · <Link href={`/admin/bookings/${job.booking_id}`} prefetch={false}
            onNavigate={event => { if (!confirmClose()) event.preventDefault(); }} className="font-medium text-teal-800 underline">{job.reference ?? "View booking"}</Link></p>
          <dl className="space-y-2">
            <div><dt className="font-medium">Requested pickup</dt><dd>{displayDate(job.requested_pickup_at ?? job.dispatch_start ?? job.scheduled_pickup_at)}</dd></div>
            <div>
              <dt className="sr-only">Route</dt>
              <dd className="font-semibold text-teal-950">{job.pickup_location} → {job.destination}</dd>
            </div>
            <div className="flex flex-wrap gap-x-1">
              <dt className="font-medium">Estimated duration (including buffer)</dt>
              <dd>{estimatedMinutes && estimatedMinutes > 0 ? `${estimatedMinutes} min` : "Unavailable"}</dd>
            </div>
          </dl>
        </div>
        <ul aria-label="Trip requirements" className="flex flex-wrap gap-x-4 gap-y-1 rounded-lg bg-slate-50 px-3 py-2 text-sm">
          <li>Passengers <strong>{job.passengers ?? "Unknown"}</strong></li>
          <li>Large luggage <strong>{job.suitcases ?? "Unknown"}</strong></li>
          <li>Small luggage <strong>{job.small_suitcases ?? "Unknown"}</strong></li>
          <li>{job.confirmed_vehicle_count != null ? "Vehicles confirmed" : "Required vehicles"} <strong>{required ?? "Undetermined"}</strong></li>
        </ul>

        {checkError && <p role="alert" className={warning}>{checkError}</p>}
        {stale && !closing && <p role="alert" className={warning}>This trip changed. Close and reopen it to get the latest assignments.</p>}
        {!job.past && job.assignment_conflict && <p role="alert" className={warning}>{job.assignment_conflict}</p>}
        {!job.editable && <p className="text-sm text-slate-600">
          {job.past ? "This trip is in the past. No dispatch is required."
            : job.legacy_review_state === "unverified" ? "Verify the legacy shuttle details in the booking before assigning resources."
              : "This trip is read-only in its current status."}
        </p>}
        {job.shortfall_reviewed && !dirty && <p className={warning}>Understaffed · The current assignment was reviewed.</p>}
        {canCheck && <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2 text-sm">
          <p className="font-medium text-slate-700" role="status">{checking ? "Checking availability…" : availability
            ? `${availability.recommendation.availableDrivers} available drivers · ${availability.recommendation.availableVehicles} available vehicles`
            : "Availability not verified"}</p>
          <button type="button" className="text-xs font-medium text-teal-800 underline disabled:opacity-60" disabled={pending} onClick={check}>Refresh availability</button>
        </div>}

        {availability && <fieldset disabled={pending || stale} className="min-w-0 space-y-2">
          {!availability.suggestedVehicles.length && <p className={warning}>No available vehicle combination meets all passenger and luggage requirements.</p>}
          {availability.recommendation.availableDrivers < (required ?? 1) && <p className={warning}>There are too few available drivers for this trip.</p>}
          {pairs.map((pair, index) => {
            const vehicle = vehicles.find(vehicle => vehicle.id === pair.vehicleId);
            const profiles = vehicle?.profiles?.filter(profile => profile.is_active) ?? [];
            const currentProfile = pair.profileId;
            return <fieldset key={pair.key} className="min-w-0 rounded-lg border border-slate-200 px-3 pb-3">
              <legend className="px-1 text-sm font-semibold">Pair {index + 1}</legend>
              <div className="grid gap-2 sm:grid-cols-[1fr_1fr_0.8fr]">
                <DriverSelector options={drivers.filter(option => option.id === pair.driverId || !pairs.some(item => item.driverId === option.id))}
                  groupAvailability value={pair.driverId} onChange={value => updatePair(pair.key, "driverId", value)} />
                <VehicleSelector options={vehicles.filter(option => option.id === pair.vehicleId || !pairs.some(item => item.vehicleId === option.id))}
                  groupAvailability compact value={pair.vehicleId} onChange={value => updatePair(pair.key, "vehicleId", value)} />
                {pair.vehicleId && <label className="block min-w-0 text-sm font-medium">Capacity profile
                  <select className={field} value={currentProfile} onChange={event => updatePair(pair.key, "profileId", event.target.value)}>
                    <option value="">{vehicle?.profiles && !profiles.some(profile => profile.name === "Standard") ? "Select a profile" : "Use standard capacity"}</option>
                    {currentProfile && !profiles.some(profile => profile.id === currentProfile) && <option value={currentProfile} disabled>Unavailable profile</option>}
                    {profiles.filter(profile => profile.name !== "Standard" || profile.id === currentProfile).map(profile =>
                      <option key={profile.id} value={profile.id}>{profile.name}</option>)}
                  </select>
                </label>}
              </div>
              <button type="button" className="mt-2 text-xs font-medium text-slate-700 underline" aria-label={`Remove pair ${index + 1}`}
                onClick={() => setPairs(current => current.filter(item => item.key !== pair.key))}>Remove pair</button>
            </fieldset>;
          })}
          <button type="button" className={secondary} disabled={pairs.length >= 100} onClick={() => {
            setPairs([...pairs, { key: `pair-${nextPair.current++}`, driverId: "", vehicleId: "", profileId: "" }]);
          }}>Add pair</button>
          {duplicates && <p role="alert" className={errorStyle}>Use a different driver and vehicle for each pair.</p>}
          {!!resourceProblems.length && <ul role="alert" className={errorStyle}>{resourceProblems.map(problem => <li key={problem}>{problem}</li>)}</ul>}
          {incomplete && !missingVehicle && <div className={warning + " space-y-1"}>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={allowIncomplete}
                onChange={event => setAllowIncomplete(event.target.checked)} />
              {!pairs.length ? "Save the schedule without assignments" : missingDriver ? "Save these vehicles without all drivers"
                : `Confirm ${pairs.length} of ${job.confirmed_vehicle_count} vehicles and save as understaffed`}
            </label>
            <p>{!pairs.length || missingDriver ? "This trip will still need a driver and vehicle for each assignment."
              : "The trip will keep its yellow Understaffed label. The confirmed fare stays the same."}</p>
          </div>}
          {shortage && <div className={warning + " space-y-2"}>
            <p className="font-semibold">The draft does not meet passenger or luggage requirements.</p>
            <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={override}
              onChange={event => setOverride(event.target.checked)} /> I reviewed the shortage and authorize this override.</label>
            {override && <label className="block font-medium">Override reason<textarea className={field} rows={2}
              maxLength={500} value={reason} onChange={event => setReason(event.target.value)} /></label>}
          </div>}
        </fieldset>}

        <details className="rounded-lg border border-slate-200 px-3 py-2 text-sm">
          <summary className="cursor-pointer font-semibold text-slate-700">Suggested Vehicles and Capacity</summary>
          <div className="mt-2 space-y-3">
            <p>{transferLabel(job.transfer_preference, job.kind)}{job.flight && ` · Flight ${job.flight}`}</p>
            {job.notes && <p className="whitespace-pre-wrap break-words">{job.notes}</p>}
            {!availability && job.pairs.map(pair => <p key={pair.id}>{pair.driver_name ?? "Driver missing"} · {pair.vehicle_name ?? "Vehicle missing"}
              {pair.profile_name && ` · ${pair.profile_name}`}{pair.driver_issue && ` · Driver: ${resourceIssues[pair.driver_issue]}`}
              {pair.vehicle_issue && ` · Vehicle: ${resourceIssues[pair.vehicle_issue]}`}</p>)}
            {availability && <>
              <div>
                <p>Draft capacity {capacities.seats} / {availability.passengers} passengers · {capacities.large} / {availability.suitcases} large and {capacities.small} / {availability.smallSuitcases} small luggage</p>
                <ul>{availability.suggestedVehicles.map(vehicle => <li key={vehicle.id}>{vehicle.name}{vehicle.profileName && ` · ${vehicle.profileName}`}
                  {` · ${vehicle.seats} seats, ${vehicle.luggage} large and ${vehicle.smallLuggage ?? "unknown"} small luggage`}</li>)}</ul>
                {availability.recommendation.reasons.map(text => <p key={text}>{text}</p>)}
                {!!availability.suggestedVehicles.length && <button type="button" disabled={pending || stale} className={secondary + " mt-1"}
                  onClick={() => applyVehicles(availability.suggestedVehicles)}>Use suggested vehicles</button>}
              </div>
              <ul>{[...drivers, ...vehicles].filter(resource => resource.issue).map(resource =>
                <li key={resource.id}>{resource.name} · {resource.issue && resourceIssues[resource.issue]}</li>)}</ul>
            </>}
          </div>
        </details>
        {!!job.issues?.length && <div className={warning}>
          <h3 className="font-semibold">Driver reports</h3>
          <ul>{job.issues.map(issue => <li key={issue.id} className="whitespace-pre-wrap break-words">{issue.driver ?? "Driver"} · {issue.description} · {displayDate(issue.created_at)}</li>)}</ul>
        </div>}
      </div>
      <footer className="shrink-0 space-y-2 border-t border-slate-200 bg-white px-4 py-3 sm:px-5">
        {saveError && <p role="alert" className={errorStyle}>{saveError}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className={`text-sm ${valid ? "text-teal-800" : "text-slate-600"}`}>{job.editable ? status : "Read-only trip"}</p>
          <div className="ml-auto flex gap-2">
            <button type="button" className={secondary} disabled={saving} onClick={() => { if (confirmClose()) close(closeHref); }}>{job.editable ? "Cancel" : "Close"}</button>
            {job.editable && <button type="submit" className={primary} disabled={!valid || pending}>Save assignment</button>}
          </div>
        </div>
      </footer>
    </form>
  </dialog>;
}
