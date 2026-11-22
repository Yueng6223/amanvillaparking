import { Card } from "@/components/ui";
import { SetPasswordForm } from "../forms";

export default function SetupPage() {
  return (
    <main className="grid min-h-screen place-items-center bg-slate-50 px-5">
      <Card className="w-full max-w-md p-7">
        <h1 className="mb-4 text-2xl font-semibold">Set your staff password</h1>
        <SetPasswordForm />
      </Card>
    </main>
  );
}
