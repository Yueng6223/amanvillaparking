"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import { DriverSelector, VehicleSelector } from "@/components/resources/selectors";
import { localInputDate } from "@/lib/admin-bookings/model";
import type { Availability, DispatchJob } from "@/lib/dispatch/model";
import { checkDispatch, saveDispatch } from "./actions";

const field = "mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const secondary = "rounded-lg border border-slate-300 p-2.5 text-sm font-medium disabled:opacity-60";
const primary = "rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60";
type Pair = { key: string; driverId: string; vehicleId: string };

export function DispatchEditor({ job }: { job: DispatchJob }) {
  const [start, setStart] = useState(localInputDate(job.scheduled_pickup_at));
  const [end, setEnd] = useState(localInputDate(job.expected_end_at));
  const [pairs, setPairs] = useState<Pair[]>(() => job.pairs.map(pair => ({
    key: pair.id, driverId: pair.driver_id ?? "", vehicleId: pair.vehicle_id ?? "",
  })));
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [operation, setOperation] = useState<"check" | "save">("check");
  const [pending, run] = useTransition();
  const nextPair = useRef(0);

  const capacities = pairs.reduce((totals, pair) => {
    const vehicle = availability?.resources.vehicles.find(item => item.id === pair.vehicleId);
    return { seats: totals.seats + (vehicle?.passenger_capacity ?? 0), luggage: totals.luggage + (vehicle?.large_suitcase_capacity ?? 0) };
  }, { seats: 0, luggage: 0 });
  const incomplete = pairs.some(pair => !pair.driverId || !pair.vehicleId);
  const conflict = availability && pairs.some(pair =>
    (pair.driverId && !availability.resources.drivers.some(option => option.id === pair.driverId && !option.issue))
    || (pair.vehicleId && !availability.resources.vehicles.some(option => option.id === pair.vehicleId && !option.issue)));
  const shortage = !!availability && pairs.length > 0 && !incomplete
    && (capacities.seats < availability.passengers || capacities.luggage < availability.suitcases);

  function clearCheck() {
    setAvailability(null);
    setError("");
    setMessage("");
  }

  function check() {
    setOperation("check");
    setError("");
    setMessage("");
    run(async () => {
      const response = await checkDispatch(job.id, start, end);
      setAvailability(response.result ?? null);
      setError(response.error ?? "");
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || (pairs.length && (!availability || incomplete || conflict))) return;
    const data = new FormData(event.currentTarget);
    data.delete("driverId");
    data.delete("vehicleId");
    for (const pair of pairs) {
      data.append("driverId", pair.driverId);
      data.append("vehicleId", pair.vehicleId);
    }
    setOperation("save");
    setError("");
    setMessage("");
    run(async () => {
      const result = await saveDispatch(job.id, job.version, data);
      setError(result.error ?? "");
      setMessage(result.message ?? "");
    });
  }

  function updatePair(key: string, fieldName: "driverId" | "vehicleId", value: string) {
    setPairs(current => current.map(pair => pair.key === key ? { ...pair, [fieldName]: value } : pair));
    setMessage("");
  }

  return (
    <form method="post" onSubmit={submit}>
      <fieldset disabled={pending} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm font-medium">Scheduled pickup (MYT)
            <input className={field} type="datetime-local" name="start" step={1} value={start} required onChange={event => {
              setStart(event.target.value); clearCheck();
            }} />
          </label>
          <label className="block text-sm font-medium">Expected end (MYT)
            <input className={field} type="datetime-local" name="end" step={1} value={end} required onChange={event => {
              setEnd(event.target.value); clearCheck();
            }} />
          </label>
        </div>
        <button type="button" className={secondary} onClick={check}>{pending && operation === "check" ? "Checking..." : "Check availability and recommend vehicles"}</button>
        {availability && <>
          <section className={"space-y-2 rounded-lg p-3 text-sm " + (availability.recommendation.choices.length ? "bg-teal-50" : "bg-amber-50")}>
            <h3 className="font-semibold">{availability.recommendation.choices.length ? "Suggested vehicles" : "Staffing shortage"}</h3>
            <p>{availability.recommendation.availableDrivers} available drivers · {availability.recommendation.availableVehicles} available vehicles</p>
            {availability.recommendation.choices.length > 0 && <ul className="list-inside list-disc">
              {availability.recommendation.choices.map(vehicle => <li key={vehicle.id}>{vehicle.name} · {vehicle.seats} seats · {vehicle.luggage} large suitcases</li>)}
            </ul>}
            {availability.recommendation.reasons.map(reason => <p key={reason}>{reason}</p>)}
            {availability.recommendation.choices.length > 0 && <button type="button" className={secondary} onClick={() => {
              const suggested = availability.recommendation.choices.map(vehicle => ({
                key: "suggested-" + nextPair.current++, driverId: "", vehicleId: vehicle.id,
              }));
              setPairs(suggested);
              setMessage("");
            }}>Use vehicles in assignment draft</button>}
          </section>
          {pairs.map((pair, index) => (
            <fieldset key={pair.key} className="rounded-lg border border-slate-200 p-3">
              <legend className="px-1 text-sm font-semibold">Pair {index + 1}</legend>
              <div className="grid items-end gap-3 lg:grid-cols-[1fr_1fr_auto]">
                <DriverSelector options={availability.resources.drivers.filter(option =>
                  option.id === pair.driverId || !pairs.some(item => item.driverId === option.id))}
                  value={pair.driverId} onChange={value => updatePair(pair.key, "driverId", value)} />
                <VehicleSelector options={availability.resources.vehicles.filter(option =>
                  option.id === pair.vehicleId || !pairs.some(item => item.vehicleId === option.id))}
                  value={pair.vehicleId} onChange={value => updatePair(pair.key, "vehicleId", value)} />
                <button type="button" className={secondary} onClick={() => {
                  setPairs(current => current.filter(item => item.key !== pair.key)); setMessage("");
                }}>Remove pair</button>
              </div>
            </fieldset>
          ))}
          <button type="button" className={secondary} disabled={pairs.length >= 100} onClick={() => {
            setPairs([...pairs, { key: "new-" + nextPair.current++, driverId: "", vehicleId: "" }]);
          }}>Add driver and vehicle pair</button>
          <p className="text-sm">Draft capacity {capacities.seats} / {availability.passengers} passengers · {capacities.luggage} / {availability.suitcases} large suitcases</p>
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
        {message && <p role="status" className="text-sm font-medium text-teal-800">{message}</p>}
        <div>
          <button type="submit" className={primary} disabled={!!pairs.length && (!availability || incomplete || !!conflict)}>
            {pending && operation === "save" ? "Saving..." : pairs.length ? "Save assignments" : "Save schedule without assignments"}
          </button>
        </div>
      </fieldset>
    </form>
  );
}
