import type { Barrier, DiagnosticArea, DiagnosticOption, LifecycleStage } from "./types.js";

/**
 * The first diagnostic and guidance, drafted for the studio to review. They
 * are data: the studio can change them later without a deploy. Plain
 * language; nonprofit wording where it differs. Scores run 0 (not yet) to 3
 * (in good shape).
 */

export interface SeedQuestion {
  position: number;
  area: DiagnosticArea;
  barrier: Barrier;
  prompt: string;
  promptNonprofit?: string;
  help: string;
  options: DiagnosticOption[];
}

const o = (
  value: string,
  label: string,
  score: number,
  labelNonprofit?: string,
): DiagnosticOption =>
  labelNonprofit ? { value, label, labelNonprofit, score } : { value, label, score };

export const DIAGNOSTIC_QUESTIONS: SeedQuestion[] = [
  // Strategy & clarity (3)
  {
    position: 1,
    area: "strategy",
    barrier: "clarity",
    prompt: "Could you explain what you sell, and who it's for, in one sentence?",
    promptNonprofit:
      "Could you explain what your organization does, and who it serves, in one sentence?",
    help: "Say it out loud. If it takes a paragraph, that's useful to know.",
    options: [
      o("no", "Not yet. It changes depending on who asks", 0),
      o("rough", "Roughly, but it takes a while", 1),
      o("mostly", "Yes, though I'm not sure it lands", 2),
      o("yes", "Yes, and people get it right away", 3),
    ],
  },
  {
    position: 2,
    area: "strategy",
    barrier: "knowledge",
    prompt: "Do you know which of your offers brings in the most money for the effort?",
    promptNonprofit:
      "Do you know which of your programs does the most good for the effort it takes?",
    help: "A guess is fine. We'll check it with real numbers later.",
    options: [
      o("no", "No idea", 0),
      o("hunch", "I have a hunch", 1),
      o("rough", "I've looked at it once or twice", 2),
      o("yes", "Yes, I track it", 3),
    ],
  },
  {
    position: 3,
    area: "strategy",
    barrier: "clarity",
    prompt: "Do you have a goal for the next 12 months that you've written down?",
    help: "A number, a milestone, or a change you want. Written down counts more than remembered.",
    options: [
      o("no", "No", 0),
      o("head", "It's in my head", 1),
      o("written", "Written, but I rarely look at it", 2),
      o("tracked", "Written, and I check progress on it", 3),
    ],
  },
  // Brand & website (2)
  {
    position: 4,
    area: "brand",
    barrier: "capability",
    prompt:
      "When someone finds your website, can they tell within a few seconds what you do and how to buy or book?",
    promptNonprofit:
      "When someone finds your website, can they tell within a few seconds what you do and how to get help, give or volunteer?",
    help: "Try it on your phone, as if you'd never heard of yourself.",
    options: [
      o("none", "I don't have a website yet", 0),
      o("unclear", "Not really", 1),
      o("mostly", "Mostly, but the next step is buried", 2),
      o("yes", "Yes, it's clear on a phone too", 3),
    ],
  },
  {
    position: 5,
    area: "brand",
    barrier: "resources",
    prompt: "Do your logo, colors and photos look the same everywhere you show up?",
    help: "Website, social media, signs, flyers, email.",
    options: [
      o("no", "No, it's a mix", 0),
      o("some", "Some places match", 1),
      o("most", "Most places match", 2),
      o("yes", "Yes, it's consistent", 3),
    ],
  },
  // Systems & time (3)
  {
    position: 6,
    area: "systems",
    barrier: "time",
    prompt:
      "How many hours a week go to admin: scheduling, chasing replies, re-typing information?",
    help: "Your best guess for a normal week.",
    options: [
      o("over10", "More than 10", 0),
      o("5to10", "5 to 10", 1),
      o("2to5", "2 to 5", 2),
      o("under2", "Less than 2", 3),
    ],
  },
  {
    position: 7,
    area: "systems",
    barrier: "capability",
    prompt: "Where do you keep track of your customers and what each one needs?",
    promptNonprofit: "Where do you keep track of the people you serve and what each one needs?",
    help: "Wherever it really lives today, not where it's supposed to.",
    options: [
      o("memory", "Mostly in my head", 0, "Mostly in our heads"),
      o("scattered", "Texts, email and paper", 1),
      o("sheet", "One spreadsheet", 2),
      o("system", "One system everyone uses", 3),
    ],
  },
  {
    position: 8,
    area: "systems",
    barrier: "knowledge",
    prompt: "If you were out for a week, could someone else keep things running?",
    help: "Booking, answering questions, getting paid.",
    options: [
      o("no", "No, it would stop", 0),
      o("barely", "Barely, with lots of calls to me", 1),
      o("mostly", "Mostly", 2),
      o("yes", "Yes, it's written down", 3),
    ],
  },
  // Marketing & customers (2)
  {
    position: 9,
    area: "marketing",
    barrier: "time",
    prompt: "How often do you reach out to past customers?",
    promptNonprofit: "How often do you reach out to past supporters and participants?",
    help: "Emails, texts, calls, newsletters: anything that brings people back.",
    options: [
      o("never", "Almost never", 0),
      o("sometimes", "When I remember", 1),
      o("monthly", "About once a month", 2),
      o("regular", "On a regular schedule", 3),
    ],
  },
  {
    position: 10,
    area: "marketing",
    barrier: "knowledge",
    prompt: "Do you know where most of your new customers come from?",
    promptNonprofit: "Do you know where most of your new participants and supporters come from?",
    help: "Word of mouth, search, social media, events, partners.",
    options: [
      o("no", "No", 0),
      o("guess", "I'd guess word of mouth", 1),
      o("rough", "I ask sometimes", 2),
      o("yes", "Yes, I track it", 3),
    ],
  },
  // Proof & credit (2)
  {
    position: 11,
    area: "proof",
    barrier: "resources",
    prompt: "Do you have recent reviews or stories from customers that you can show?",
    promptNonprofit: "Do you have recent stories or numbers that show the difference you make?",
    help: "Reviews, testimonials, before-and-after photos, outcomes.",
    options: [
      o("none", "None I could share", 0),
      o("few", "A few, but they're old", 1),
      o("some", "Some recent ones", 2),
      o("many", "Plenty, and I use them", 3),
    ],
  },
  {
    position: 12,
    area: "proof",
    barrier: "clarity",
    prompt:
      "If a lender, grant maker or big client asked for your business basics tomorrow, how ready would you be?",
    promptNonprofit:
      "If a funder or partner asked for your basics tomorrow (mission, budget, results), how ready would you be?",
    help: "Registration, a simple summary of what you do and how it's going. Not tax returns or bank details.",
    options: [
      o("not", "Not ready", 0),
      o("scramble", "I'd scramble to pull it together", 1),
      o("mostly", "Mostly ready", 2),
      o("ready", "Ready to send", 3),
    ],
  },
];

