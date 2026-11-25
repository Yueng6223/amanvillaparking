"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { DriverSelector, VehicleSelector } from "@/components/resources/selectors";
import { displayDate } from "@/lib/admin-bookings/model";
import type { Availability, DispatchJob } from "@/lib/dispatch/model";
import { resourceIssues } from "@/lib/resources/model";
import { checkDispatch, saveDispatch } from "./actions";

const field = "mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const secondary = "rounded-lg border border-slate-300 p-2.5 text-sm font-medium disabled:opacity-60";
const primary = "rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60";
type Pair = { key: string; driverId: string; vehicleId: string };

export function DispatchEditor({ job, initial, savedHref }: { job: DispatchJob; initial: { result?: Availability; error?: string }; savedHref: string }) {
  const router = useRouter();
  const hasInterval = !!job.dispatch_start && !!job.dispatch_end;
  const [pairs, setPairs] = useState<Pair[]>(() => job.pairs.length ? job.pairs.map(pair => ({
    key: pair.id, driverId: pair.driver_id ?? "", vehicleId: pair.vehicle_id ?? "",
  })) : initial.result ? [{ key: "initial", driverId: "", vehicleId: "" }] : []);
  const [availability, setAvailability] = useState<Availability | null>(initial.result ?? null);
  const [error, setError] = useState(initial.error ?? "");
  const [operation, setOperation] = useState<"check" | "save">("check");
  const [pending, run] = useTransition();
  const nextPair = useRef(0);

  const capacities = pairs.reduce((totals, pair) => {
    const vehicle = availability?.resources.vehicles.find(item => item.id === pair.vehicleId);
    return { seats: totals.seats + (vehicle?.passenger_capacity ?? 0), luggage: totals.luggage + (vehicle?.large_suitcase_capacity ?? 0),
      small: totals.small + (vehicle?.small_suitcase_capacity ?? 0) };
  }, { seats: 0, luggage: 0, small: 0 });
  const incomplete = pairs.some(pair => !pair.driverId || !pair.vehicleId);
  const conflict = availability && pairs.some(pair =>
    (pair.driverId && !availability.resources.drivers.some(option => option.id === pair.driverId && !option.issue))
    || (pair.vehicleId && !availability.resources.vehicles.some(option => option.id === pair.vehicleId && !option.issue)));
  const shortage = !!availability && pairs.length > 0 && !incomplete
    && (capacities.seats < availability.passengers || capacities.luggage < availability.suitcases || capacities.small < availability.smallSuitcases);
  const unavailableDrivers = availability?.resources.drivers.filter(driver => driver.issue) ?? [];

  function check() {
    setOperation("check");
    setError("");
    run(async () => {
      const response = await checkDispatch(job.id, job.version);
      setAvailability(response.result ?? null);
      setError(response.error ?? "");
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hasInterval || pending || (pairs.length && (!availability || incomplete || conflict))) return;
    const data = new FormData(event.currentTarget);
    data.delete("driverId");
    data.delete("vehicleId");
    for (const pair of pairs) {
      data.append("driverId", pair.driverId);
      data.append("vehicleId", pair.vehicleId);
    }
    setOperation("save");
    setError("");
    run(async () => {
      const result = await saveDispatch(job.id, job.version, data);
      if (result.error) setError(result.error);
      else if (result.message) router.replace(savedHref, { scroll: false });
    });
  }

  function updatePair(key: string, fieldName: "driverId" | "vehicleId", value: string) {
    setPairs(current => current.map(pair => pair.key === key ? { ...pair, [fieldName]: value } : pair));
  }

  return (
    <form method="post" onSubmit={submit}>
      <fieldset disabled={pending} className="min-w-0 space-y-3">
        {hasInterval && <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-slate-700">Availability checked for {displayDate(job.dispatch_start ?? null)} to {displayDate(job.dispatch_end ?? null)} (MYT)</p>
          <button type="button" className={secondary} onClick={check}>{pending && operation === "check" ? "Checking..." : "Refresh availability"}</button>
        </div>}
        {availability && <>
          {!!unavailableDrivers.length && <details className="rounded-lg border border-slate-200 p-2.5 text-sm"
            open={availability.recommendation.availableDrivers === 0 || undefined}>
            <summary className="cursor-pointer font-medium text-slate-700">Unavailable drivers ({unavailableDrivers.length})</summary>
            <ul className="mt-2 space-y-1 text-slate-700">
              {unavailableDrivers.map(driver => <li key={driver.id}>
                {driver.name}{driver.issue && " · " + resourceIssues[driver.issue]}
              </li>)}
            </ul>
          </details>}
          <section className={"space-y-2 rounded-lg p-3 text-sm " + (availability.recommendation.choices.length ? "bg-teal-50" : "bg-amber-50")}>
            <h3 className="font-semibold">{availability.recommendation.choices.length ? "Suggested vehicles" : "Staffing shortage"}</h3>
            <p>{availability.recommendation.availableDrivers} available drivers · {availability.recommendation.availableVehicles} available vehicles</p>
            {availability.recommendation.choices.length > 0 && <ul className="list-inside list-disc">
              {availability.recommendation.choices.map(vehicle => <li key={vehicle.id}>{vehicle.name} · {vehicle.seats} seats · {vehicle.luggage} large and {vehicle.smallLuggage ?? 0} small suitcases</li>)}
            </ul>}
            {availability.recommendation.reasons.map(reason => <p key={reason}>{reason}</p>)}
            {availability.recommendation.choices.length > 0 && <button type="button" className={secondary} onClick={() => {
              const suggested = availability.recommendation.choices.map(vehicle => ({
                key: "suggested-" + nextPair.current++, driverId: "", vehicleId: vehicle.id,
              }));
              setPairs(suggested);
            }}>Use vehicles in assignment draft</button>}
          </section>
          {pairs.map((pair, index) => (
            <fieldset key={pair.key} className="rounded-lg border border-slate-200 p-3">
              <legend className="px-1 text-sm font-semibold">Pair {index + 1}</legend>
              <div className="grid items-end gap-3 lg:grid-cols-[1fr_1fr_auto]">
                <DriverSelector options={availability.resources.drivers.filter(option =>
                  option.id === pair.driverId || !pairs.some(item => item.driverId === option.id))}
                  groupAvailability value={pair.driverId} onChange={value => updatePair(pair.key, "driverId", value)} />
                <VehicleSelector options={availability.resources.vehicles.filter(option =>
                  option.id === pair.vehicleId || !pairs.some(item => item.vehicleId === option.id))}
                  groupAvailability value={pair.vehicleId} onChange={value => updatePair(pair.key, "vehicleId", value)} />
                <button type="button" className={secondary} onClick={() => {
                  setPairs(current => current.filter(item => item.key !== pair.key));
                }}>Remove pair</button>
              </div>
            </fieldset>
          ))}
          <button type="button" className={secondary} disabled={pairs.length >= 100} onClick={() => {
            setPairs([...pairs, { key: "new-" + nextPair.current++, driverId: "", vehicleId: "" }]);
          }}>Add driver and vehicle pair</button>
          <p className="text-sm">Draft capacity {capacities.seats} / {availability.passengers} passengers · {capacities.luggage} / {availability.suitcases} large suitcases · {capacities.small} / {availability.smallSuitcases} small suitcases</p>
          {conflict && <p role="alert" className="text-sm font-semibold text-red-700">Replace or remove unavailable resources before saving.</p>}
          {shortage && (
            <section className="space-y-2 rounded-lg bg-amber-50 p-3 text-sm">
              <p className="font-semibold">The draft does not meet passenger or luggage requirements.</p>
              <label className="flex items-center gap-2"><input type="checkbox" name="override" required /> I reviewed the shortage and authorize this override.</label>
              <label className="block font-medium">Override reason<textarea name="reason" className={field} rows={2} maxLength={500} required /></label>
            </section>
          )}
        </>}
        {error && <p role="alert" className="text-sm font-medium text-red-700">{error}</p>}
        {hasInterval && <div>
          <button type="submit" className={primary} disabled={!hasInterval || (!!pairs.length && (!availability || incomplete || !!conflict))}>
            {pending && operation === "save" ? "Saving..." : pairs.length ? "Save assignments" : "Save schedule without assignments"}
          </button>
        </div>}
      </fieldset>
    </form>
  );
}
