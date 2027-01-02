import { upload } from "./upload";

export interface Order {
  id: string;
  kind: "full_upgrade" | "partial_upgrade" | "merchandise";
  title: string;
  quantity: number | null;
  neededOn: string | null;
  details: string;
  artworkName: string | null;
  status: "requested" | "priced" | "approved" | "in_progress" | "done" | "declined" | "cancelled";
  priceCents: number | null;
  priceNote: string;
  paid: boolean;
  closedReason: string | null;
  requestedBy: string | null;
  createdAt: string;
  org: { slug: string; name: string };
}
export interface OrderPage {
  canApprove: boolean;
  fullUpgrade: { planName: string; currentPlan: string; studioHours: number } | null;
  pieces: { code: string; name: string; lowCents: number; highCents: number | null }[];
  orders: Order[];
}

export const MERCH = {
  shirts: "Shirts",
  drinkware: "Cups and tumblers",
  stickers: "Stickers and labels",
  banners: "Banners and signs",
  cards: "Cards and flyers",
  other: "Something else",
} as const;

/** Where an order stands, in the client's words or the studio's. */
export function orderStatus(
  o: Order,
  studio = false,
): { text: string; tone: "" | "warn" | "good" } {
  switch (o.status) {
    case "requested":
      return studio
        ? { text: "Needs a price", tone: "warn" }
        : { text: "We're pricing it", tone: "" };
    case "priced":
      return studio
        ? { text: "Waiting for their answer", tone: "" }
        : { text: "Needs your answer", tone: "warn" };
    case "approved":
      return o.paid
        ? {
            text: studio ? "Paid, ready to start" : "Paid, starting soon",
            tone: studio ? "warn" : "good",
          }
        : { text: "Invoice sent", tone: "" };
    case "in_progress":
      return { text: "Being made", tone: "good" };
    case "done":
      return { text: "Done", tone: "good" };
    case "declined":
      return { text: "Declined", tone: "" };
    case "cancelled":
      return { text: "Cancelled", tone: "" };
  }
}

/** Adds or replaces an order's artwork. */
export const sendArtwork = (slug: string, orderId: string, file: File) =>
  upload(
    `/api/orgs/${slug}/orders/${orderId}/artwork?${new URLSearchParams({ name: file.name })}`,
    file,
  );
