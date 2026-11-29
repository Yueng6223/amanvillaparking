import { progressLabels } from "./model";

export type DriverLanguage = "en" | "ms";

export function driverLanguage(value: unknown): DriverLanguage {
  return value === "ms" ? "ms" : "en";
}

export const driverCopy = {
  en: {
    title: "Driver portal", subtitle: "Assigned shuttle trips · Malaysia time (MYT)", language: "Language",
    signOut: { idle: "Sign out", pending: "Signing out...", error: "Could not sign out. Try again." },
    schedulePeriod: "Schedule period", tabs: { today: "Today", tomorrow: "Tomorrow", week: "Next 7 days" },
    refresh: "Refresh schedule", refreshing: "Refreshing...", scheduleError: "The schedule could not be loaded.",
    refreshError: "The schedule could not be refreshed.", retry: "Select ↺ to try again.",
    denied: "Driver access is unavailable.", signInAgain: "Sign in again", contactDispatch: "or contact dispatch.",
    empty: "No assigned trips in this view.",
    notice: {
      reassigned: { title: "Assignment changed", text: "You are no longer assigned to this trip. Check the refreshed schedule for your next job." },
      cancelled: { title: "Trip cancelled", text: "Dispatch cancelled this trip." },
      unavailable: { title: "Assignment needs review", text: "Contact dispatch to confirm your driver or vehicle assignment before proceeding." },
    },
    progress: progressLabels, startTrip: "Start trip", endTrip: "End trip",
    end: "Expected end", bookingReference: "Booking reference", overdue: "In progress past the scheduled end.",
    pickup: "Pickup", destination: "Drop-off", load: "Passengers and luggage", passengers: "passengers", suitcases: "large suitcases", smallSuitcases: "small suitcases",
    vehicle: "Your vehicle", flight: "Flight", otherDrivers: "Other drivers on this trip", customer: "Customer", call: "Call",
    primaryPhone: "Primary phone", secondaryPhone: "Secondary phone",
    saving: "Saving update...", report: "Report a problem or delay", issueType: "Issue type", delay: "Delay", problem: "Problem",
    description: "What happened?", send: "Send to dispatch", sendError: "The update could not be sent. Refresh and try again.",
    updates: {
      unavailable: "This assignment is unavailable.", invalidProgress: "Choose a valid progress step.",
      invalidReport: "Choose an issue type and describe what happened in 1 to 1,000 characters.",
      invalidOperation: "Choose an update for this trip.",
      changed: "This assignment changed or is unavailable. Check the refreshed schedule.",
      staleProgress: "That progress step is no longer available. Check the refreshed trip status.",
      invalidIssue: "Enter a valid issue type and description.", saveError: "The update could not be saved. Try again.",
      issueSent: "Issue sent to dispatch.", progressSaved: "Trip progress updated.",
    },
  },
  ms: {
    title: "Portal pemandu", subtitle: "Perjalanan ulang-alik yang ditugaskan · Waktu Malaysia (MYT)", language: "Bahasa",
    signOut: { idle: "Log keluar", pending: "Sedang log keluar...", error: "Gagal log keluar. Cuba lagi." },
    schedulePeriod: "Tempoh jadual", tabs: { today: "Hari ini", tomorrow: "Esok", week: "7 hari akan datang" },
    refresh: "Muat semula jadual", refreshing: "Sedang memuat semula...", scheduleError: "Jadual tidak dapat dimuatkan.",
    refreshError: "Jadual tidak dapat dimuat semula.", retry: "Tekan ↺ untuk mencuba lagi.",
    denied: "Akses pemandu tidak tersedia.", signInAgain: "Log masuk semula", contactDispatch: "atau hubungi penyelaras.",
    empty: "Tiada perjalanan ditugaskan dalam tempoh ini.",
    notice: {
      reassigned: { title: "Tugasan berubah", text: "Anda tidak lagi ditugaskan untuk perjalanan ini. Semak jadual terkini untuk tugasan seterusnya." },
      cancelled: { title: "Perjalanan dibatalkan", text: "Penyelaras telah membatalkan perjalanan ini." },
      unavailable: { title: "Tugasan perlu disemak", text: "Hubungi penyelaras untuk mengesahkan tugasan pemandu atau kenderaan sebelum meneruskan perjalanan." },
    },
    progress: {
      assigned: "Ditugaskan", on_the_way: "Dalam perjalanan", arrived: "Dalam perjalanan",
      passenger_picked_up: "Dalam perjalanan", completed: "Selesai",
    },
    startTrip: "Mula perjalanan", endTrip: "Tamatkan perjalanan",
    end: "Anggaran waktu tamat", bookingReference: "Rujukan tempahan", overdue: "Perjalanan masih berlangsung selepas waktu tamat yang dijadualkan.",
    pickup: "Tempat jemputan", destination: "Destinasi", load: "Penumpang dan bagasi", passengers: "penumpang", suitcases: "beg pakaian besar", smallSuitcases: "beg pakaian kecil",
    vehicle: "Kenderaan anda", flight: "Penerbangan", otherDrivers: "Pemandu lain dalam perjalanan ini", customer: "Pelanggan", call: "Telefon",
    primaryPhone: "Telefon utama", secondaryPhone: "Telefon kedua",
    saving: "Sedang menyimpan kemas kini...", report: "Laporkan masalah atau kelewatan", issueType: "Jenis laporan", delay: "Kelewatan", problem: "Masalah",
    description: "Apa yang berlaku?", send: "Hantar kepada penyelaras", sendError: "Kemas kini tidak dapat dihantar. Muat semula dan cuba lagi.",
    updates: {
      unavailable: "Tugasan ini tidak tersedia.", invalidProgress: "Pilih status perjalanan yang sah.",
      invalidReport: "Pilih jenis laporan dan terangkan perkara yang berlaku dalam 1 hingga 1,000 aksara.",
      invalidOperation: "Pilih tindakan untuk perjalanan ini.",
      changed: "Tugasan ini telah berubah atau tidak tersedia. Semak jadual terkini.",
      staleProgress: "Status ini tidak lagi tersedia. Semak status perjalanan terkini.",
      invalidIssue: "Masukkan jenis laporan dan huraian yang sah.", saveError: "Kemas kini tidak dapat disimpan. Cuba lagi.",
      issueSent: "Laporan dihantar kepada penyelaras.", progressSaved: "Status perjalanan dikemas kini.",
    },
  },
};
