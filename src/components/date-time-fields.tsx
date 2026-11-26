const halfHours = Array.from({ length: 48 }, (_, slot) =>
  String(Math.floor(slot / 2)).padStart(2, "0") + (slot % 2 === 0 ? ":00" : ":30"));

type TimeSelectProps = {
  name: string;
  className: string;
  defaultValue?: string;
  required?: boolean;
  allowEndOfDay?: boolean;
  label?: string;
  placeholder?: string;
  value?: string;
  onChange?: (value: string) => void;
};

export function TimeSelect({ name, className, defaultValue = "", required, allowEndOfDay, label,
  placeholder = "Select time", value, onChange }: TimeSelectProps) {
  const current = defaultValue.replace(/^([0-2]\d:[0-5]\d):00$/, "$1");
  const standard = allowEndOfDay ? [...halfHours, "24:00"] : halfHours;
  const options = current && !standard.includes(current) ? [...standard, current].sort() : standard;

  return (
    <select name={name} className={className} aria-label={label} defaultValue={value === undefined ? current : undefined} value={value} onChange={onChange ? event => onChange(event.target.value) : undefined} required={required}>
      <option value="">{placeholder}</option>
      {options.map(time => <option key={time} value={time}>{time}</option>)}
    </select>
  );
}

export function DateTimeFields({ name, label, className, defaultValue = "", required, dateLabel = "Date",
  timeLabel = "Time", timePlaceholder, value, onChange }: {
  name: string; label: string; className: string; defaultValue?: string; required?: boolean;
  dateLabel?: string; timeLabel?: string; timePlaceholder?: string;
  value?: string; onChange?: (value: string) => void;
}) {
  const [date, time] = (value ?? defaultValue).split("T");
  return (
    <fieldset className="min-w-0">
      <legend className="text-sm font-medium">{label}</legend>
      <div className="grid grid-cols-2 gap-2">
        <input name={name + "Date"} type="date" className={className + " min-w-0"}
          aria-label={label + " (" + dateLabel + ")"} defaultValue={value === undefined ? date : undefined}
          value={value === undefined ? undefined : date ?? ""} onChange={onChange ? event => onChange(event.target.value + "T" + (time ?? "")) : undefined}
          required={required} />
        <TimeSelect name={name + "Time"} label={label + " (" + timeLabel + ")"} className={className}
          defaultValue={time} value={value === undefined ? undefined : time ?? ""}
          onChange={onChange ? chosen => onChange((date ?? "") + "T" + chosen) : undefined}
          required={required} placeholder={timePlaceholder} />
      </div>
    </fieldset>
  );
}
