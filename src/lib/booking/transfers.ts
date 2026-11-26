import type { ShuttleDemand, ShuttleQuote } from "./pricing";
import type { Language } from "./validation";

export type ShuttleDirection = "departure" | "return";
export type TransferPreference = "together" | "airport_dropoff_first" | "car_collection_first";
const recommended = { departure: "airport_dropoff_first", return: "car_collection_first" } as const;
type DemandValues = Record<keyof ShuttleDemand, string>;
type DemandEdits = Partial<DemandValues> & { passengerSpaces?: number };
export type TransferDraft = { preference: TransferPreference | null; edits: Partial<Record<TransferPreference | "plain", DemandEdits>> };

export function recommendedTransfer(direction: ShuttleDirection) {
  return recommended[direction];
}

export function demandValues(draft: TransferDraft, parkingSpaces: number) {
  const choice = draft.preference;
  const edits = draft.edits[choice ?? "plain"];
  return {
    passengers: edits?.passengers ?? (choice && choice !== "together" ? String(parkingSpaces) : "1"),
    suitcases: edits?.suitcases ?? "0",
    smallSuitcases: edits?.smallSuitcases ?? "0",
  };
}

export function editShuttleDemand(draft: TransferDraft, key: keyof ShuttleDemand, value: string, parkingSpaces: number): TransferDraft {
  const bucket = draft.preference ?? "plain";
  return { ...draft, edits: { ...draft.edits, [bucket]: { ...draft.edits[bucket], [key]: value,
    ...(key === "passengers" ? { passengerSpaces: parkingSpaces } : {}),
  } } };
}

export function shuttleDemand(values: DemandValues): ShuttleDemand {
  const number = (value: string) => /^\d{1,3}$/.test(value) ? Number(value) : NaN;
  return { passengers: number(values.passengers), suitcases: number(values.suitcases), smallSuitcases: number(values.smallSuitcases) };
}

export function transferSavings(current: ShuttleQuote, alternative: ShuttleQuote, otherCurrent?: ShuttleQuote, otherAlternative?: ShuttleQuote) {
  const cents = BigInt(100);
  function sen(amount: string) {
    const [ringgit, cent = ""] = amount.split(".");
    return BigInt(ringgit) * cents + BigInt(cent.padEnd(2, "0"));
  }
  if (current.requiredVehicles <= 1 || sen(alternative.charge) >= sen(current.charge)
    || Boolean(otherCurrent) !== Boolean(otherAlternative)) return null;
  const savings = sen(current.charge) + sen(otherCurrent?.charge ?? "0") - sen(alternative.charge) - sen(otherAlternative?.charge ?? "0");
  return savings > BigInt(0) ? String(savings / cents) + "." + String(savings % cents).padStart(2, "0") : null;
}

