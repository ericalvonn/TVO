/** Plain-language emails. Outcomes, not mechanics. */

export function magicLinkEmail({ to, name, url }: { to: string; name: string; url: string }) {
  const hello = name ? `Hi ${name.split(" ")[0]},` : "Hi,";
  const text = [
    hello,
    "",
    "Here is your sign-in link:",
    url,
    "",
    "It works once and expires in 15 minutes. If you didn't ask for it, you can ignore this email.",
  ].join("\n");
  return {
    to,
    subject: "Your sign-in link",
    text,
    html: `<p>${escapeHtml(hello)}</p><p><a href="${escapeHtml(url)}">Sign me in</a></p><p>It works once and expires in 15 minutes. If you didn't ask for it, you can ignore this email.</p>`,
    tags: { kind: "magic_link" },
  };
}

export function invitationEmail(opts: {
  to: string;
  orgName: string;
  inviterName: string;
  signInUrl: string;
  portal: boolean;
}) {
  const what = opts.portal
    ? `${opts.orgName}'s portal`
    : `${opts.orgName}'s workspace on Proof & Batter`;
  const text = [
    `${opts.inviterName || "Someone"} added you to ${what}.`,
    "",
    `Sign in with this email address here: ${opts.signInUrl}`,
    "",
    "We'll email you a one-time link each time you sign in, so there's no password to remember.",
  ].join("\n");
  return {
    to: opts.to,
    subject: `You've been added to ${opts.orgName}`,
    text,
    html: `<p>${escapeHtml(opts.inviterName || "Someone")} added you to ${escapeHtml(what)}.</p><p><a href="${escapeHtml(opts.signInUrl)}">Sign in</a> with this email address.</p><p>We'll email you a one-time link each time you sign in, so there's no password to remember.</p>`,
    tags: { kind: "invitation" },
  };
}

export function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}
