import { expect, test } from "@playwright/test";
import { emailsTo, firstLink, nextEmail, PORTAL } from "../helpers";

const unique = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

test("a customer books an appointment through the booking widget @phone", async ({ page }) => {
  const email = `e2e.booker.${unique()}@example.com`;
  await page.goto(`${PORTAL}/magnolia-notary/book`);
  await page.getByRole("button", { name: /Mobile notary visit/ }).click();
  // The last day shown leaves the most room for the organization's minimum notice.
  await page.getByRole("list", { name: "Days with open times" }).getByRole("button").last().click();
  const time = page.getByRole("list", { name: /times/i }).last().getByRole("button").first();
  await time.click();
  await expect(page.getByRole("heading", { name: "Your details" })).toBeVisible();
  await page.getByLabel("First name (required)").fill("Testy");
  await page.getByLabel("Last name").fill("Booker");
  await page.getByLabel("Email (required)").fill(email);
  await page.getByLabel("Phone").fill("713-555-0143");
  await page.getByLabel(/Where should we meet you/).fill("100 Example St, Houston");
  const before = emailsTo(email).length;
  await page.getByRole("button", { name: "Book this time" }).click();

  const done = page.getByRole("status").filter({ hasText: "You're booked" });
  await expect(done).toBeVisible();
  await expect(done).toContainText("100 Example St, Houston");

  const confirmation = await nextEmail(email, before, /^You're booked/);
  const manage = /Change or cancel: (\S+)/.exec(confirmation.body)?.[1];
  expect(manage, "the confirmation has a change-or-cancel link").toBeTruthy();
  await page.goto(manage!);
  await expect(page.getByRole("main")).toContainText("Mobile notary visit");
});

test("a guardian registers a child for a youth event @phone", async ({ page }) => {
  const email = `e2e.guardian.${unique()}@example.com`;
  await page.goto(`${PORTAL}/bayou-youth/events/summer-day-camp`);
  await expect(page.getByRole("heading", { name: "Summer Day Camp: Week 1" })).toBeVisible();
  // The seeded camp has one spot left: the first run takes it, later runs join the waitlist.
  const full = await page.getByText("Full — join the waitlist").isVisible();

  await expect(page.getByText("Children don't need an account.")).toBeVisible();
  const guardian = page.getByRole("group", { name: "Parent or guardian" });
  await guardian.getByLabel("First name (required)").fill("Gina");
  await guardian.getByLabel("Email (required)").fill(email);
  const child = page.getByRole("group", { name: "Child 1" });
  await child.getByLabel("First name (required)").fill("Kit");
  await child.getByLabel("Age or grade (required)").fill("8");
  const pickup = page.getByRole("group", { name: "Who will pick up?" });
  await pickup.getByLabel("Name (required)").fill("Gina");
  await pickup.getByLabel("Phone (required)").fill("713-555-0144");

  const submit = page.getByRole("button", {
    name: full ? "Join the waitlist" : "Register my children",
  });
  // Without the guardian's attestation, nothing is sent.
  await submit.click();
  await expect(
    page.getByText("Please confirm you are the parent or legal guardian.").first(),
  ).toBeVisible();
  await page.getByRole("checkbox", { name: /parent or legal guardian/ }).check();
  const before = emailsTo(email).length;
  await submit.click();

  const outcome = full ? "You're on the waitlist" : "You're registered";
  await expect(page.getByRole("heading", { name: outcome })).toBeVisible();
  const mail = await nextEmail(email, before);
  expect(mail.body).toContain("Kit");
  expect(firstLink(mail.body)).toBeTruthy();
});
