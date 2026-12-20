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
}

export interface EmailAttachment {
  filename: string;
  contentType: string;
  /** UTF-8 text content. */
  content: string;
}

export interface EmailProvider {
  readonly name: string;
  send(message: EmailMessage): Promise<{ id: string }>;
}

/** Keeps messages in memory. Used by tests and to read magic links in development. */
export class MemoryEmailProvider implements EmailProvider {
  readonly name = "memory";
  readonly outbox: (EmailMessage & { id: string; sentAt: Date })[] = [];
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
