/** Shapes the expenses, taxes and tax folder API returns. */
export interface Entry {
  id: string;
  kind: "expense" | "income";
  status: "draft" | "saved";
  what: string;
  amountCents: number | null;
  on: string | null;
  category: string;
  note: string;
  receipt: string | null;
  reading: "off" | "waiting" | "read" | "failed";
}
export interface Expenses {
  today: string;
  year: number;
  years: number[];
  reads: boolean;
  categories: Record<string, string>;
  incomeTypes: Record<string, string>;
  drafts: Entry[];
  entries: Entry[];
}
export interface Rates {
  federal: number;
  state: number;
  sales: number;
  taxableShare: number;
}
export interface Period {
  key: string;
  name: string;
  year: number;
  due: string;
}
export interface Taxes {
  period: Period & { from: string; to: string; soFar: boolean };
  periods: Period[];
  dates: Period[];
  rates: Rates;
  received: number;
  spent: number;
  profit: number;
  taxable: number;
  federal: number;
  state: number;
  sales: number;
  total: number;
  setAside: number;
  paid: number;
  entries: {
    id: string;
    kind: "set_aside" | "paid";
    tax: "federal" | "state" | "sales";
    amountCents: number;
    on: string;
    note: string;
  }[];
}
export interface TaxFolder {
  year: number;
  received: number;
  spent: number;
  expenses: number;
  receipts: number;
  noReceipt: { id: string; what: string; on: string; amountCents: number }[];
  invoices: number;
  donors: number;
  waiting: number;
}
