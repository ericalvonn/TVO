import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expect, type Page } from "@playwright/test";

export const DASH = "http://localhost:3000";
export const PORTAL = "http://localhost:3001";
const MAIL_LOG = process.env.MAIL_LOG ?? path.join(import.meta.dirname, ".out", "api.log");

/** Saved sign-ins, one per seed person, written by sign-in.setup.ts. */
export const state = (who: string) => path.join(import.meta.dirname, ".out", "auth", `${who}.json`);

/** Every email the development stand-in printed to the API log for this address, oldest first. */
export function emailsTo(address: string): { subject: string; body: string }[] {
  if (!fs.existsSync(MAIL_LOG)) return [];
  return fs
    .readFileSync(MAIL_LOG, "utf8")
    .split("\n[email ")
    .slice(1)
    .filter((p) => p.split("\n")[0]!.includes(`to=${address}`))
    .map((p) => {
      const lines = p.split("\n");
      return {
        subject: (lines[1] ?? "").replace(/^subject: /, ""),
        body: lines.slice(2).join("\n"),
      };
    });
}

/** Waits for an email to this address that wasn't there before `since` emails had arrived. */
export async function nextEmail(address: string, since: number, subject?: RegExp) {
  let found: { subject: string; body: string } | undefined;
  await expect
    .poll(
      () => {
        found = emailsTo(address)
          .slice(since)
          .find((m) => !subject || subject.test(m.subject));
        return Boolean(found);
      },
      { timeout: 45_000, message: `an email to ${address}` },
    )
    .toBe(true);
  return found!;
}

export const firstLink = (body: string) => {
  const m = /https?:\/\/[^\s)>"]+/.exec(body);
  if (!m) throw new Error(`No link in email:\n${body}`);
  return m[0];
};

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32(s: string) {
  let bits = 0;
  let v = 0;
  const out: number[] = [];
  for (const c of s.replace(/\s/g, "")) {
    v = (v << 5) | B32.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      out.push((v >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
/** The current authenticator code for a two-factor setup key (RFC 6238, 30 seconds, 6 digits). */
export function totp(secret: string) {
  const m = Buffer.alloc(8);
  m.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = crypto.createHmac("sha1", base32(secret)).update(m).digest();
  const o = h[19]! & 15;
  const n = ((h[o]! & 127) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!;
  return String(n % 1e6).padStart(6, "0");
}

/** Where each person's authenticator setup key is kept, so a reused database still signs in. */
const keyFile = (email: string) => path.join(import.meta.dirname, ".out", "auth", `${email}.key`);

const PASSWORD = "copper kettle harbor moss";

/**
 * Signs in with a password. The first time, creates it the way anyone can: "Forgot
 * password?", the link in the email, a new password. People who must use two-factor
 * sign-in set it up on first sign-in, and enter a code after that. Ends when the
 * browser reaches `home`.
 */
export async function signIn(page: Page, url: string, email: string, home: RegExp) {
  const made = path.join(import.meta.dirname, ".out", "auth", `${email}.password`);
  await page.goto(url);
  if (!fs.existsSync(made)) {
    const before = emailsTo(email).length;
    await page.getByRole("button", { name: "Forgot password?" }).click();
    await page.getByLabel("Email address").fill(email);
    await page.getByRole("button", { name: "Email me the link" }).click();
    await expect(page.getByText(/check your email/i)).toBeVisible();
    await page.goto(firstLink((await nextEmail(email, before)).body));
    await page.getByRole("textbox", { name: "New password" }).fill(PASSWORD);
    await page.getByRole("button", { name: "Save my password" }).click();
    await expect(page.getByText("Your new password is saved.")).toBeVisible();
    fs.mkdirSync(path.dirname(made), { recursive: true });
    fs.writeFileSync(made, "");
  }
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("textbox", { name: "Password" }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();

  const setUp = page.getByRole("heading", { name: "Set up two-factor sign-in" });
  const enter = page.getByRole("heading", { name: "Enter your code" });
  // Home counts only once its page has rendered: the session check may still send the
  // browser on to two-factor sign-in.
  const atHome = async () =>
    home.test(new URL(page.url()).pathname) &&
    !(await setUp.isVisible()) &&
    !(await enter.isVisible()) &&
    (await page.locator("main h1").first().isVisible());
  await expect
    .poll(async () => (await atHome()) || (await setUp.isVisible()) || (await enter.isVisible()), {
      timeout: 30_000,
      message: "sign-in to finish",
    })
    .toBe(true);
  if (await setUp.isVisible()) {
    await page.getByRole("button", { name: "Set up my authenticator" }).click();
    await expect(
      page.getByRole("img", { name: "QR code for your authenticator app" }),
    ).toBeVisible();
    const secret = (await page.getByLabel("Setup key").innerText()).replace(/\s/g, "");
    fs.mkdirSync(path.dirname(keyFile(email)), { recursive: true });
    fs.writeFileSync(keyFile(email), secret);
    await page.getByLabel("6-digit code").fill(totp(secret));
    await page.getByRole("button", { name: "Turn on two-factor sign-in" }).click();
    await page.getByRole("button", { name: "I've saved my codes" }).click();
  } else if (await enter.isVisible()) {
    if (!fs.existsSync(keyFile(email))) {
      throw new Error(
        `${email} already has two-factor sign-in, but its key wasn't saved. Start from fresh seed data.`,
      );
    }
    const secret = fs.readFileSync(keyFile(email), "utf8");
    // A code works once: if this window's code was just used, wait for the next one.
    for (let attempt = 0; attempt < 2; attempt++) {
      await page.getByLabel("6-digit code").fill(totp(secret));
      await page.getByRole("button", { name: "Continue" }).click();
      const refused = await page
        .getByText("That code didn't work")
        .waitFor({ timeout: 3000 })
        .then(
          () => true,
          () => false,
        );
      if (!refused) break;
      await page.waitForTimeout(31_000 - (Date.now() % 30_000));
    }
  }
  await expect.poll(atHome, { timeout: 30_000, message: `to reach ${home}` }).toBe(true);
}
