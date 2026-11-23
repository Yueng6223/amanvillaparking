import { displayDate, parkingLabels, paymentLabels, staffingLabels, statusLabels, type BookingRow } from "./model";

const columns = [
  "Booking reference", "Customer name", "Phone", "Submitted (MYT)", "Check-in (MYT)", "Check-out (MYT)",
  "Parking type", "Spaces", "Payment status", "Booking status", "Shuttle staffing",
];

function csvCell(value: string | number | null) {
  if (typeof value === "number") return String(value);
  const text = value ?? "";
  // Spreadsheet applications can interpret customer-supplied text as a formula.
  const safe = /^[\t\r\n]|^\s*[=+\-@＝＋－＠]/u.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function bookingsCsv(rows: BookingRow[]) {
  const values = rows.map(booking => [
    booking.reference, booking.customer_name, booking.customer_phone, displayDate(booking.created_at),
    booking.parking_start_at ? displayDate(booking.parking_start_at) : null,
    booking.parking_end_at ? displayDate(booking.parking_end_at) : null,
    booking.parking_type ? parkingLabels[booking.parking_type] : null,
    booking.spaces, paymentLabels[booking.payment_status], statusLabels[booking.status], staffingLabels[booking.staffing],
  ]);
  return "\uFEFF" + [columns, ...values].map(row => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
