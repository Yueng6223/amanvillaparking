"use client";

import { resourceIssues, type ResourceOption } from "@/lib/resources/model";

type Props = {
  options: ResourceOption[];
  name?: string;
  defaultValue?: string;
  value?: string;
  onChange?: (value: string) => void;
  required?: boolean;
  allowUnavailable?: boolean;
};

function ResourceSelector({ options, name, defaultValue, value, onChange, required, allowUnavailable, label }: Props & { label: string }) {
  return (
    <label className="block text-sm font-medium">{label}
      <select name={name} defaultValue={value === undefined ? defaultValue ?? "" : undefined} value={value}
        onChange={onChange ? event => onChange(event.target.value) : undefined} required={required}
        className="mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm">
        <option value="">Select {label.toLowerCase()}</option>
        {options.map(option => <option key={option.id} value={option.id} disabled={!allowUnavailable && !!option.issue}>
          {option.name} · {option.detail}{option.passenger_capacity === undefined ? ""
            : ` · ${option.passenger_capacity} passengers, ${option.large_suitcase_capacity} large suitcases`}
          {option.issue ? " · " + resourceIssues[option.issue] : ""}
        </option>)}
      </select>
    </label>
  );
}

export function DriverSelector(props: Props) {
  return <ResourceSelector {...props} name={props.name ?? "driverId"} label="Driver" />;
}

export function VehicleSelector(props: Props) {
  return <ResourceSelector {...props} name={props.name ?? "vehicleId"} label="Vehicle" />;
}
