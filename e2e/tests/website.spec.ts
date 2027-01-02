import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { DASH, state } from "../helpers";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const HOME = `<!doctype html><html lang="en"><head><title>Northside</title></head><body>
<h1>Neighbors helping neighbors</h1>
<p>We have helped families in Houston since 1998, one door at a time, every single week.</p>
<a class="btn" href="/give">Give now</a>
<img src="/team.png" alt="Volunteers">
</body></html>`;

test("the studio connects a website, the owner changes it, and visitors see it", async ({
  browser,
}) => {
  // The client's website, hosted somewhere else. It serves whatever the studio last put there.
  let file = HOME;
  const server = http.createServer((req, res) => {
    const png = req.url?.endsWith(".png");
    res.writeHead(200, { "content-type": png ? "image/png" : "text/html" }).end(png ? PNG : file);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const SITE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const studio = await (
    await browser.newContext({ storageState: state("studio-admin") })
  ).newPage();
  await studio.goto(`${DASH}/studio/orgs/northside-neighbors`);
  await studio.getByRole("link", { name: "Their website" }).click();
  await expect(studio.getByRole("heading", { name: "Their website" })).toBeVisible();
  await studio.getByLabel("Address", { exact: true }).fill(SITE);
  await studio.getByRole("button", { name: "Save the address" }).click();
  await studio.getByLabel("Upload the page").setInputFiles({
    name: "index.html",
    mimeType: "text/html",
    buffer: Buffer.from(HOME),
  });
  await studio.getByRole("checkbox", { name: /Neighbors helping neighbors/ }).check();
  await studio.getByRole("checkbox", { name: /Give now/ }).check();
  await studio.getByRole("checkbox", { name: /Volunteers/ }).check();
  await expect(studio.getByLabel("What they'll see it called").first()).toHaveValue(
    "Main headline",
  );
  await studio.getByRole("button", { name: "Save these spots" }).click();
  await expect(studio.getByText("Saved. Download the page")).toBeVisible();
  const got = studio.waitForEvent("download");
  await studio.getByRole("link", { name: "Download the page" }).click();
  const stream = await (await got).createReadStream();
  const parts: Buffer[] = [];
  for await (const c of stream) parts.push(c as Buffer);
  file = Buffer.concat(parts).toString("utf8");
  await studio.getByRole("button", { name: "Turn it on for them" }).click();
  await expect(studio.getByText("It's on. They'll see Website in their menu.")).toBeVisible();

  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(SITE);
  await expect(visitor.getByRole("heading")).toHaveText("Neighbors helping neighbors");

  const owner = await (
    await browser.newContext({ storageState: state("northside-owner") })
  ).newPage();
  await owner.goto(`${DASH}/w/northside-neighbors`);
  await owner.getByRole("link", { name: "Website", exact: true }).first().click();
  await owner.getByRole("button", { name: "Change the Home page" }).click();
  await owner.getByLabel("Main headline").fill("A warm place for everyone");
  await owner.getByLabel("Where it goes").fill("/donate");
  await owner.getByLabel("Replace volunteers").setInputFiles({
    name: "team.png",
    mimeType: "image/png",
    buffer: PNG,
  });
  await expect(owner.getByLabel("What volunteers shows")).toHaveValue("");
  await owner.getByLabel("What volunteers shows").fill("Our 2027 team");
  await owner.getByRole("button", { name: "Publish to your website" }).click();
  await expect(owner.getByText("Published. It shows on your website")).toBeVisible();
  await owner.getByLabel("Message", { exact: true }).fill("Closed Monday for the holiday.");
  await owner.getByRole("button", { name: "Put it up" }).click();
  await expect(owner.getByRole("button", { name: "Take it down" })).toBeVisible();

  const fresh = await (await browser.newContext()).newPage();
  await fresh.goto(SITE);
  await expect(fresh.getByRole("heading")).toHaveText("A warm place for everyone");
  await expect(fresh.getByRole("link", { name: "Give now" })).toHaveAttribute("href", "/donate");
  const photo = fresh.getByRole("img", { name: "Our 2027 team" });
  await expect(photo).toBeVisible();
  await expect
    .poll(() => photo.evaluate((i) => (i as unknown as { naturalWidth: number }).naturalWidth))
    .toBe(1);
  await expect(fresh.getByRole("region", { name: "Notice" })).toHaveText(
    "Closed Monday for the holiday.",
  );
  // A page that isn't set up still shows the message, and keeps its own words.
  await fresh.goto(`${SITE}/about`);
  await expect(fresh.getByRole("region", { name: "Notice" })).toBeVisible();
  await expect(fresh.getByRole("heading")).toHaveText("Neighbors helping neighbors");

  await owner.getByRole("button", { name: "Undo Home" }).click();
  await expect(owner.getByText("Put back the way it was.")).toBeVisible();
  // Someone who saw the change before gets the page's own words back. Answers are kept 30 seconds.
  await fresh.waitForTimeout(31_000);
  await fresh.goto(SITE);
  await expect(fresh.getByRole("heading")).toHaveText("Neighbors helping neighbors");
  server.close();
});
