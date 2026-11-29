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
  groupAvailability?: boolean;
  compact?: boolean;
};

function ResourceSelector({ options, name, defaultValue, value, onChange, required, allowUnavailable, groupAvailability, compact, label }: Props & { label: string }) {
  const renderOption = (option: ResourceOption) => <option key={option.id} value={option.id} disabled={!allowUnavailable && !!option.issue}>
    {option.name}{option.detail && " · " + option.detail}{compact || option.passenger_capacity === undefined ? ""
      : ` · ${option.passenger_capacity} passengers, ${option.large_suitcase_capacity} large and ${option.small_suitcase_capacity ?? 0} small suitcases`}
    {option.issue ? " · " + resourceIssues[option.issue] : ""}
  </option>;
  const available = options.filter(option => !option.issue);
  const unavailable = options.filter(option => !!option.issue);
  return (
    <label className="block min-w-0 text-sm font-medium">{label}
      <select name={name} defaultValue={value === undefined ? defaultValue ?? "" : undefined} value={value}
        onChange={onChange ? event => onChange(event.target.value) : undefined} required={required}
        className="mt-1.5 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm">
        <option value="">Select {label.toLowerCase()}</option>
        {groupAvailability ? <>
          {!!available.length && <optgroup label="Available">{available.map(renderOption)}</optgroup>}
          {!!unavailable.length && <optgroup label="Unavailable">{unavailable.map(renderOption)}</optgroup>}
        </> : options.map(renderOption)}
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
