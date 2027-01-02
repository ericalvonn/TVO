import { expect, test } from "@playwright/test";
import { DASH, emailsTo, nextEmail, state } from "../helpers";

test.use({ storageState: state("studio-admin") });

test("the studio adds an organization and its owner is invited", async ({ page }) => {
  const id = Date.now().toString(36);
  const owner = `e2e.owner.${id}@example.com`;
  await page.goto(`${DASH}/studio/orgs/new`);
  await expect(page.getByRole("heading", { name: "Add an organization" })).toBeVisible();
  await page.getByLabel("Organization name").fill(`Fictional Test Org ${id}`);
  await expect(page.getByLabel("Short web name")).toHaveValue(`fictional-test-org-${id}`);
  await page.getByLabel("Type").selectOption("business");
  await page.getByLabel("Plan").selectOption("foundation");
  await page.getByLabel("Owner's email").fill(owner);
  await page.getByLabel("Owner's name").fill("Test Owner");
  const before = emailsTo(owner).length;
  await expect(page.getByRole("button", { name: "Create the organization" })).toBeDisabled();
  await page.getByLabel("This client is approved and has paid").check();
  await page.getByRole("button", { name: "Create the organization" }).click();

  await expect(page).toHaveURL(new RegExp(`/studio/orgs/fictional-test-org-${id}$`));
  await expect(page.getByRole("heading", { level: 1 })).toContainText(`Fictional Test Org ${id}`);
  const invite = await nextEmail(owner, before);
  expect(invite.body).toContain("http://localhost:3000");
});
