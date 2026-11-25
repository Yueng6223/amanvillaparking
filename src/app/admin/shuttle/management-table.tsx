import type { ReactNode } from "react";
import { Badge } from "@/components/ui";

export const actionButton = "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60";
export const primaryButton = "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60";

export function ActiveBadge({ active }: { active: boolean }) {
  return <Badge tone={active ? "teal" : "slate"}>{active ? "Active" : "Inactive"}</Badge>;
}

export function ManagementTable({ label, headers, rows }: {
  label: string;
  headers: string[];
  rows: { id: string; cells: ReactNode[] }[];
}) {
  return <table role="table" aria-label={label} className="block w-full border-t border-slate-200 text-left text-sm xl:table">
    <thead role="rowgroup" className="sr-only bg-slate-50 text-xs text-slate-600 xl:not-sr-only xl:table-header-group">
      <tr role="row">{headers.map(header => <th key={header} scope="col" className="px-3 py-2.5 font-medium first:pl-5 last:pr-5">{header}</th>)}</tr>
    </thead>
    <tbody role="rowgroup" className="block divide-y divide-slate-200 xl:table-row-group">
      {rows.map(({ id, cells }) => <tr role="row" key={id} className="grid grid-cols-2 gap-x-3 gap-y-2 px-4 py-3 xl:table-row">
        {cells.map((cell, index) => <td role="cell" key={headers[index]}
          className="block min-w-0 wrap-anywhere align-middle last:col-span-2 xl:table-cell xl:px-3 xl:py-2.5 xl:first:pl-5 xl:last:pr-5">
          <span aria-hidden="true" className="mb-0.5 block text-xs font-medium text-slate-500 xl:hidden">{headers[index]}</span>
          {cell}
        </td>)}
      </tr>)}
    </tbody>
  </table>;
}
