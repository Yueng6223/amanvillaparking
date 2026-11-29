export const confirmationPath = "/book/confirmation";
export const receiptCookie = "amanvilla-booking-receipt";
export const submissionStorageKey = "amanvilla-booking-submission";

export function isBookingReceiptReference(value: string) {
  return /^(?:AVP-\d{6,}|AV-\d{4}-\d{6,})$/.test(value);
}
