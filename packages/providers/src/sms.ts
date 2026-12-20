export interface SmsMessage {
  to: string;
  body: string;
  /** Sending number or messaging service registered for the organization. */
  from: string;
  tags?: Record<string, string>;
}

export interface InboundSms {
  from: string;
  to: string;
  body: string;
  receivedAt: Date;
}

export interface SmsProvider {
  readonly name: string;
  send(message: SmsMessage): Promise<{ id: string }>;
  /** Verifies and parses an inbound webhook (replies, STOP/HELP). */
  parseInbound(rawBody: string, headers: Record<string, string>): Promise<InboundSms>;
}

export class MemorySmsProvider implements SmsProvider {
  readonly name = "memory";
  readonly outbox: (SmsMessage & { id: string })[] = [];
  private n = 0;
  async send(message: SmsMessage) {
    if (!/^\+[1-9]\d{6,14}$/.test(message.to))
      throw new Error("SMS recipient must be in E.164 format.");
    const id = `mem_sms_${++this.n}`;
    this.outbox.push({ ...message, id });
    return { id };
  }
  async parseInbound(rawBody: string) {
    const data = JSON.parse(rawBody) as { from: string; to: string; body: string };
    return { ...data, receivedAt: new Date() };
  }
}
