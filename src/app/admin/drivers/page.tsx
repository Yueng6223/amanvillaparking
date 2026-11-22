import Link from "next/link";
import { Badge, Card, PageHeader, Table } from "@/components/ui";
import { DriverEditor } from "@/components/resources/management";
import { requirePageRole } from "@/lib/auth/authorize";
import type { Driver } from "@/lib/resources/model";

export default async function DriversPage() {
  const client = await requirePageRole("admin");
  const { data, error } = await client.from("drivers")
    .select("id, full_name, phone, licence_number, is_active, profile_id")
    .order("full_name");
  const drivers = (data ?? []) as Driver[];

  return (
    <>
      <PageHeader title="Drivers" description="Manage the driver roster, login access and availability." />
      <Card className="mb-5 p-4 sm:p-5">
        <details>
          <summary className="cursor-pointer font-semibold">Add a driver</summary>
          <div className="mt-3"><DriverEditor /></div>
        </details>
      </Card>
      <Card className="p-4 sm:p-5">
        <h2 className="mb-3 font-semibold">Driver roster</h2>
        {error ? <p role="alert">Could not load the driver roster. Refresh to try again.</p>
        : drivers.length === 0 ? <p className="text-sm">No drivers found.</p>
        : <Table headers={["Driver", "Phone", "Licence", "Status", "Login"]}
          rows={drivers.map(driver => [
            <Link href={"/admin/drivers/" + driver.id} key={driver.id} className="font-semibold text-teal-800 underline">{driver.full_name}</Link>,
            driver.phone ?? "—", driver.licence_number,
            <Badge key="active" tone={driver.is_active ? "teal" : "slate"}>{driver.is_active ? "Active" : "Inactive"}</Badge>,
            driver.profile_id ? "Account linked" : "No login linked",
          ])} />}
      </Card>
    </>
  );
}
