import { api } from "./api";

export interface Brief {
  title: string;
  opening: string;
  numbers: { number: string; what: string }[];
  stories: { headline: string; words: string; link: string }[];
  news: string;
  dates: string;
  button: string;
  buttonLink: string;
  video: string;
  brand: string;
  sendBy: string;
}
export const EMPTY: Brief = {
  title: "",
  opening: "",
  numbers: [],
  stories: [],
  news: "",
  dates: "",
  button: "",
  buttonLink: "",
  video: "",
  brand: "",
  sendBy: "",
};
export interface SentFile {
  id: string;
  name: string;
  type: string;
  bytes: number;
}
export interface Check {
  what: string;
  ok: boolean;
  detail: string;
  must: boolean;
}
export interface ClientNewsletter {
  id: string;
  issue: string;
  status: "writing" | "requested" | "ready";
  sentInAt: string | null;
  updatedAt: string;
  campaignId: string | null;
  campaignStatus: string | null;
}

/** Where an issue stands, in the client's words. */
export function issueStatus(n: ClientNewsletter): { text: string; warn: boolean } {
  switch (n.campaignStatus) {
    case "pending_approval":
      return { text: "Ready for you to read", warn: true };
    case "draft":
      return { text: "We're making your change", warn: false };
    case "scheduled":
      return { text: "Approved, going out", warn: false };
    case "sending":
    case "sent":
      return { text: "Sent", warn: false };
  }
  return n.status === "writing"
    ? { text: "Not sent to us yet", warn: true }
    : { text: "We're designing it", warn: false };
}

export const openFile = async (path: string) => {
  const { url } = await api<{ url: string }>(path);
  window.location.assign(url);
};
export const fileSize = (b: number) =>
  b < 1_000_000 ? `${Math.max(1, Math.round(b / 1000))} KB` : `${(b / 1_000_000).toFixed(1)} MB`;
