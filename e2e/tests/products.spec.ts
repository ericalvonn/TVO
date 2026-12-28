import { expect, test } from "@playwright/test";
import { DASH, state } from "../helpers";

test("the studio offers prepaid hours, the owner approves, and pays the invoice", async ({
  browser,
}) => {
  // The studio proposes. Nothing is charged yet.
  const studio = await browser.newContext({ storageState: state("studio-admin") });
  const s = await studio.newPage();
  await s.goto(`${DASH}/studio/orgs/northside-neighbors`);
  const offer = s.getByRole("form", { name: "Offer something" });
  await offer.getByLabel("What", { exact: true }).selectOption("va_hours");
  await offer.getByLabel("Hours").fill("5");
  await offer.getByRole("button", { name: "Send for approval" }).click();
  await expect(
    s.getByText("Proposed. Their owner approves it on their billing page."),
  ).toBeVisible();
  await studio.close();

  // The owner approves on their billing page; the invoice follows.
  const owner = await browser.newContext({ storageState: state("northside-owner") });
  const o = await owner.newPage();
  await o.goto(`${DASH}/w/northside-neighbors/billing`);
  const extras = o.getByRole("region", { name: "Assistants, hours and extras" });
  const waiting = extras
    .getByRole("listitem")
    .filter({ hasText: "Virtual Assistant hours, 5 hours" })
    .first();
  await expect(waiting).toContainText("$175.00");
  o.once("dialog", (d) => void d.accept());
  await waiting.getByRole("button", { name: "Approve" }).click();
  await expect(
    extras.getByText("Approved. Its invoice is below; it starts once paid."),
  ).toBeVisible();

  // Newest first: the approval's invoice is the top "Add-ons and extras" row.
  const invoices = o.getByRole("region", { name: "Invoices" });
  const row = invoices.getByRole("row").filter({ hasText: "Add-ons and extras" }).first();
  await expect(row).toContainText("$175.00");
  await expect(row).toContainText("Open");
  const number = (await row.getByRole("cell").first().innerText()).trim();
  await row.getByRole("button", { name: "Pay $175.00" }).click();
  await expect(
    o.getByText("Test payment page (development only). No card is charged."),
  ).toBeVisible();
  await o.getByRole("button", { name: "Pay $175.00 (test)" }).click();
  await o.goto(`${DASH}/w/northside-neighbors/billing`);
  await expect(
    o.getByRole("region", { name: "Invoices" }).getByRole("row").filter({ hasText: number }),
  ).toContainText("Paid");
  await expect(
    o
      .getByRole("list", { name: "What you have" })
      .getByText("Virtual Assistant hours, 5 hours")
      .first(),
  ).toBeVisible();
  await owner.close();
});
