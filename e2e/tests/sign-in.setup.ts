import fs from "node:fs";
import path from "node:path";
import { test as setup } from "@playwright/test";
import { DASH, signIn, state } from "../helpers";

// Sign-in links are limited to 5 a minute, so each person signs in once and the
// flows reuse the saved session.
const people = [
  { who: "studio-admin", email: "avery.admin@proofandbatter.example", home: /^\/studio/ },
  { who: "northside-owner", email: "olivia.owner@northside.example.org", home: /^\/w\// },
];

for (const p of people) {
  setup(`sign in as ${p.who}, with two-factor set up on first sign-in`, async ({ page }) => {
    await signIn(page, `${DASH}/sign-in`, p.email, p.home);
    fs.mkdirSync(path.dirname(state(p.who)), { recursive: true });
    await page.context().storageState({ path: state(p.who) });
  });
}
