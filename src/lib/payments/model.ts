export const paymentMethods = {
  bank_transfer: "Bank Transfer", cash: "Cash", online_transfer: "Online Transfer",
  e_wallet: "E-wallet", other: "Other",
} as const;
export const allPaymentMethods = { ...paymentMethods, card: "Card (legacy)", fpx: "FPX (legacy)", legacy_import: "Legacy Import" } as const;
export const paymentKinds = { payment: "Payment", deposit: "Deposit", refund: "Refund", reversal: "Reversal" } as const;
export const reviewLabels = { unverified: "Unverified", verified: "Verified", rejected: "Rejected" } as const;
export const financialLabels = { pending: "Pending", open: "Open", partially_paid: "Partially Paid", paid: "Paid", refunded: "Refunded", unknown: "Unverified legacy payment" } as const;

export type PaymentState = keyof typeof financialLabels;
export type PaymentRecord = {
  id: string;
  booking_id: string;
  booking_reference?: string | null;
  kind: keyof typeof paymentKinds;
  amount: string;
  method: keyof typeof allPaymentMethods;
  payment_date: string | null;
  reference: string | null;
  remarks: string | null;
  verification_status: keyof typeof reviewLabels;
  verifier_name: string | null;
  verified_by: string | null;
  verified_at: string | null;
  reverses_payment_id: string | null;
  is_reversed: boolean;
};

export type PaymentSummary = {
  total: string | null;
  received: string;
  refunded: string;
  net: string;
  balance: string | null;
  credit: string | null;
  state: PaymentState;
  records: PaymentRecord[];
};

export type Outstanding = {
  total: string;
  count: number;
  records: { id: string; reference: string | null; customer: string | null; balance: string }[];
};