export const transferCopy = {
  en: {
    arrangement: "Transfer arrangement", recommended: "Recommended", how: "How does this work?",
    unspecified: "Not specified", choose: "Choose a transfer arrangement for each airport shuttle.",
    passengers: "Shuttle passengers", suitcases: "Large luggage", smallSuitcases: "Small luggage",
    actual: "Enter only the passengers and luggage that will be travelling in our shuttle.",
    verify: "The number of parked cars changed. Check the shuttle passenger count you entered.",
    save: "Potential savings", fewer: "The alternative uses fewer shuttle vehicles.",
    otherRoute: {
      departure: { question: "How would you like to travel?",
        separateDescription: "Drop off passengers and luggage at the airport yourself. After parking, only the driver takes our shuttle to your selected destination.",
        togetherDescription: "All passengers and luggage take our shuttle to your selected destination.",
        reminder: "Allow extra time for the airport drop-off and for any onward travel from your shuttle stop." },
      return: { question: "How would you like to collect your car?",
        separateDescription: "Only the driver takes our shuttle from your selected pickup point to collect the car at AmanVilla.",
        togetherDescription: "All passengers and luggage take our shuttle from your selected pickup point to AmanVilla.",
        reminder: "Allow extra time for travel to your shuttle pickup point and for collecting your passengers and luggage afterward." },
    },
    departure: {
      question: "How would you like to travel to the airport?",
      separate: "Drop off passengers and luggage at the airport first", short: "Airport drop-off first",
      separateDescription: "Drop off your passengers and luggage at the airport before parking at AmanVilla. Only the driver needs our shuttle back to the airport. This may reduce your shuttle costs.",
      together: "Travel together from AmanVilla",
      togetherDescription: "Bring all passengers and luggage to AmanVilla. We will arrange the required shuttle vehicles to transfer everyone to the airport.",
      steps: ["Drop off passengers and luggage at the airport departure terminal.", "Drive your car to AmanVilla and park it.", "Take our shuttle to the airport to reunite with your passengers."],
      reminder: "Please allow extra time for airport drop-off and your journey to AmanVilla before your scheduled shuttle.",
      switch: "Switch to airport drop-off first",
      unavailable: "Not enough shuttle vehicles are available for your entire group at this time. Airport drop-off first is available for the selected trips.",
    },
    return: {
      question: "How would you like to collect your car?",
      separate: "Collect your car first", short: "Collect your car first",
      separateDescription: "Only the driver takes our shuttle to AmanVilla to collect the parked car. You can then drive back to the airport to pick up your passengers and luggage.",
      together: "Travel together to AmanVilla", togetherDescription: "All passengers and luggage travel together from the airport to AmanVilla using our shuttle service.",
      steps: ["Your passengers and luggage remain at the airport.", "Take our shuttle to AmanVilla to collect your parked car.", "Drive your car back to the airport to collect your passengers and luggage."],
      reminder: "Please allow extra time to collect your car and return to the airport to pick up your passengers and luggage.",
      switch: "Switch to car collection first",
      unavailable: "Not enough shuttle vehicles are available for your entire group at this time. Collecting your car first is available for the selected trips.",
    },
  },
  ms: {
    arrangement: "Aturan ulang-alik", recommended: "Disyorkan", how: "Bagaimana caranya?",
    unspecified: "Tidak dinyatakan", choose: "Pilih aturan bagi setiap perjalanan ulang-alik lapangan terbang.",
    passengers: "Penumpang ulang-alik", suitcases: "Bagasi besar", smallSuitcases: "Bagasi kecil",
    actual: "Masukkan hanya penumpang dan bagasi yang akan dibawa dalam kenderaan ulang-alik kami.",
    verify: "Bilangan kereta yang diparkir telah berubah. Semak bilangan penumpang ulang-alik yang anda masukkan.",
    save: "Potensi penjimatan", fewer: "Pilihan ini memerlukan lebih sedikit kenderaan ulang-alik.",
    otherRoute: {
      departure: { question: "Bagaimanakah anda ingin meneruskan perjalanan?",
        separateDescription: "Hantar sendiri penumpang dan bagasi ke lapangan terbang. Selepas meletak kereta, hanya pemandu menaiki ulang-alik ke destinasi pilihan anda.",
        togetherDescription: "Semua penumpang dan bagasi dibawa dengan ulang-alik ke destinasi pilihan anda.",
        reminder: "Peruntukkan masa tambahan untuk penghantaran ke lapangan terbang dan perjalanan seterusnya dari hentian ulang-alik anda." },
      return: { question: "Bagaimanakah anda ingin mengambil kereta anda?",
        separateDescription: "Hanya pemandu menaiki ulang-alik dari lokasi jemputan pilihan anda untuk mengambil kereta di AmanVilla.",
        togetherDescription: "Semua penumpang dan bagasi dibawa dengan ulang-alik dari lokasi jemputan pilihan anda ke AmanVilla.",
        reminder: "Peruntukkan masa tambahan untuk ke lokasi jemputan ulang-alik dan mengambil penumpang serta bagasi selepas itu." },
    },
    departure: {
      question: "Bagaimanakah anda ingin ke lapangan terbang?",
      separate: "Hantar penumpang dan bagasi ke lapangan terbang dahulu", short: "Hantar ke lapangan terbang dahulu",
      separateDescription: "Hantar penumpang dan bagasi sebelum meletak kereta di AmanVilla. Hanya pemandu perlu menaiki ulang-alik ke lapangan terbang. Ini boleh mengurangkan caj anda.",
      together: "Bertolak bersama-sama dari AmanVilla",
      togetherDescription: "Bawa semua penumpang dan bagasi ke AmanVilla. Kami akan mengatur kenderaan ulang-alik yang diperlukan untuk perjalanan semua penumpang.",
      steps: ["Hantar penumpang dan bagasi ke terminal berlepas.", "Pandu dan letak kereta anda di AmanVilla.", "Naiki ulang-alik kami untuk bertemu semula dengan penumpang anda."],
      reminder: "Peruntukkan masa tambahan untuk menghantar penumpang ke lapangan terbang dan memandu ke AmanVilla sebelum waktu ulang-alik.",
      switch: "Tukar kepada hantar ke lapangan terbang dahulu",
      unavailable: "Kenderaan ulang-alik tidak mencukupi untuk seluruh kumpulan pada waktu ini. Pilihan menghantar penumpang dahulu tersedia bagi perjalanan yang dipilih.",
    },
    return: {
      question: "Bagaimanakah anda ingin mengambil kereta anda?",
      separate: "Ambil kereta anda dahulu", short: "Ambil kereta dahulu",
      separateDescription: "Hanya pemandu menaiki ulang-alik untuk mengambil kereta di AmanVilla. Kemudian pandu kembali ke lapangan terbang untuk mengambil penumpang dan bagasi.",
      together: "Pergi bersama-sama ke AmanVilla",
      togetherDescription: "Semua penumpang dan bagasi dibawa bersama-sama dari lapangan terbang ke AmanVilla dengan ulang-alik kami.",
      steps: ["Penumpang dan bagasi anda kekal di lapangan terbang.", "Naiki ulang-alik ke AmanVilla untuk mengambil kereta anda.", "Pandu kereta anda kembali ke lapangan terbang untuk mengambil penumpang dan bagasi."],
      reminder: "Peruntukkan masa tambahan untuk mengambil kereta dan kembali ke lapangan terbang untuk mengambil penumpang dan bagasi.",
      switch: "Tukar kepada ambil kereta dahulu",
      unavailable: "Kenderaan ulang-alik tidak mencukupi untuk seluruh kumpulan pada waktu ini. Pilihan mengambil kereta dahulu tersedia bagi perjalanan yang dipilih.",
    },
  },
} as const;

export function transferLabel(preference: TransferPreference | null | undefined, direction: ShuttleDirection, language: Language = "en") {
  const copy = transferCopy[language];
  return preference === "together" ? copy[direction].together
    : preference === recommended[direction] ? copy[direction].short : copy.unspecified;
}
