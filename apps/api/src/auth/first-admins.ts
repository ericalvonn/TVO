import type { EmailProvider } from "@pb/providers";
import type { Config } from "../config.js";
import { tempPasswordEmail } from "./emails.js";
import { TEMP_DAYS, type PasswordService } from "./passwords.js";

// Addresses nobody can have, used by made-up people on staging.
const MADE_UP = /(\.(example|test|invalid|localhost)|[@.]example\.(com|org|net))$/i;

/**
 * Everyone gets a temporary password from their account manager, except the studio's
 * own admins, who have nobody above them. When the API starts, any who has no
 * password yet is emailed one. Returns how many were sent.
 */
export async function welcomeAdmins(d: {
  config: Config;
  email: EmailProvider;
  passwords: PasswordService;
}): Promise<number> {
  let sent = 0;
  for (const who of await d.passwords.adminsWithout()) {
    if (d.config.NODE_ENV === "production" && MADE_UP.test(who.email)) continue;
    await d.email.send({
      ...tempPasswordEmail({
        to: who.email,
        name: who.name,
        signInUrl: `${d.config.DASHBOARD_URL.replace(/\/$/, "")}/sign-in`,
        tempPassword: await d.passwords.replaceWithTemp(who.id),
        tempDays: TEMP_DAYS,
      }),
      from: d.config.EMAIL_FROM,
    });
    sent++;
  }
  return sent;
}
