import "server-only";

import { join } from "node:path";
import PDFDocument from "pdfkit";
import { dayLabel, malaysiaDate } from "@/lib/parking/calendar";
import type { DispatchJob } from "./model";

const columns = [
  ["Booking ref.", 62], ["Pickup date", 52], ["Pickup time", 43], ["Expected end", 59], ["Trip / flight", 54],
  ["Origin", 72], ["Destination", 72], ["Customer", 86], ["Passengers", 50], ["Large bags", 37], ["Small bags", 37],
  ["Drivers", 75], ["Vehicles / plates", 86],
] as const;
const width = columns.reduce((sum, [, size]) => sum + size, 0);
const margin = 28;
const top = 85;
const padding = 4;
const leading = 12;
const zone = "Asia/Kuala_Lumpur";
const shortDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: zone });
const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: zone });
const han = /\p{Script=Han}/u;

function fontFor(text: string) {
  return han.test(text) ? "CJK" : "Body";
}

function wrap(doc: PDFKit.PDFDocument, text: string, column: number) {
  const available = columns[column][1] - 2 * padding;
  doc.fontSize(8);
  const fits = (line: string) => doc.font(fontFor(line)).widthOfString(line) <= available;
  return text.split("\n").flatMap(paragraph => {
    const lines: string[] = [];
    let line = "";
    for (const word of paragraph.trim().split(/\s+/u)) {
      const candidate = line ? `${line} ${word}` : word;
      if (fits(candidate)) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      line = "";
      for (const char of word) {
        if (line && !fits(line + char)) {
          lines.push(line);
          line = "";
        }
        line += char;
      }
    }
    return [...lines, line];
  });
}

function tripCells(doc: PDFKit.PDFDocument, trip: DispatchJob) {
  const pickup = trip.scheduled_pickup_at ?? trip.requested_pickup_at;
  const end = trip.expected_end_at;
  const pickupDate = pickup ? shortDate.format(new Date(pickup)) : "-";
  const endDate = end && (!pickup || malaysiaDate(new Date(pickup)) !== malaysiaDate(new Date(end))) ? `${shortDate.format(new Date(end))}\n` : "";
  const cells = [
    (trip.reference ?? "-") + (trip.shortfall_reviewed ? "\nUnderstaffed" : ""), pickupDate, pickup ? clock.format(new Date(pickup)) + (trip.scheduled_pickup_at ? "" : "\nRequested") : "-",
    end ? endDate + clock.format(new Date(end)) : "-", `${trip.kind === "departure" ? "Departure" : "Return"}${trip.flight ? `\n${trip.flight}` : ""}`,
    trip.pickup_location, trip.destination, trip.customer ?? "-", String(trip.passengers ?? "Unknown"),
    String(trip.suitcases ?? "Unknown"), String(trip.small_suitcases ?? "Unknown"),
  ].map((text, index) => wrap(doc, text, index));

  const drivers: string[] = [];
  const vehicles: string[] = [];
  for (const [index, pair] of trip.pairs.entries()) {
    const prefix = trip.pairs.length > 1 ? `${index + 1}. ` : "";
    const driver = wrap(doc, prefix + (pair.driver_name ?? "Unassigned"), 11);
    const vehicle = wrap(doc, prefix + (pair.vehicle_name ?? "Unassigned") + (pair.plate ? ` (${pair.plate})` : ""), 12);
    const lines = Math.max(driver.length, vehicle.length);
    drivers.push(...driver, ...Array<string>(lines - driver.length).fill(""));
    vehicles.push(...vehicle, ...Array<string>(lines - vehicle.length).fill(""));
  }
  return [...cells, drivers.length ? drivers : ["-"], vehicles.length ? vehicles : ["-"]];
}

export async function renderTripsPdf(trips: DispatchJob[], from: string, to: string) {
  const doc = new PDFDocument({ autoFirstPage: false, size: "A4", layout: "landscape", margin,
    info: { Title: "AmanVilla Shuttle Trips", Author: "AmanVilla Parking" } });
  const fonts = join(process.cwd(), "node_modules");
  doc.registerFont("Body", join(fonts, "@fontsource/noto-sans/files/noto-sans-latin-400-normal.woff"));
  doc.registerFont("Heading", join(fonts, "@fontsource/noto-sans/files/noto-sans-latin-700-normal.woff"));
  doc.registerFont("CJK", join(fonts, "@embedpdf/fonts-sc/fonts/NotoSansHans-Regular.otf"));
  const parts: Buffer[] = [];
  const bytes = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk: Buffer) => parts.push(chunk));
    doc.once("end", () => resolve(Buffer.concat(parts)));
    doc.once("error", reject);
  });

  let page = 0;
  let y = top;
  const range = from === to ? dayLabel(from) : `${dayLabel(from)} to ${dayLabel(to)}`;

  function newPage() {
    doc.addPage();
    page++;
    doc.fillColor("#0f514d").font("Heading").fontSize(18).text("AmanVilla Shuttle Trips", margin, 25, { lineBreak: false });
    doc.fillColor("#344454").font("Body").fontSize(9)
      .text(`${range} | Malaysia time | ${trips.length} ${trips.length === 1 ? "trip" : "trips"}`, margin, 54, { lineBreak: false });
    doc.text(`Page ${page}`, margin + width - 60, doc.page.height - 26, { lineBreak: false });
    doc.rect(margin, top - 5, width, 31).fill("#115e59");
    let x = margin;
    for (const [label, size] of columns) {
      doc.fillColor("#ffffff").font("Heading").fontSize(7).text(label, x + padding, top + 2, { width: size - 2 * padding });
      x += size;
    }
    y = top + 26;
  }

  newPage();
  const limit = doc.page.height - 44;
  const maxLines = Math.floor((limit - y - 2 * padding) / leading);
  for (const [index, trip] of trips.entries()) {
    const cells = tripCells(doc, trip);
    const lines = Math.max(...cells.map(cell => cell.length));
    if (y + Math.min(lines, maxLines) * leading + 2 * padding > limit) newPage();
    for (let offset = 0; offset < lines; offset += maxLines) {
      if (offset > 0) newPage();
      const count = Math.min(lines - offset, maxLines);
      const height = count * leading + 2 * padding;
      doc.rect(margin, y, width, height).fill(index % 2 ? "#f1f6f6" : "#ffffff");
      let x = margin;
      cells.forEach((cell, column) => {
        const part = offset && column === 0 ? wrap(doc, `${trip.reference ?? "-"}\nContinued`, column) : cell.slice(offset, offset + count);
        part.slice(0, count).forEach((line, row) => {
          if (line) doc.fillColor("#182b38").font(fontFor(line)).fontSize(8).text(line, x + padding, y + padding + row * leading, { lineBreak: false });
        });
        x += columns[column][1];
      });
      doc.moveTo(margin, y + height).lineTo(margin + width, y + height).lineWidth(0.4).stroke("#cad8da");
      y += height;
    }
  }
  doc.end();
  return bytes;
}
