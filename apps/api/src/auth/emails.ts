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

/**
 * Status update. Built-in wording until approved templates arrive in Phase 3.
 * Says only the status, never notes or case details.
 */
export function statusUpdateEmail(o: {
  to: string;
  firstName: string;
  orgName: string;
  ref: string;
  title: string;
  status: string;
  portalUrl: string | null;
}) {
  const hello = o.firstName ? `Hi ${o.firstName},` : "Hi,";
  const line = `Your request ${o.ref} ("${o.title}") is now: ${o.status}.`;
  const more = o.portalUrl
    ? `You can see the details any time in your portal: ${o.portalUrl}`
    : `Reply to this email if you have any questions.`;
  return {
    to: o.to,
    subject: `${o.orgName}: your request is now ${o.status.toLowerCase()}`,
    text: [hello, "", line, "", more, "", `— ${o.orgName}`].join("\n"),
    html: `<p>${escapeHtml(hello)}</p><p>${escapeHtml(line)}</p><p>${
      o.portalUrl
        ? `<a href="${escapeHtml(o.portalUrl)}">See the details in your portal</a>`
        : escapeHtml(more)
    }</p><p>— ${escapeHtml(o.orgName)}</p>`,
    tags: { kind: "status_update" },
  };
}

/** Sent to whoever filled in a public form. Repeats nothing they wrote. */
export function confirmationEmail(o: {
  to: string;
  firstName: string;
  orgName: string;
  ref: string | null;
  message: string;
}) {
  const hello = o.firstName ? `Hi ${o.firstName},` : "Hi,";
  const ref = o.ref ? `Your reference number is ${o.ref}.` : "";
  return {
    to: o.to,
    subject: `${o.orgName} received your request`,
    text: [hello, "", o.message, ref, "", `— ${o.orgName}`].filter((l) => l !== null).join("\n"),
    html: `<p>${escapeHtml(hello)}</p><p>${escapeHtml(o.message)}</p>${ref ? `<p>${escapeHtml(ref)}</p>` : ""}<p>— ${escapeHtml(o.orgName)}</p>`,
    tags: { kind: "form_confirmation" },
  };
}

export function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}
