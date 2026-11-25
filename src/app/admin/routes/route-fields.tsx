export type RouteSettings = { estimated_duration_minutes: number; buffer_minutes: number; fare_myr: number | string | null };

export function RouteSettingsFields({ timing }: { timing?: RouteSettings }) {
  const input = "block w-full rounded-md border border-slate-300 bg-white px-3 py-2";
  return <>
    <label>Duration (minutes)<input className={input} name="duration" type="number" min={1} max={1440}
      required defaultValue={timing?.estimated_duration_minutes} /></label>
    <label>Buffer (minutes)<input className={input} name="buffer" type="number" min={0} max={1440}
      required defaultValue={timing?.buffer_minutes ?? 0} /></label>
    <label>Fare per vehicle per trip (MYR)<input className={input} name="fare" type="number" min={0} max="9999999999.99"
      step="0.01" defaultValue={timing?.fare_myr ?? ""} /></label>
  </>;
}
