"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { BarChart3, BusFront, CalendarCheck, CarFront, ChevronLeft, Menu, Settings, ShieldCheck, Tag, Truck, WalletCards, X } from "lucide-react";
import { cn } from "./ui";

const links = [
  { href: "/admin", label: "Overview", icon: BarChart3 },
  { href: "/admin/bookings", label: "Bookings", icon: CalendarCheck },
  { href: "/admin/parking", label: "Parking", icon: CarFront },
  { href: "/admin/dispatch", label: "Dispatch", icon: Truck },
  { href: "/admin/shuttle", label: "Shuttle Management", icon: BusFront },
  { href: "/admin/payments", label: "Payments", icon: WalletCards },
  { href: "/admin/pricing", label: "Pricing", icon: Tag },
  { href: "/admin/settings", label: "Settings", icon: Settings },
  { href: "/admin/administrators", label: "Administrators", icon: ShieldCheck },
];

export function AdminSidebar() {
  const pathname = usePathname();
  const isShuttleDetail = pathname.startsWith("/admin/drivers/") || pathname.startsWith("/admin/vehicles/");
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  const content = <div className="flex h-full flex-col"><div className="flex h-16 items-center justify-between border-b border-slate-200 px-4"><Link href="/admin" className="flex items-center gap-2 font-semibold text-slate-950"><span className="grid h-8 w-8 place-items-center rounded-lg bg-teal-700 text-sm text-white">A</span>{!collapsed && <span>AmanVilla</span>}</Link><button className="hidden lg:block text-slate-400" onClick={() => setCollapsed(!collapsed)} aria-label="Collapse sidebar"><ChevronLeft className={cn("h-4 w-4", collapsed && "rotate-180")}/></button><button className="lg:hidden" onClick={() => setOpen(false)} aria-label="Close navigation"><X className="h-5 w-5"/></button></div><nav className="flex-1 space-y-1 p-3">{links.map(({ href, label, icon: Icon }) => { const active = pathname === href || (href === "/admin/shuttle" && isShuttleDetail); return <Link key={href} href={href} title={collapsed ? label : undefined} onClick={() => setOpen(false)} className={cn("flex h-10 items-center gap-3 rounded-lg px-3 text-sm font-medium", active ? "bg-teal-50 text-teal-800" : "text-slate-600 hover:bg-slate-50 hover:text-slate-950", collapsed && "justify-center px-0")}><Icon className="h-[18px] w-[18px] shrink-0"/><span className={collapsed ? "hidden" : ""}>{label}</span></Link>})}</nav><div className="border-t border-slate-200 p-3"><div className={cn("flex items-center gap-3 rounded-lg px-2 py-2", collapsed && "justify-center px-0")}><span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-slate-900 text-xs text-white">AM</span>{!collapsed && <div><p className="text-sm font-medium text-slate-900">Admin Mock</p><p className="text-xs text-slate-500">Operations</p></div>}</div></div></div>;

  return <><button onClick={() => setOpen(true)} className="fixed left-4 top-4 z-40 grid h-10 w-10 place-items-center rounded-lg border border-slate-200 bg-white lg:hidden" aria-label="Open navigation"><Menu className="h-5 w-5"/></button>{open && <div className="fixed inset-0 z-50 bg-slate-950/20 lg:hidden" onClick={() => setOpen(false)} />}<aside className={cn("fixed inset-y-0 left-0 z-50 border-r border-slate-200 bg-white transition-transform lg:static lg:z-0", open ? "translate-x-0" : "-translate-x-full lg:translate-x-0", collapsed ? "w-[76px]" : "w-64")}>{content}</aside></>;
}
