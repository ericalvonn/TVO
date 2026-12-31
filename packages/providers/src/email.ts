export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  from?: string;
  replyTo?: string;
  /** Provider-neutral tags, e.g. { kind: "magic_link", org: "<id>" }. */
  tags?: Record<string, string>;
  headers?: Record<string, string>;
  /** Small files sent with the message, such as a calendar invite (.ics). */
  attachments?: EmailAttachment[];
  /** The same key never sends twice (where the provider supports it), e.g. a campaign send id. */
  idempotencyKey?: string;
}

export interface EmailAttachment {
  filename: string;
  contentType: string;
  /** UTF-8 text content. */
  content: string;
}

export interface ReceivedEmail {
  id: string;
  from: string;
  to: string[];
  subject: string;
  text: string;
}

export interface EmailProvider {
  readonly name: string;
  send(message: EmailMessage): Promise<{ id: string }>;
  /** The full content of an inbound email the provider told us about by webhook. */
  fetchReceived?(id: string): Promise<ReceivedEmail | null>;
}

/** Keeps messages in memory. Used by tests and to read magic links in development. */
export class MemoryEmailProvider implements EmailProvider {
  readonly name = "memory";
  readonly outbox: (EmailMessage & { id: string; sentAt: Date })[] = [];
  readonly inbound = new Map<string, ReceivedEmail>();
  private n = 0;
  async send(message: EmailMessage) {
    const id = `mem_email_${++this.n}`;
    this.outbox.push({ ...message, id, sentAt: new Date() });
    return { id };
  }
  lastTo(to: string) {
    return [...this.outbox].reverse().find((m) => m.to.toLowerCase() === to.toLowerCase());
  }
  clear() {
    this.outbox.length = 0;
  }
  async fetchReceived(id: string) {
    return this.inbound.get(id) ?? null;
  }
}

/** Prints messages to the server log. Development only. */
export class ConsoleEmailProvider implements EmailProvider {
  readonly name = "console";
  private n = 0;
  constructor(private readonly log: (line: string) => void = console.log) {}
  async send(message: EmailMessage) {
    const id = `console_email_${++this.n}`;
    const files = message.attachments?.length
      ? `\nattachments: ${message.attachments.map((a) => a.filename).join(", ")}`
      : "";
    this.log(
      `\n[email ${id}] to=${message.to}\nsubject: ${message.subject}\n${message.text}${files}\n`,
    );
    return { id };
  }
}

/**
 * Staging only: sends to addresses on the allowed domains and drops the rest,
 * so fictional seed addresses never reach the real provider (bounces would hurt
 * the sending domain's reputation). A dropped message is logged without its
 * recipient or content.
 */
export class StagingEmailFilter implements EmailProvider {
  readonly name: string;
  private n = 0;
  private readonly domains: string[];
  constructor(
    private readonly inner: EmailProvider,
    domains: string[],
    private readonly log: (line: string) => void = console.log,
  ) {
    this.name = inner.name;
    this.domains = domains.map((d) => d.trim().toLowerCase().replace(/^@/, "")).filter(Boolean);
    if (!this.domains.length)
      throw new Error("The staging email filter needs at least one domain.");
    if (inner.fetchReceived) this.fetchReceived = (id) => inner.fetchReceived!(id);
  }
  fetchReceived?: (id: string) => Promise<ReceivedEmail | null>;
  allows(address: string): boolean {
    const m = /<([^>]+)>\s*$/.exec(address);
    const bare = (m ? m[1]! : address).trim().toLowerCase();
    const at = bare.lastIndexOf("@");
    return at > 0 && this.domains.includes(bare.slice(at + 1));
  }
  async send(message: EmailMessage) {
    if (this.allows(message.to)) return this.inner.send(message);
    const id = `staging_dropped_${++this.n}`;
    this.log(
      `[staging] email not sent (${id}): recipient isn't on ${this.domains.join(", ")}${
        message.tags?.kind ? `, kind=${message.tags.kind}` : ""
      }`,
    );
    return { id };
  }
}
