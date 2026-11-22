import { Card } from "@/components/ui";
import { LoginForm } from "./forms";

export default function LoginPage() {
  return (
    <main className="grid min-h-screen place-items-center bg-slate-50 px-5">
      <Card className="w-full max-w-md p-7">
        <h1 className="mb-6 text-2xl font-semibold text-slate-950">AmanVilla staff sign-in</h1>
        <LoginForm />
      </Card>
    </main>
  );
}
