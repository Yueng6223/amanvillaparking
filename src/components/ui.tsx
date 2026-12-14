import type { ReactNode } from "react";

export function cn(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(" ");
}

export function RequiredMark() {
  return <span aria-hidden="true" className="font-bold text-red-600"> *</span>;
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={cn("rounded-xl border border-slate-200 bg-white", className)}>{children}</section>;
}

export function CardHeader({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 border-b border-slate-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
      <div><h2 className="font-semibold text-slate-900">{title}</h2>{description && <p className="mt-1 text-sm text-slate-500">{description}</p>}</div>
      {action}
    </div>
  );
}

export function Badge({ children, tone = "slate" }: { children: ReactNode; tone?: "slate" | "teal" | "amber" | "red" | "blue" }) {
  const tones = { slate: "bg-slate-100 text-slate-700", teal: "bg-teal-50 text-teal-700", amber: "bg-amber-50 text-amber-700", red: "bg-red-50 text-red-700", blue: "bg-blue-50 text-blue-700" };
  return <span className={cn("inline-flex rounded-full px-2.5 py-1 text-xs font-medium", tones[tone])}>{children}</span>;
}

export function PageHeader({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between"><div><h1 className="text-2xl font-semibold tracking-tight text-slate-950">{title}</h1><p className="mt-1 text-sm text-slate-500">{description}</p></div>{action}</div>;
}

type TableHeader = string | { key: string; content: ReactNode; sort?: "ascending" | "descending" };

export function Table({ headers, rows }: { headers: TableHeader[]; rows: ReactNode[][] }) {
  return <div className="overflow-x-auto"><table className="w-full min-w-[680px] text-left text-sm">
    <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr>
      {headers.map(header => typeof header === "string"
        ? <th key={header} scope="col" className="px-5 py-3 font-medium">{header}</th>
        : <th key={header.key} scope="col" aria-sort={header.sort} className="px-5 py-3 font-medium">{header.content}</th>)}
    </tr></thead>
    <tbody className="divide-y divide-slate-100">{rows.map((row, i) => <tr key={i} className="text-slate-700 hover:bg-slate-50/60">
      {row.map((cell, j) => <td key={j} className="px-5 py-4">{cell}</td>)}
    </tr>)}</tbody>
  </table></div>;
}

export function PrimaryButton({ children, type = "button" }: { children: ReactNode; type?: "button" | "submit" }) {
  return <button type={type} className="inline-flex h-10 items-center justify-center rounded-lg bg-teal-700 px-4 text-sm font-medium text-white hover:bg-teal-800">{children}</button>;
}
