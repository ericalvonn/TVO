import { expect, test } from "@playwright/test";
import { DASH, emailsTo, nextEmail, state } from "../helpers";

const tag = () => Date.now().toString(36);

test("a client sends their newsletter information, the studio designs it, the owner approves", async ({
  browser,
}) => {
  const issue = `Spring ${tag()}`;
  const owner = await (
    await browser.newContext({ storageState: state("northside-owner") })
  ).newPage();
  await owner.goto(`${DASH}/w/northside-neighbors/campaigns`);
  await owner.getByLabel("Which issue is it?").fill(issue);
  await owner.getByRole("button", { name: "Start a newsletter" }).click();
  await owner.getByLabel("Main headline").fill("A spring to remember");
  await owner.getByLabel("Number 1", { exact: true }).fill("312");
  await owner.getByLabel("What number 1 counts").fill("families helped");
  await owner.getByLabel("Choose files").setInputFiles({
    name: "team.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Our team"),
  });
  await expect(owner.getByText("File added.")).toBeVisible();
  await owner.getByRole("button", { name: "Send it to Proof & Batter" }).click();
  await expect(owner.getByText("We'll design it and bring it back here")).toBeVisible();

  const studio = await (
    await browser.newContext({ storageState: state("studio-admin") })
  ).newPage();
  await studio.goto(`${DASH}/studio/newsletters`);
  await studio.getByRole("button", { name: `Open Northside Neighbors Alliance, ${issue}` }).click();
  await expect(studio.getByText("312 families helped")).toBeVisible();
  const design = (words: string) => ({
    name: "newsletter.html",
    mimeType: "text/html",
    buffer: Buffer.from(
      `<!doctype html><html><body><h1>${words}</h1><p>Hello {{first_name}}, thank you for a wonderful season together.</p></body></html>`,
    ),
  });
  await studio.getByLabel("Choose the file").setInputFiles(design("First try"));
  await expect(studio.getByText("What we checked")).toBeVisible();
  const before = emailsTo("olivia.owner@northside.example.org").length;
  await studio.getByRole("button", { name: "Send for approval" }).click();
  await expect(studio.getByText("Sent for approval. We emailed the owner.")).toBeVisible();
  await nextEmail("olivia.owner@northside.example.org", before, /newsletter is ready/);

  await owner.goto(`${DASH}/w/northside-neighbors/campaigns`);
  await owner
    .getByRole("region", { name: `${issue} newsletter` })
    .getByRole("link", { name: "Read the newsletter" })
    .click();
  await expect(
    owner.frameLocator('iframe[title^="Preview"]').getByRole("heading", { name: "First try" }),
  ).toBeVisible();
  await owner.getByLabel("Or ask for a change").fill("Please say Second try");
  await owner.getByRole("button", { name: "Ask for the change" }).click();
  await expect(owner.getByText("We're making the change you asked for")).toBeVisible();

  await studio.reload();
  await studio.getByRole("button", { name: `Open Northside Neighbors Alliance, ${issue}` }).click();
  await expect(studio.getByText("They asked: Please say Second try")).toBeVisible();
  await studio.getByLabel("Upload a new version").setInputFiles(design("Second try"));
  await expect(studio.getByText("Uploaded and checked.")).toBeVisible();
  await studio.getByRole("button", { name: "Send for approval" }).click();
  await expect(studio.getByText("Sent for approval. We emailed the owner.")).toBeVisible();
  await owner.reload();
  await expect(
    owner.frameLocator('iframe[title^="Preview"]').getByRole("heading", { name: "Second try" }),
  ).toBeVisible();
});

test("an owner saves receipts and downloads the year's folder", async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: state("northside-owner") });
  const page = await ctx.newPage();
  const store = `Gulf Paper ${tag()}`;
  await page.goto(`${DASH}/w/northside-neighbors/money`);
  await page.getByLabel("Choose receipts").setInputFiles({
    name: "receipt.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(`%PDF-1.4\nStore: ${store}\nTotal: 48.20\n`),
  });
  await expect(page.getByText("Receipt saved.")).toBeVisible();
  const check = page.getByRole("heading", { name: /Is this right\?|Add the details/ });
  await expect(check).toBeVisible();
  await page.getByLabel("What or where").fill(store);
  await page.getByLabel("Amount").fill("48.20");
  await page.getByRole("button", { name: "Yes, save it" }).click();
  await expect(page.getByRole("list", { name: /Saved in/ })).toContainText(store);
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: /Download the \d{4} folder/ }).click();
  expect((await download).suggestedFilename()).toMatch(/northside-neighbors-\d{4}-tax-folder\.zip/);
});

test("someone added to the team gets a temporary password and creates their own", async ({
  browser,
}) => {
  const email = `new.${tag()}@northside.example.org`;
  const owner = await (
    await browser.newContext({ storageState: state("northside-owner") })
  ).newPage();
  await owner.goto(`${DASH}/w/northside-neighbors/people`);
  await owner.getByLabel(/email/i).first().fill(email);
  await owner.getByLabel("Name", { exact: false }).first().fill("Nadia Newhire");
  await owner.getByLabel("Role", { exact: false }).last().selectOption("staff");
  await owner
    .getByRole("button", { name: /invit|add/i })
    .last()
    .click();
  const temp = /temporary password: (\S+)/.exec((await nextEmail(email, 0)).body)![1]!;

  const page = await (await browser.newContext()).newPage();
  await page.goto(`${DASH}/sign-in`);
  await expect(page.getByText(/create an? account|email me a link/i)).toHaveCount(0);
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("textbox", { name: "Password" }).fill(temp);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Create your password." })).toBeVisible();
  // Going around it leads back to it.
  await page.goto(`${DASH}/w/northside-neighbors`);
  await expect(page.getByRole("heading", { name: "Create your password." })).toBeVisible();
  const field = page.getByRole("textbox", { name: "New password" });
  await field.fill("password1234");
  await page.getByRole("button", { name: "Save my password" }).click();
  await expect(page.getByText("easy to guess")).toBeVisible();
  await field.fill("lantern orchard velvet tide");
  await page.getByRole("button", { name: "Save my password" }).click();
  await expect(page).toHaveURL(/\/w\/northside-neighbors/);

  // Later they forget it: there's no link to ask for, and their account manager sends another.
  const before = emailsTo(email).length;
  owner.on("dialog", (d) => void d.accept());
  await owner.reload();
  await owner
    .getByRole("row", { name: new RegExp(email) })
    .getByRole("button", { name: "Send a temporary password" })
    .click();
  await expect(owner.getByText(`Temporary password sent to ${email}.`)).toBeVisible();
  const next = /temporary password: (\S+)/.exec((await nextEmail(email, before)).body)![1]!;
  await page.goto(`${DASH}/sign-in`);
  await expect(page.getByText(/forgot/i)).toHaveCount(0);
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("textbox", { name: "Password" }).fill(next);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Create your password." })).toBeVisible();
});
