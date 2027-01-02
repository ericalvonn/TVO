/** Plain-language emails. Outcomes, not mechanics. */

/** A new way in, sent by the person's account manager. */
export function tempPasswordEmail(opts: {
  to: string;
  name: string;
  signInUrl: string;
  tempPassword: string;
  tempDays: number;
}) {
  const hello = opts.name ? `Hi ${opts.name.split(" ")[0]},` : "Hi,";
  const what = "Here is a temporary password for your account.";
  const after = `It works once. When you sign in with it, you'll create your own password. If you don't use it within ${opts.tempDays} days, ask your account manager for a new one. Any password you had before no longer works.`;
  return {
    to: opts.to,
    subject: "Your temporary password",
    text: [
      hello,
      "",
      what,
      "",
      `Sign in here: ${opts.signInUrl}`,
      `Your email: ${opts.to}`,
      `Your temporary password: ${opts.tempPassword}`,
      "",
      after,
    ].join("\n"),
    html: `<p>${escapeHtml(hello)}</p><p>${what}</p><p><a href="${escapeHtml(opts.signInUrl)}">Sign in</a></p><p>Your email: ${escapeHtml(opts.to)}<br>Your temporary password: <strong style="font-family:monospace;font-size:18px">${escapeHtml(opts.tempPassword)}</strong></p><p>${escapeHtml(after)}</p>`,
    tags: { kind: "temporary_password" },
  };
}

export function invitationEmail(opts: {
  to: string;
  orgName: string;
  inviterName: string;
  signInUrl: string;
  portal: boolean;
  /** Null for someone who already has a password of their own. */
  tempPassword: string | null;
  tempDays: number;
}) {
  const what = opts.portal
    ? `${opts.orgName}'s portal`
    : `${opts.orgName}'s workspace on Proof & Batter`;
  const by = `${opts.inviterName || "Someone"} added you to ${what}.`;
  const after = opts.tempPassword
    ? `The temporary password works once. When you sign in with it, you'll create your own. If you don't use it within ${opts.tempDays} days, ask your account manager for a new one.`
    : `Use the password you already have. If you don't remember it, ask your account manager for a temporary one.`;
  return {
    to: opts.to,
    subject: `You've been added to ${opts.orgName}`,
    text: [
      by,
      "",
      `Sign in here: ${opts.signInUrl}`,
      `Your email: ${opts.to}`,
      ...(opts.tempPassword ? [`Your temporary password: ${opts.tempPassword}`] : []),
      "",
      after,
    ].join("\n"),
    html: `<p>${escapeHtml(by)}</p><p><a href="${escapeHtml(opts.signInUrl)}">Sign in</a></p><p>Your email: ${escapeHtml(opts.to)}${
      opts.tempPassword
        ? `<br>Your temporary password: <strong style="font-family:monospace;font-size:18px">${escapeHtml(opts.tempPassword)}</strong>`
        : ""
    }</p><p>${escapeHtml(after)}</p>`,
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
