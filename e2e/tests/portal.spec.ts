import { expect, test } from "@playwright/test";
import { DASH, PORTAL, signIn, state } from "../helpers";

test("a member signs in to the portal and messages the organization @phone", async ({
  page,
  browser,
}) => {
  await signIn(
    page,
    `${PORTAL}/northside-neighbors/sign-in`,
    "maria.member@northside.example.org",
    /^\/northside-neighbors\/?$/,
  );
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  // The menu leads everywhere this organization offers, and dark mode is remembered.
  const menu = page.getByRole("navigation", { name: "Portal" });
  await expect(menu.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
  await page.getByRole("button", { name: "Dark" }).click();
  await menu.getByRole("link", { name: "Events" }).click();
  await expect(page).toHaveURL(/\/northside-neighbors\/events$/);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(menu.getByRole("link", { name: "Events" })).toHaveAttribute("aria-current", "page");

  const text = `Question about the workshop (${Date.now().toString(36)})`;
  await page.goto(`${PORTAL}/northside-neighbors/messages`);
  await expect(
    page.getByRole("heading", { name: "Messages with Northside Neighbors Alliance" }),
  ).toBeVisible();
  await page.getByLabel("Your message").fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByRole("list", { name: "Messages" })).toContainText(text);

  // The organization's team sees it in their inbox.
  const team = await browser.newContext({ storageState: state("northside-owner") });
  const inbox = await team.newPage();
  await inbox.goto(`${DASH}/w/northside-neighbors/inbox`);
  await inbox
    .getByRole("navigation", { name: "Conversations" })
    .getByRole("link", { name: /Maria Member/ })
    .click();
  await expect(inbox.getByRole("region", { name: "Conversation" })).toContainText(text);
  await team.close();
});
