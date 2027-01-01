export function money(cents: number) {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

export function day(d: string) {
  return new Date(d.length === 10 ? `${d}T12:00:00` : d).toLocaleDateString("en-US", {
    dateStyle: "medium",
  });
}

export interface MyInvoice {
  id: string;
  kind: "invoice" | "estimate" | "deposit";
  number: string | null;
  status: "sent" | "paid" | "void" | "accepted" | "declined";
  title: string;
  totalCents: number;
  amountPaidCents: number;
  refundedCents: number;
  dueOn: string | null;
  issuedOn: string | null;
  overdue: boolean;
  link: string;
}

export interface MyMoney {
  invoices: MyInvoice[];
  gifts: {
    id: string;
    amountCents: number;
    refundedCents: number;
    fund: string;
    receivedOn: string | null;
    receiptNumber: string | null;
    status: string;
    monthly: boolean;
  }[];
  monthly: { id: string; amountCents: number; fund: string; startedAt: string | null }[];
}

export const STATUS: Record<MyInvoice["status"], string> = {
  sent: "Due",
  paid: "Paid",
  void: "Cancelled",
  accepted: "Accepted",
  declined: "Declined",
};
