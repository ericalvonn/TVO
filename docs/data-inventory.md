# Data inventory: an outline for Proof & Batter's attorney

**This is not a privacy policy, terms of use, or legal advice.** It's a factual list of what the platform collects, where it's kept, who handles it and for how long, so an attorney can write the privacy policy and terms and the client agreement. Nothing here is shown to users. When the platform changes, update this file in the same change.

## Who is who

- **Proof & Batter** runs the platform and has a contract with each client organization.
- **Client organizations** (nonprofits and businesses) put their own customers', members' and donors' records into it. For those records, the client decides what's collected and why; Proof & Batter processes them for the client. The client agreement should say so, and say who owns the data (the document's rule: "data ownership follows the client agreement").
- **People in a client's records**: members, customers, donors, volunteers, parents and guardians, and children registered by a guardian. Children never get accounts.

Each client can have its own privacy policy, linked under its widgets and portal (Studio → organization → "Their privacy policy"). Proof & Batter's own policy and terms are linked in every app's footer (`PRIVACY_URL`, `TERMS_URL`).

## What's collected

| What                                                                                                                   | From whom                                  | Why                                              |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------ |
| Name, email, sign-in history, a hashed password, two-factor setup (an encrypted secret and hashed recovery codes)      | People who sign in                         | Accounts and security                            |
| IP address and browser, on sign-in, on sensitive views and changes, on form and booking submissions                    | Everyone who uses the apps or widgets      | Security, abuse limits, the audit log            |
| Contacts: name, email, phone, address, tags, custom fields the client defines, relationships (e.g. guardian and child) | Client staff, forms, imports, bookings     | The client's CRM                                 |
| Case and request notes, some marked sensitive (internal-only by default)                                               | Client staff                               | The client's services                            |
| Form answers, appointment details, event registrations, check-ins                                                      | The public, through widgets and the portal | Requests, bookings and events                    |
| Children's names and details needed for an event (e.g. age group, permissions)                                         | A parent or guardian                       | Youth programs                                   |
| Email and text consent: what the person agreed to, the exact wording, when, how, and from which address or number      | The person                                 | Proving consent; honoring unsubscribe and STOP   |
| Emails and texts sent and received, with delivery status                                                               | Client staff, the people they write to     | Messaging, reminders, campaigns                  |
| Calendar busy times (not event details), and encrypted calendar access tokens                                          | Client staff who connect a calendar        | Showing open times                               |
| Invoices, estimates, payments and gifts: amounts, dates, status, receipt numbers. **No card or bank numbers.**         | Client staff, customers, donors            | Billing and receipts                             |
| Proof Room: documents, outcomes, testimonials, business credit details (DUNS number, vendor accounts' payment history) | Client staff                               | Grant and contract applications; business credit |
| Diagnostic answers and lead details                                                                                    | Prospective clients                        | Proof & Batter's sales                           |
| Orders from Proof & Batter: what they asked for, artwork, price and status                                             | Owners and managers                        | Making and billing the order                     |
| Calendar entries a team adds: a title, day, time and note                                                              | Client staff                               | The team's calendar                              |
| Expenses and receipts: what, amount, date, type, and the receipt's picture or PDF; money received elsewhere            | Owners and managers                        | Their records and tax folder                     |
| Tax planning: the rates an owner sets, and money set aside or paid. No tax returns or tax ID numbers.                  | Owners and managers                        | Planning for taxes                               |
| Website words and photos they publish, each change, and who made it                                                    | Owners, managers and staff                 | Changing their website                           |
| Newsletter information: words, numbers, photos and files; the finished design                                          | Owners and managers                        | Making their newsletter                          |
| Monthly report counts (no names or message content)                                                                    | Derived                                    | Owner reports                                    |
| Monitoring: worker names, webhook sources, route names, error counts                                                   | The platform                               | Keeping it running; no client records            |

**Never collected, by design:** Social Security numbers, tax returns, bank account or card numbers. There are no fields for them, and every place people type refuses text that looks like one (Social Security patterns, 9-digit routing-style numbers and card numbers) and says why. Bank account numbers of other lengths can't be told apart from ordinary numbers, so staff training still matters. Tax documents stay in the client's tax software.

## Where it's kept

| Store                                              | What                                             | Location                                           |
| -------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------- |
| Railway Postgres                                   | Everything except uploaded files                 | Railway's region (set when the project is created) |
| S3-compatible bucket (Cloudflare R2, AWS S3 or B2) | Uploaded files, under each organization's folder | The bucket's region                                |
| Railway backups                                    | Copies of the database                           | Railway                                            |

Calendar tokens and two-factor secrets are encrypted in the database (AES-256-GCM) with keys kept only in Railway variables.

## Who processes it (subprocessors)

| Service                         | What it sees                                                                                                                                                    | When                                                     |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Railway                         | Everything in the database (hosting)                                                                                                                            | Always                                                   |
| The storage provider (R2/S3/B2) | Uploaded files                                                                                                                                                  | Always                                                   |
| Resend (email)                  | Recipient addresses and email content                                                                                                                           | Each email sent or received                              |
| Sentry (error tracking)         | Error type, the message with personal details removed, code locations, the page or route pattern. No names, emails, addresses, IP addresses, cookies or content | Each unexpected error, when `SENTRY_DSN` is set          |
| Twilio (texting)                | Phone numbers and text content                                                                                                                                  | Each text, for clients who text                          |
| Stripe                          | Payer name and email, amount; Stripe collects card details itself                                                                                               | Each payment                                             |
| Google and Microsoft calendars  | Appointment times and titles written to a connected calendar                                                                                                    | Clients who connect one                                  |
| Anthropic (Claude)              | Diagnostic answers and Operating Profile (roadmap drafts); Proof Room evidence text (answer drafts)                                                             | When drafting is used                                    |
| Anthropic (Claude), receipts    | The receipt's picture or PDF                                                                                                                                    | Only when `RECEIPT_READER=claude` is set. Off by default |
| The uptime checker              | Only whether the health check answers                                                                                                                           | Every few minutes                                        |

## How long it's kept

| What                      | How long                                                                                                                                                  |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A client's records        | While they're a client; on leaving, a full export, then deletion as the client agreement says. **The deletion schedule is a decision for the agreement.** |
| Audit log                 | As long as the organization's records (it can't be edited or deleted in the app)                                                                          |
| Consent records           | As long as the contact, so consent can be proven                                                                                                          |
| Completed background jobs | 30 days                                                                                                                                                   |
| Monitoring events         | 90 days                                                                                                                                                   |
| Form rate-limit counters  | 1 day                                                                                                                                                     |
| Sign-in sessions          | Until sign-out or expiry                                                                                                                                  |
| Backups                   | As set in Railway (at least 7 days)                                                                                                                       |

## People's choices

- Unsubscribe from email (every campaign email has a link) and STOP for texts; both are honored at once and recorded.
- A full export of an organization's records, for the owner (`Settings → Export`).
- Corrections and deletion of a person's record: client staff can edit and archive contacts. **A self-service "delete my data" request flow is not built**; the attorney should say whether the policy needs one and how requests reach the client.

## Questions for the attorney

1. Privacy policy and terms of use for Proof & Batter's apps (to host at `PRIVACY_URL` and `TERMS_URL`).
2. The client agreement: data ownership, Proof & Batter as processor for client records, the subprocessor list above, breach notice, deletion after a client leaves.
3. Children: guardians register minors; children have no accounts and are never emailed or texted. Is anything more needed (e.g. COPPA, which applies to online services directed at children under 13)?
4. Texting consent wording (shown with every opt-in) and the HELP and STOP replies.
5. Whether clients need their own privacy policy before their widgets go live, and what it must say about Proof & Batter.
