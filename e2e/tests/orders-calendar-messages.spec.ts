import { expect, test } from "@playwright/test";
import { DASH, emailsTo, nextEmail, state } from "../helpers";

const W = `${DASH}/w/northside-neighbors`;
const OWNER = "olivia.owner@northside.example.org";
const MARIA = "maria.member@northside.example.org";
const id = () => Date.now().toString(36);

test("the owner orders merchandise, the studio prices it, and the owner approves", async ({
  browser,
}) => {
  const note = `Navy, logo on the front (${id()})`;
  const owner = await browser.newContext({ storageState: state("northside-owner") });
  const o = await owner.newPage();
  await o.goto(`${W}/orders`);
  const merch = o.getByRole("form", { name: "Merchandise" });
  await merch.getByLabel("How many?").fill("40");
  await merch.getByLabel("Colors, sizes and where the logo goes").fill(note);
  await merch.getByLabel("Your artwork (optional)").setInputFiles({
    name: "logo.png",
    mimeType: "image/png",
    buffer: Buffer.from("fictional artwork"),
  });
  await merch.getByRole("button", { name: "Ask for an invoice" }).click();
  await expect(merch.getByRole("status")).toContainText("We'll come back with a price");
  const mine = o
    .getByRole("region", { name: "Your orders" })
    .getByRole("listitem")
    .filter({ hasText: note });
  await expect(mine).toContainText("We're pricing it");
  await expect(mine).toContainText("logo.png");

  const before = emailsTo(OWNER).length;
  const studio = await browser.newContext({ storageState: state("studio-admin") });
  const s = await studio.newPage();
  await s.goto(`${DASH}/studio`);
  await expect(s.getByRole("region", { name: "Waiting on you" })).toContainText(
    "order needs a price",
  );
  await s.getByRole("link", { name: "Open orders" }).click();
  const theirs = s
    .getByRole("region", { name: "Open orders" })
    .getByRole("listitem")
    .filter({ hasText: note });
  await theirs.getByLabel("Price ($)").fill("480");
  await theirs.getByRole("button", { name: "Send the price" }).click();
  await expect(theirs).toContainText("Waiting for their answer");
  await studio.close();

  const mail = await nextEmail(OWNER, before, /price/i);
  expect(mail.body).toContain("/w/northside-neighbors/orders");

  await o.reload();
  await expect(mine).toContainText("Needs your answer");
  o.once("dialog", (d) => void d.accept());
  await mine.getByRole("button", { name: "Approve $480" }).click();
  await expect(mine).toContainText("Invoice sent");
  await mine.getByRole("link", { name: /Pay the invoice/ }).click();
  await expect(
    o.getByRole("region", { name: "Invoices" }).getByRole("row").filter({ hasText: "$480.00" }),
  ).toContainText("Open");
  await owner.close();
});

test.describe("the workspace", () => {
  test.use({ storageState: state("northside-owner") });

  test("the owner adds a bill to the calendar, changes it and removes it", async ({ page }) => {
    const title = `Rent ${id()}`;
    await page.goto(`${W}/calendar`);
    const add = page.getByRole("form", { name: "Add to the calendar" });
    await add.getByLabel("What is it?").fill(title);
    await add.getByLabel("Kind").selectOption("bill");
    await add.getByRole("button", { name: "Add it" }).click();
    await expect(page.getByText("Added to your calendar.")).toBeVisible();
    await expect(page.getByRole("button", { name: new RegExp(title) }).first()).toBeVisible();

    await page.getByRole("button", { name: `Change ${title}` }).click();
    const change = page.getByRole("form", { name: `Change ${title}` });
    await change.getByLabel("Starts").fill("09:00");
    await change.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("9:00 AM").first()).toBeVisible();

    page.once("dialog", (d) => void d.accept());
    await page.getByRole("button", { name: `Remove ${title}` }).click();
    await expect(page.getByText("Removed.")).toBeVisible();
    await expect(page.getByText(title)).toHaveCount(0);
  });

  test("the owner emails one person from the Email page", async ({ page }) => {
    const text = `Your seat is saved (${id()})`;
    await page.goto(`${W}/campaigns`);
    await page.getByRole("button", { name: "One person" }).click();
    await page.getByRole("textbox", { name: "Who" }).fill("Maria");
    await page.getByRole("button", { name: /Maria Member/ }).click();
    await page.getByLabel("Message to Maria").fill(text);
    const before = emailsTo(MARIA).length;
    await page.getByRole("button", { name: "Email Maria" }).click();
    await expect(page.getByText("Sent. Their reply will show up here.")).toBeVisible();
    expect((await nextEmail(MARIA, before)).body).toContain(text);
  });

  test("dark mode is remembered, and the phone menu reaches every page", async ({ page }) => {
    await page.goto(W);
    await page.getByRole("button", { name: "Dark" }).first().click();
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Everything" }).click();
    await expect(page.getByRole("button", { name: "Close menu" })).toBeFocused();
    await page
      .getByRole("navigation", { name: "Workspace" })
      .getByRole("link", { name: "Plan and billing" })
      .click();
    await expect(page.getByRole("heading", { name: "Plan and billing", level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "Close menu" })).toBeHidden();
  });
});