export interface SeedKnowledge {
  slug: string;
  title: string;
  summary: string;
  body: string;
  area: DiagnosticArea | null;
  stage: LifecycleStage | null;
  minutes: number;
}

export const KNOWLEDGE_ITEMS: SeedKnowledge[] = [
  {
    slug: "one-sentence-offer",
    title: "Say what you do in one sentence",
    summary:
      "A simple fill-in-the-blanks way to describe what you do so people get it the first time.",
    body: 'Fill in: "I help [who] [get what result] by [how]." Write three versions, read each out loud, and keep the one a stranger would understand. Put it at the top of your website, your social media profiles and your email signature.\n\nIf you can\'t choose, ask two customers which one sounds most like you.',
    area: "strategy",
    stage: "start",
    minutes: 15,
  },
  {
    slug: "find-your-best-offer",
    title: "Find the offer that pays off most",
    summary: "Compare your offers by what they bring in against the time they take.",
    body: "List your offers. For each, write roughly what it brought in last month and how many hours it took. Divide one by the other. The top one is where to point your marketing; the bottom one is a candidate to raise in price, simplify or drop.\n\nEstimates are fine for a first pass.",
    area: "strategy",
    stage: "steady",
    minutes: 30,
  },
  {
    slug: "write-a-12-month-goal",
    title: "Write one goal for the next 12 months",
    summary: "Pick one goal, make it measurable, and decide how you'll check on it.",
    body: "Choose one thing that would make the year a success: a revenue number, a number of people served, a new location. Write it down with a date. Then pick one number you'll check every month that tells you whether you're on track.\n\nPut a monthly reminder on your calendar to look at it.",
    area: "strategy",
    stage: "start",
    minutes: 20,
  },
  {
    slug: "website-five-second-test",
    title: "Run the five-second test on your website",
    summary: "Check whether a first-time visitor can tell what you do and what to do next.",
    body: 'Show your home page on a phone to someone who doesn\'t know your business for five seconds, then take it away. Ask: what do they do, and what would you click? If they can\'t answer both, move your one-sentence description and one clear button ("Book a visit", "Order now", "Get help") to the top.',
    area: "brand",
    stage: "start",
    minutes: 15,
  },
  {
    slug: "brand-basics-kit",
    title: "Put your brand basics in one place",
    summary: "Gather your logo, two or three colors and a few photos so everything matches.",
    body: "Make one folder with your logo (a version for light and dark backgrounds), your colors written as codes, one or two fonts, and five photos you like. Share it with anyone who makes things for you. Next time you post or print, start from that folder.",
    area: "brand",
    stage: "steady",
    minutes: 45,
  },
  {
    slug: "online-booking",
    title: "Let people book without the back-and-forth",
    summary: "Online booking cuts the messages it takes to set up an appointment.",
    body: "List the appointments people ask for most, how long each takes and when you're available. Turn on online booking for the most common one first and put the link on your website and in your replies. Add reminders so fewer people forget.",
    area: "systems",
    stage: "steady",
    minutes: 30,
  },
  {
    slug: "one-place-for-contacts",
    title: "Keep everyone you work with in one place",
    summary: "Move customers out of texts and notebooks into one list everyone can use.",
    body: "Start with the people you've worked with in the last six months. Export what you can (email, phone, spreadsheets) and import it once. From then on, add new people as they come in, through your website forms if you can, so no one gets re-typed.",
    area: "systems",
    stage: "start",
    minutes: 60,
  },
  {
    slug: "write-down-the-routine",
    title: "Write down how the week runs",
    summary: "A one-page routine lets someone else cover for you.",
    body: "For one week, jot down the things you do every time a customer books, buys or asks a question. Turn it into a short checklist. Share it with whoever would cover for you and ask them to try one item while you're still around to answer questions.",
    area: "systems",
    stage: "grow",
    minutes: 30,
  },
  {
    slug: "stay-in-touch-monthly",
    title: "Stay in touch once a month",
    summary: "A short monthly email to people who asked to hear from you brings them back.",
    body: "Only email people who said yes. Once a month, send one useful thing (a tip, an update, a story) and one clear next step. Keep it short. Ask for permission on your website and at checkout so the list grows on its own.",
    area: "marketing",
    stage: "steady",
    minutes: 30,
  },
  {
    slug: "ask-where-they-heard",
    title: "Ask every new customer how they found you",
    summary: "One question on your booking or intake form shows which marketing works.",
    body: 'Add "How did you hear about us?" to your booking and intake forms with a short list of choices. After a month, count the answers. Spend more time on the top source and less on the ones nobody picks.',
    area: "marketing",
    stage: "start",
    minutes: 10,
  },
  {
    slug: "collect-reviews",
    title: "Ask for reviews at the right moment",
    summary: "Ask happy customers for a review right after a good experience.",
    body: "Pick the moment people are happiest (pickup, the end of a session, a finished project) and ask then, with a direct link. Ask for a sentence about the result they got. Put the best few on your website near your main button.",
    area: "proof",
    stage: "steady",
    minutes: 15,
  },
  {
    slug: "business-basics-packet",
    title: "Keep a business basics packet ready",
    summary:
      "A short packet of basics for lenders, funders and big clients. No tax returns or bank details.",
    body: "Gather: your registration and any licenses, a one-page summary of what you do and who for, a few numbers that show how it's going (customers or people served, growth), and two or three reviews or stories. Keep tax documents in your tax software and bank details with your bank; share those only through them when asked.",
    area: "proof",
    stage: "grow",
    minutes: 60,
  },
];
