import { BookingForm } from "./booking-form";

export default function BookPage() {
  return (
    <main className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-5xl items-center gap-2 px-5">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-teal-700 text-sm font-semibold text-white">A</span>
          <span className="font-semibold text-slate-950">AmanVilla Parking</span>
        </div>
      </header>
      <BookingForm />
    </main>
  );
}
