import { expect, test } from "@playwright/test";
import { DASH, emailsTo, firstLink, nextEmail, state } from "../helpers";

test.use({ storageState: state("northside-owner") });
const W = `${DASH}/w/northside-neighbors`;
const MARIA = "maria.member@northside.example.org";

test("the owner sends an invoice and the customer pays it on the test checkout", async ({
  page,
}) => {
  const title = `Workshop ${Date.now().toString(36)}`;
  await page.goto(`${W}/invoices`);
  await page.getByRole("button", { name: "Start an invoice or estimate" }).click();
  await page.getByLabel("Who it's for").fill("Maria");
  await page.getByRole("button", { name: /Maria Member/ }).click();
  await page.getByLabel("Title (optional)").fill(title);
  await page.getByRole("button", { name: "Start the invoice" }).click();

  await expect(page.getByRole("heading", { name: `Draft invoice: ${title}` })).toBeVisible();
  await page.getByLabel("Line 1: description").fill("Workshop seat");
  await page.getByLabel("Quantity").fill("2");
  await page.getByLabel("Price each ($)").fill("25");
  await page.getByRole("button", { name: "Save the draft" }).click();
  await expect(page.getByRole("form", { name: "What it's for" })).toContainText("$50.00");
  const before = emailsTo(MARIA).length;
  await page.getByRole("button", { name: "Send the invoice to Maria Member" }).click();
  await expect(page.getByRole("status")).toContainText("is on its way to");

  // The customer opens the emailed link: no account needed.
  const sent = await nextEmail(MARIA, before, /^Invoice INV-/);
  const customer = await page.context().browser()!.newPage();
  await customer.goto(firstLink(sent.body.slice(sent.body.indexOf("Pay $50.00"))));
  await expect(customer.getByRole("heading", { name: title })).toBeVisible();
  await customer.getByRole("button", { name: "Pay $50.00" }).click();
  await expect(
    customer.getByText("Test payment page (development only). No card is charged."),
  ).toBeVisible();
  await customer.getByRole("button", { name: "Pay $50.00 (test)" }).click();
  await expect(customer.getByRole("status")).toContainText("Paid in full");
  await nextEmail(MARIA, before, /^Paid: INV-/);
  await customer.close();

  await page.goto(`${W}/invoices`);
  await expect(page.getByRole("row").filter({ hasText: "Maria Member" }).first()).toContainText(
    "Paid",
  );
});

test("the owner downloads the full export of their data", async ({ page }) => {
  await page.goto(`${W}/settings`);
  const section = page.getByRole("region", { name: "Download everything" });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    section.getByRole("link", { name: "Download all our data" }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.zip$/);
  const zip = await readDownload(await download.createReadStream());
  // A zip archive; its file names are stored as plain text in the archive's directory.
  expect(zip.subarray(0, 2).toString()).toBe("PK");
  const names = zip.toString("latin1");
  for (const part of ["README.txt", "export.json", "csv/contacts.csv", "csv/invoices.csv"])
    expect(names).toContain(part);
});

async function readDownload(stream: NodeJS.ReadableStream) {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.from(c as Buffer));
  return Buffer.concat(chunks);
}
