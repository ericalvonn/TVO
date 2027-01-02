import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";

/**
 * Branded PDFs for The Proof Room: portfolios (evidence gathered for a
 * purpose) and application answers with their sources. Every figure prints
 * with where it came from. Fonts: Fraunces and Manrope (SIL Open Font License).
 */

const font = (f: string) => fileURLToPath(new URL(`../../assets/fonts/${f}`, import.meta.url));
const FONTS = {
  display: font("Fraunces-SemiBold.ttf"),
  body: font("Manrope-Regular.ttf"),
  bold: font("Manrope-Bold.ttf"),
};
const INK = "#16130F";
const MUTED = "#5A524A";
const RULE = "#E4DCD0";
const ORANGE = "#B4470C";

export interface PdfEvidence {
  kind: string;
  kindName: string;
  title: string;
  description: string;
  figure: string | null;
  when: string | null;
  source: string;
  verified: boolean;
  expiresOn: string | null;
  program: string;
  note?: string;
}

export interface PdfOrg {
  name: string;
  branding: Record<string, unknown>;
}

function accent(org: PdfOrg): string {
  for (const k of ["accentColor", "primaryColor", "accent", "primary"]) {
    const v = org.branding[k];
    if (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v)) return v;
  }
  return ORANGE;
}

function newDoc(title: string, org: PdfOrg) {
  const doc = new PDFDocument({
    size: "LETTER",
    margins: { top: 60, bottom: 66, left: 60, right: 60 },
    bufferPages: true,
    info: { Title: title, Author: org.name, Creator: "Proof & Batter" },
    lang: "en-US",
  });
  doc.registerFont("display", FONTS.display);
  doc.registerFont("body", FONTS.body);
  doc.registerFont("bold", FONTS.bold);
  return doc;
}

function finish(doc: PDFKit.PDFDocument, footer: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc
      .font("body")
      .fontSize(8.5)
      .fillColor(MUTED)
      .text(`${footer} · Page ${i + 1} of ${range.count}`, 60, doc.page.height - 42, {
        width: doc.page.width - 120,
        align: "center",
        lineBreak: false,
      });
    doc.page.margins.bottom = bottom;
  }
  doc.end();
  return done;
}

function header(
  doc: PDFKit.PDFDocument,
  org: PdfOrg,
  eyebrow: string,
  title: string,
  sub: string[],
) {
  const color = accent(org);
  doc.rect(0, 0, doc.page.width, 8).fill(color);
  doc.moveDown(0.2);
  doc
    .font("bold")
    .fontSize(9)
    .fillColor(color)
    .text(`${org.name.toUpperCase()} · ${eyebrow.toUpperCase()}`, {
      characterSpacing: 1,
    });
  doc.moveDown(0.4);
  doc.font("display").fontSize(26).fillColor(INK).text(title, { lineGap: 2 });
  if (sub.length) {
    doc.moveDown(0.3);
    doc.font("body").fontSize(10.5).fillColor(MUTED).text(sub.join("  ·  "));
  }
  doc.moveDown(0.8);
  rule(doc);
}

function rule(doc: PDFKit.PDFDocument) {
  const y = doc.y;
  doc
    .moveTo(doc.page.margins.left, y)
    .lineTo(doc.page.width - doc.page.margins.right, y)
    .lineWidth(0.75)
    .strokeColor(RULE)
    .stroke();
  doc.moveDown(0.8);
}

/** Keeps a block from starting at the very bottom of a page. */
function room(doc: PDFKit.PDFDocument, needed: number) {
  if (doc.y + needed > doc.page.height - doc.page.margins.bottom) doc.addPage();
}

function sourceLine(e: PdfEvidence): string {
  return [
    e.source ? `Source: ${e.source}` : "Source: not recorded",
    e.verified ? "Verified" : "Not yet verified",
    e.expiresOn ? `Valid through ${longDate(e.expiresOn)}` : null,
    e.program ? `Program: ${e.program}` : null,
  ]
    .filter(Boolean)
    .join("  ·  ");
}

