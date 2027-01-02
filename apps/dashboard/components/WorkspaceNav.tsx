import type { OrgInfo } from "@/lib/useOrg";
import type { IconName } from "./Icon";

export function canManage(info: OrgInfo, isStudioAdmin: boolean) {
  return (
    info.myRole === "owner" ||
    info.myRole === "manager" ||
    (isStudioAdmin && !info.myRole && info.supportSessionId !== null)
  );
}

export interface NavLink {
  href: string;
  label: string;
  icon: IconName;
  /** Only this exact address, for home pages. */
  exact?: boolean;
  /** Other addresses that belong to this page. */
  also?: string[];
  count?: number;
  /** One of the four on the phone's bottom bar. */
  tab?: boolean;
}
export interface NavGroup {
  label: string | null;
  links: NavLink[];
}
export interface NavCounts {
  inbox: number;
  invoices: number;
  orders: number;
}

/** A workspace's menu: every tool its plan includes and this person can use, in plain groups. */
export function workspaceMenu(
  info: OrgInfo,
  isStudioAdmin: boolean,
  counts: NavCounts | null,
): NavGroup[] {
  const base = `/w/${info.org.slug}`;
  const manage = canManage(info, isStudioAdmin);
  const labels = info.org.labels;
  const nonprofit = info.org.type === "nonprofit";
  const has = (m: string) => info.entitlements.modules.includes(m);
  const staff = manage || info.myRole === "staff";
  const canInbox = has("messaging") && info.myRole !== "volunteer" && info.myRole !== "member";
  const groups: { label: string | null; links: (NavLink | false)[] }[] = [
    { label: null, links: [{ href: base, label: "Home", icon: "home", exact: true, tab: true }] },
    {
      label: nonprofit ? "People you serve" : "Customers",
      links: [
        {
          href: `${base}/contacts`,
          label: labels.contacts ?? "Contacts",
          icon: "people",
          tab: !canInbox,
        },
        {
          href: `${base}/items`,
          label: labels.items ?? "Cases",
          icon: "box",
          tab: !(has("invoices") && manage),
        },
        canInbox && {
          href: `${base}/inbox`,
          label: "Inbox",
          icon: "mail",
          count: counts?.inbox,
          tab: true,
        },
      ],
    },
    {
      label: "Schedule",
      links: [
        staff && {
          href: `${base}/calendar`,
          label: "Calendar",
          icon: "calendar",
          also: [`${base}/appointments`],
          tab: true,
        },
        has("events") && { href: `${base}/events`, label: "Events", icon: "flag", tab: !staff },
        has("booking") && staff && { href: `${base}/booking`, label: "Booking page", icon: "door" },
      ],
    },
    {
      label: "Money",
      links: [
        (has("invoices") || has("donations")) &&
          manage && { href: `${base}/money`, label: "Money", icon: "chart" },
        has("invoices") &&
          manage && {
            href: `${base}/invoices`,
            label: "Invoices",
            icon: "bill",
            count: counts?.invoices,
            tab: true,
          },
        has("donations") &&
          nonprofit &&
          manage && { href: `${base}/donations`, label: "Donations", icon: "heart" },
      ],
    },
    {
      label: nonprofit ? "Reach supporters" : "Reach customers",
      links: [
        has("email_campaigns") &&
          manage && {
            href: `${base}/campaigns`,
            label: "Email",
            icon: "send",
            also: [`${base}/newsletters`],
          },
        has("sms") && manage && { href: `${base}/texting`, label: "Texting", icon: "chat" },
        (manage || (info.myRole === "staff" && info.website)) && {
          href: `${base}/website`,
          label: "Website",
          icon: "globe",
        },
        manage && { href: `${base}/automations`, label: "Automatic messages", icon: "repeat" },
      ],
    },
    {
      label: "Grow",
      links: [
        manage && {
          href: `${base}/roadmap`,
          label: "Roadmap",
          icon: "map",
          also: [`${base}/diagnostic`],
        },
        (has("proof_room_vault") || has("credit_tracker")) &&
          staff && { href: `${base}/proof`, label: "Proof Room", icon: "shield" },
        has("monthly_report") &&
          manage && { href: `${base}/reports`, label: "Reports", icon: "clock" },
      ],
    },
    {
      label: "Proof & Batter",
      links: [
        manage && {
          href: `${base}/orders`,
          label: "Order from us",
          icon: "box",
          count: counts?.orders,
        },
        manage && { href: `${base}/studio-work`, label: "Ask the studio", icon: "chat" },
      ],
    },
    {
      label: nonprofit ? "Your organization" : "Your business",
      links: [
        manage && { href: `${base}/people`, label: "Your team", icon: "people" },
        manage &&
          (info.myRole === "owner" || isStudioAdmin) && {
            href: `${base}/billing`,
            label: "Plan and billing",
            icon: "card",
          },
        manage && {
          href: `${base}/settings`,
          label: nonprofit ? "Organization details" : "Business details",
          icon: "gear",
          also: [`${base}/onboarding`],
        },
        manage &&
          (info.myRole === "owner" || isStudioAdmin) && {
            href: `${base}/activity`,
            label: "Activity log",
            icon: "clock",
          },
      ],
    },
  ];
  return groups
    .map((g) => ({ label: g.label, links: g.links.filter((l): l is NavLink => l !== false) }))
    .filter((g) => g.links.length);
}

export const STUDIO_MENU: NavGroup[] = [
  {
    label: null,
    links: [{ href: "/studio", label: "Home", icon: "home", exact: true, tab: true }],
  },
  {
    label: "Clients",
    links: [
      { href: "/studio/orgs", label: "Clients", icon: "people", tab: true },
      { href: "/studio/leads", label: "Leads", icon: "mail" },
    ],
  },
  {
    label: "Work",
    links: [
      { href: "/studio/work", label: "Work requests", icon: "box", tab: true },
      { href: "/studio/orders", label: "Orders", icon: "bill", tab: true },
      { href: "/studio/newsletters", label: "Newsletters", icon: "send" },
      { href: "/studio/diagnostic", label: "Diagnostics", icon: "shield" },
    ],
  },
  {
    label: "Behind the scenes",
    links: [
      { href: "/studio/system", label: "System health", icon: "chart" },
      { href: "/studio/audit", label: "Activity log", icon: "clock" },
    ],
  },
];

export const isCurrent = (l: NavLink, pathname: string) =>
  l.exact
    ? pathname === l.href
    : [l.href, ...(l.also ?? [])].some((h) => pathname === h || pathname.startsWith(`${h}/`));
