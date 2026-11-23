export type RouteTiming = { estimated_duration_minutes: number; buffer_minutes: number };

export function RouteTimingFields({ timing }: { timing?: RouteTiming }) {
  const input = "block w-full rounded-md border border-slate-300 bg-white px-3 py-2";
  return <>
    <label>Duration (minutes)<input className={input} name="duration" type="number" min={1} max={1440}
      required defaultValue={timing?.estimated_duration_minutes} /></label>
    <label>Buffer (minutes)<input className={input} name="buffer" type="number" min={0} max={1440}
      required defaultValue={timing?.buffer_minutes ?? 0} /></label>
  </>;
}
