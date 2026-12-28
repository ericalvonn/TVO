import { expect, test } from "@playwright/test";
import { DASH, state } from "../helpers";

test.use({ storageState: state("northside-owner") });

test("the owner drafts a grant answer from the vault and approves it", async ({ page }) => {
  await page.goto(`${DASH}/w/northside-neighbors/proof/applications`);
  await page.getByRole("link", { name: "Neighborhood Stability Grant 2027" }).click();
  await expect(
    page.getByRole("heading", { name: "Neighborhood Stability Grant 2027", level: 1 }),
  ).toBeVisible();

  const q = page.getByRole("listitem", { name: /^1\. Describe the need/ });
  await expect(q).toContainText("Draft");
  await q
    .getByRole("group", { name: "How to answer question 1" })
    .getByRole("button", { name: "Assist me" })
    .click();

  // Every drafted sentence cites a vault item.
  await expect(q.getByText("Drafted from your vault")).toBeVisible();
  const first = q.getByRole("textbox", { name: "Sentence 1" });
  await expect(first).not.toHaveValue("");
  await expect(q.getByText(/^\[1\] /)).toBeVisible();

  page.once("dialog", (d) => void d.accept());
  await q.getByRole("button", { name: "Approve this answer" }).click();
  await expect(q).toContainText("Approved");
  await expect(page.getByText(/1 of 3 answers approved/)).toBeVisible();
});