export function longDate(d: string): string {
  return new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

export async function portfolioPdf(p: {
  org: PdfOrg;
  title: string;
  purposeName: string;
  audience: string;
  summary: string;
  items: PdfEvidence[];
  generatedOn: string;
}): Promise<Buffer> {
  const doc = newDoc(p.title, p.org);
  const color = accent(p.org);
  header(
    doc,
    p.org,
    p.purposeName,
    p.title,
    [p.audience ? `Prepared for ${p.audience}` : "", longDate(p.generatedOn)].filter(Boolean),
  );
  if (p.summary) {
    doc.font("body").fontSize(11.5).fillColor(INK).text(p.summary, { lineGap: 3 });
    doc.moveDown(1);
  }
  for (const e of p.items) {
    room(doc, 110);
    doc
      .font("bold")
      .fontSize(8.5)
      .fillColor(color)
      .text(e.kindName.toUpperCase(), { characterSpacing: 1 });
    doc.moveDown(0.2);
    doc.font("display").fontSize(15).fillColor(INK).text(e.title, { lineGap: 1 });
    if (e.figure) {
      doc.moveDown(0.2);
      doc.font("display").fontSize(24).fillColor(color).text(e.figure, { continued: !!e.when });
      if (e.when) doc.font("body").fontSize(10.5).fillColor(MUTED).text(`   ${e.when}`);
    } else if (e.when) {
      doc.font("body").fontSize(10.5).fillColor(MUTED).text(e.when);
    }
    if (e.description) {
      doc.moveDown(0.3);
      doc.font("body").fontSize(11).fillColor(INK).text(e.description, { lineGap: 2.5 });
    }
    if (e.note) {
      doc.moveDown(0.3);
      doc.font("bold").fontSize(10.5).fillColor(INK).text(e.note, { lineGap: 2 });
    }
    doc.moveDown(0.35);
    doc.font("body").fontSize(9).fillColor(MUTED).text(sourceLine(e), { lineGap: 1.5 });
    doc.moveDown(0.9);
    rule(doc);
  }
  if (!p.items.length) {
    doc
      .font("body")
      .fontSize(11)
      .fillColor(MUTED)
      .text("No evidence has been added to this portfolio yet.");
  }
  return finish(doc, `${p.org.name} · ${p.title}`);
}

export async function answersPdf(p: {
  org: PdfOrg;
  title: string;
  funder: string;
  dueOn: string | null;
  questions: {
    question: string;
    approved: boolean;
    statements: { text: string; sources: number[] }[];
  }[];
  sources: PdfEvidence[];
  generatedOn: string;
}): Promise<Buffer> {
  const doc = newDoc(p.title, p.org);
  const color = accent(p.org);
  header(
    doc,
    p.org,
    "Application answers",
    p.title,
    [
      p.funder ? `For ${p.funder}` : "",
      p.dueOn ? `Due ${longDate(p.dueOn)}` : "",
      `Prepared ${longDate(p.generatedOn)}`,
    ].filter(Boolean),
  );
  p.questions.forEach((q, i) => {
    room(doc, 90);
    doc
      .font("bold")
      .fontSize(8.5)
      .fillColor(color)
      .text(`QUESTION ${i + 1}${q.approved ? "" : " · DRAFT, NOT YET APPROVED"}`, {
        characterSpacing: 1,
      });
    doc.moveDown(0.2);
    doc.font("display").fontSize(14).fillColor(INK).text(q.question, { lineGap: 1.5 });
    doc.moveDown(0.4);
    if (!q.statements.length) {
      doc.font("body").fontSize(11).fillColor(MUTED).text("Not answered yet.");
    }
    q.statements.forEach((s, j) => {
      doc
        .font("body")
        .fontSize(11.5)
        .fillColor(INK)
        .text(`${s.text} `, { continued: true, lineGap: 3 });
      doc
        .font("bold")
        .fontSize(8.5)
        .fillColor(color)
        .text(`[${s.sources.join(", ")}]`, { continued: j < q.statements.length - 1, lineGap: 3 });
      if (j < q.statements.length - 1)
        doc.font("body").fontSize(11.5).text(" ", { continued: true });
    });
    doc.moveDown(1.1);
    rule(doc);
  });
  room(doc, 80);
  doc.font("display").fontSize(16).fillColor(INK).text("Sources");
  doc.moveDown(0.5);
  p.sources.forEach((e, i) => {
    room(doc, 40);
    doc
      .font("bold")
      .fontSize(10.5)
      .fillColor(INK)
      .text(
        `[${i + 1}] ${e.title}${e.figure ? `: ${e.figure}` : ""}${e.when ? ` (${e.when})` : ""}`,
        { lineGap: 1.5 },
      );
    doc.font("body").fontSize(9).fillColor(MUTED).text(sourceLine(e), { lineGap: 1.5 });
    doc.moveDown(0.5);
  });
  return finish(doc, `${p.org.name} · ${p.title}`);
}

const dollars = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

/** A paid invoice, for the tax folder. */
export async function invoicePdf(p: {
  org: PdfOrg;
  number: string;
  title: string;
  to: string;
  issuedOn: string | null;
  paidOn: string | null;
  lines: { description: string; quantity: number; unitCents: number; amountCents: number }[];
  subtotalCents: number;
  discountCents: number;
  totalCents: number;
  paidCents: number;
  returnedCents: number;
}): Promise<Buffer> {
  const doc = newDoc(`${p.number} from ${p.org.name}`, p.org);
  header(doc, p.org, "Invoice", p.title ? `${p.number}: ${p.title}` : p.number, [
    `For ${p.to}`,
    ...(p.issuedOn ? [`Sent ${longDate(p.issuedOn)}`] : []),
    ...(p.paidOn ? [`Paid ${longDate(p.paidOn)}`] : []),
  ]);
  const left = doc.page.margins.left;
  const width = doc.page.width - left * 2;
  const row = (a: string, b: string, bold = false) => {
    doc.font(bold ? "bold" : "body").fontSize(10.5);
    const h = doc.heightOfString(a, { width: width - 120 });
    room(doc, h + 8);
    const y = doc.y;
    doc.fillColor(INK).text(a, left, y, { width: width - 120 });
    doc.text(b, left + width - 110, y, { width: 110, align: "right" });
    doc.y = y + h + 8;
    doc.x = left;
  };
  for (const l of p.lines)
    row(
      l.quantity === 1
        ? l.description
        : `${l.description} (${l.quantity} at ${dollars(l.unitCents)})`,
      dollars(l.amountCents),
    );
  rule(doc);
  if (p.discountCents) {
    row("Subtotal", dollars(p.subtotalCents));
    row("Discount", `-${dollars(p.discountCents)}`);
  }
  row("Total", dollars(p.totalCents), true);
  row("Paid", dollars(p.paidCents));
  if (p.returnedCents) row("Given back", `-${dollars(p.returnedCents)}`);
  return finish(doc, p.org.name);
}

/** A donor's gifts for the year, for the organization to check and send. */
export async function donorLetterPdf(p: {
  org: PdfOrg;
  year: number;
  donor: string;
  gifts: { on: string; cents: number; receipt: string; fund: string }[];
  totalCents: number;
  /** The organization's own wording, such as its EIN. */
  note: string;
  today: string;
}): Promise<Buffer> {
  const doc = newDoc(`${p.year} gifts from ${p.donor}`, p.org);
  header(doc, p.org, `${p.year} gifts`, `Thank you, ${p.donor}`, [longDate(p.today)]);
  const body = (t: string) => {
    doc.font("body").fontSize(11).fillColor(INK).text(t, { lineGap: 3 });
    doc.moveDown(0.8);
  };
  body(
    `In ${p.year} you gave ${dollars(p.totalCents)} to ${p.org.name}. Here is every gift we received from you.`,
  );
  for (const g of p.gifts) {
    room(doc, 20);
    doc
      .font("body")
      .fontSize(10.5)
      .fillColor(INK)
      .text(
        [
          longDate(g.on),
          dollars(g.cents),
          ...(g.fund ? [g.fund] : []),
          ...(g.receipt ? [`receipt ${g.receipt}`] : []),
        ].join("  ·  "),
      );
    doc.moveDown(0.3);
  }
  doc.moveDown(0.8);
  rule(doc);
  body("No goods or services were provided in exchange for these gifts.");
  if (p.note) body(p.note);
  body("Please keep this letter for your tax records.");
  body(p.org.name);
  return finish(doc, `${p.org.name}, ${p.year} gifts`);
}
