import { Suspense, type ReactNode } from "react";
import { AdminSidebar } from "@/components/admin-sidebar";
import { LogoutForm } from "@/app/login/forms";
import { requirePageRole } from "@/lib/auth/authorize";
import { BookingNotifications } from "./booking-notifications";

async function AdminShell({ children }: { children: ReactNode }) {
  await requirePageRole("admin");
  return (
    <div className="min-h-screen bg-slate-50 lg:flex">
      <AdminSidebar />
      <main className="min-w-0 flex-1 px-4 py-20 lg:px-8 lg:py-8">
        <BookingNotifications><LogoutForm /></BookingNotifications>
        {children}
      </main>
    </div>
  );
}

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<p className="p-6" role="status">Checking staff access...</p>}>
      <AdminShell>{children}</AdminShell>
    </Suspense>
  );
}
