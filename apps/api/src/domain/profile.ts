/**
 * The Operating Profile: one plain question per screen. Answers drive the
 * workspace's labels, safeguards and the guidance on the briefing.
 */

export type QuestionType = "text" | "single" | "multi";
export interface Question {
  id: string;
  prompt: string;
  help?: string;
  type: QuestionType;
  options?: { value: string; label: string }[];
  /** Only some organization types are asked. */
  for?: ("nonprofit" | "business")[];
  optional?: boolean;
}

const o = (value: string, label: string) => ({ value, label });

export const QUESTIONS: Question[] = [
  {
    id: "mission",
    prompt: "In a sentence, what does your organization do?",
    help: "Say it the way you'd say it to a neighbor.",
    type: "text",
  },
  {
    id: "audience",
    prompt: "Who do you serve?",
    type: "multi",
    options: [
      o("individuals", "Individuals"),
      o("families", "Families"),
      o("seniors", "Seniors"),
      o("youth", "Children and teens"),
      o("businesses", "Businesses"),
      o("community", "The wider community"),
    ],
  },
  {
    id: "contact_label",
    prompt: "What do you call the people you serve?",
    help: "We'll use this word across your workspace.",
    type: "single",
    options: [
      o("Clients", "Clients"),
      o("Members", "Members"),
      o("Neighbors", "Neighbors"),
      o("Families", "Families"),
      o("Customers", "Customers"),
      o("Students", "Students"),
    ],
  },
  {
    id: "item_label",
    prompt: "What do you call a request that comes in?",
    type: "single",
    options: [
      o("Requests", "Requests"),
      o("Cases", "Cases"),
      o("Jobs", "Jobs"),
      o("Orders", "Orders"),
      o("Deals", "Deals"),
      o("Appointments", "Appointments"),
    ],
  },
  {
    id: "channels",
    prompt: "How do people reach you today?",
    type: "multi",
    options: [
      o("phone", "Phone calls"),
      o("email", "Email"),
      o("walk_in", "Walk-ins"),
      o("website_form", "A form on our website"),
      o("social", "Social media"),
      o("referral", "Referrals from partners"),
    ],
  },
  {
    id: "time_sinks",
    prompt: "What takes the most time each week?",
    help: "Pick up to three.",
    type: "multi",
    options: [
      o("answering_requests", "Answering new requests"),
      o("following_up", "Following up"),
      o("scheduling", "Scheduling"),
      o("events", "Running events"),
      o("payments", "Collecting payments or donations"),
      o("reporting", "Reporting to funders or partners"),
    ],
  },
  {
    id: "serves_minors",
    prompt: "Do you work with anyone under 18?",
    help: "If yes, guardians register children, and children never get their own accounts.",
    type: "single",
    options: [o("yes", "Yes"), o("no", "No")],
  },
  {
    id: "financial_info",
    prompt: "Do you prepare taxes or handle clients' financial records?",
    help: "If yes, we'll write down how this platform fits your information security plan before you go live. Tax documents stay in your tax software.",
    type: "single",
    options: [o("yes", "Yes"), o("no", "No")],
  },
  {
    id: "team_size",
    prompt: "How many people on your team will use this?",
    type: "single",
    options: [
      o("1", "Just me"),
      o("2_5", "2 to 5"),
      o("6_15", "6 to 15"),
      o("16_plus", "16 or more"),
    ],
  },
  {
    id: "first_win",
    prompt: "What's the one thing you most want off your plate?",
    type: "text",
  },
];

const singular: Record<string, string> = {
  Clients: "Client",
  Members: "Member",
  Neighbors: "Neighbor",
  Families: "Family",
  Customers: "Customer",
  Students: "Student",
  Requests: "Request",
  Cases: "Case",
  Jobs: "Job",
  Orders: "Order",
  Deals: "Deal",
  Appointments: "Appointment",
};

export type Answers = Record<string, string | string[]>;

export function questionsFor(type: string): Question[] {
  return QUESTIONS.filter((q) => !q.for || q.for.includes(type as "nonprofit" | "business"));
}

/** Validates one answer against its question. Returns the cleaned value. */
export function cleanAnswer(q: Question, value: unknown): string | string[] {
  if (q.type === "text") {
    if (typeof value !== "string") throw new Error("Please type an answer.");
    const v = value.trim();
    if (!v && !q.optional) throw new Error("Please type an answer.");
    if (v.length > 500) throw new Error("Please keep it under 500 characters.");
    return v;
  }
  const allowed = new Set(q.options!.map((x) => x.value));
  if (q.type === "single") {
    if (typeof value !== "string" || !allowed.has(value)) throw new Error("Please choose one.");
    return value;
  }
  if (!Array.isArray(value) || value.length === 0 || !value.every((v) => allowed.has(v)))
    throw new Error("Please choose at least one.");
  const unique = [...new Set(value as string[])];
  if (q.id === "time_sinks" && unique.length > 3) throw new Error("Please pick up to three.");
  return unique;
}

export function nextQuestion(type: string, answers: Answers): Question | null {
  return questionsFor(type).find((q) => answers[q.id] === undefined) ?? null;
}

/** What a finished profile changes on the organization. */
export function deriveFromProfile(answers: Answers) {
  const labels: Record<string, string> = {};
  const c = answers.contact_label;
  const i = answers.item_label;
  if (typeof c === "string" && singular[c]) {
    labels.contacts = c;
    labels.contact = singular[c]!;
  }
  if (typeof i === "string" && singular[i]) {
    labels.items = i;
    labels.item = singular[i]!;
  }
  const settings = {
    serves_minors: answers.serves_minors === "yes",
    needs_security_plan_review: answers.financial_info === "yes",
    channels: answers.channels ?? [],
    time_sinks: answers.time_sinks ?? [],
    first_win: typeof answers.first_win === "string" ? answers.first_win : "",
  };
  return { labels, settings };
}

/** Grounded suggestions, each tied to a profile answer. */
export function guidanceFromProfile(
  answers: Answers,
): { title: string; why: string; href: string }[] {
  const out: { title: string; why: string; href: string }[] = [];
  const channels = (answers.channels as string[] | undefined) ?? [];
  const sinks = (answers.time_sinks as string[] | undefined) ?? [];
  if (!channels.includes("website_form") || sinks.includes("answering_requests"))
    out.push({
      title: "Put a request form on your website",
      why: "You said new requests take time. A form sends them straight into your list with a confirmation email.",
      href: "studio-work",
    });
  if (sinks.includes("following_up"))
    out.push({
      title: "Turn on status emails",
      why: "You said following up takes time. When you move a request, the person hears about it automatically.",
      href: "settings",
    });
  if (channels.includes("phone") || channels.includes("walk_in"))
    out.push({
      title: "Bring in the people you already know",
      why: "You hear from people by phone and in person. Import your list so everyone is in one place.",
      href: "contacts",
    });
  return out;
}
