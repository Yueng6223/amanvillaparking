import Link from "next/link";
import { ArrowRight, CarFront, Plane } from "lucide-react";

export default function Home() {
  return (
    <main className="grid min-h-screen place-items-center bg-slate-50 px-5">
      <div className="w-full max-w-2xl rounded-xl border border-slate-200 bg-white p-8 text-center">
        <span className="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-teal-700 text-lg font-semibold text-white">
          A
        </span>
        <h1 className="mt-5 text-3xl font-semibold tracking-tight text-slate-950">
          AmanVilla Parking
        </h1>
        <p className="mx-auto mt-3 max-w-lg text-slate-500">
          Parking and airport shuttle management workspace. Public booking and
          operational administration interfaces are ready as mock previews.
        </p>
        <div className="mt-7 flex flex-col justify-center gap-3 sm:flex-row">
          <Link
            href="/book"
            className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-teal-700 px-5 text-sm font-medium text-white"
          >
            <CarFront className="h-4 w-4" />
            Customer booking
          </Link>
          <Link
            href="/admin"
            className="inline-flex h-11 items-center justify-center gap-2 rounded-lg border border-slate-200 px-5 text-sm font-medium text-slate-700"
          >
            Admin dashboard
            <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
        <Link
          href="/driver"
          className="mt-5 inline-flex items-center gap-2 text-sm font-medium text-teal-700"
        >
          <Plane className="h-4 w-4" />
          Driver view
        </Link>
      </div>
    </main>
  );
}
