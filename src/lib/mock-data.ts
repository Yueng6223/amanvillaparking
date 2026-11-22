export const mockBookings = [
  { id: "BK-1048", guest: "Nur Aisyah", vehicle: "VLT 2184", service: "Parking + Shuttle", parking: "Bay A-12", date: "24 Nov 2026, 09:30", status: "Confirmed" },
  { id: "BK-1047", guest: "Daniel Tan", vehicle: "WXY 8841", service: "Parking", parking: "Bay C-04", date: "24 Nov 2026, 11:15", status: "Checked in" },
  { id: "BK-1046", guest: "Siti Rahman", vehicle: "QAB 3309", service: "Airport Shuttle", parking: "—", date: "24 Nov 2026, 14:00", status: "Pending" },
  { id: "BK-1045", guest: "Marcus Lee", vehicle: "JPD 9128", service: "Parking + Shuttle", parking: "Bay B-08", date: "23 Nov 2026, 18:45", status: "Completed" },
];

export const formatMYR = (value: number) => new Intl.NumberFormat("en-MY", { style: "currency", currency: "MYR", minimumFractionDigits: 2 }).format(value);

export const kualaLumpurDate = (date: string) => new Intl.DateTimeFormat("en-MY", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kuala_Lumpur" }).format(new Date(date));
