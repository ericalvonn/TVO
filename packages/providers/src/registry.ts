import { ConsoleEmailProvider, MemoryEmailProvider, type EmailProvider } from "./email.js";
import { MemorySmsProvider, type SmsProvider } from "./sms.js";
import { MemoryPaymentsProvider, type PaymentsProvider } from "./payments.js";
import { MemoryStorageProvider, type StorageProvider } from "./storage.js";
import { MemoryCalendarProvider, type CalendarProvider } from "./calendar.js";

export interface Providers {
  email: EmailProvider;
  sms: SmsProvider;
  payments: PaymentsProvider;
  storage: StorageProvider;
  calendar: CalendarProvider;
}

/**
 * Picks adapters from the environment. No real provider is chosen yet, so in
 * production this refuses to start rather than silently using a fake.
 */
export function createProviders(env: Record<string, string | undefined> = process.env): Providers {
  const kind = env.EMAIL_PROVIDER ?? (env.NODE_ENV === "test" ? "memory" : "console");
  if (env.NODE_ENV === "production" && (kind === "memory" || kind === "console")) {
    throw new Error(
      "No production email provider is configured. Set EMAIL_PROVIDER once one is chosen.",
    );
  }
  const email =
    kind === "memory"
      ? new MemoryEmailProvider()
      : kind === "console"
        ? new ConsoleEmailProvider()
        : unknown("EMAIL_PROVIDER", kind);
  return {
    email,
    sms: new MemorySmsProvider(),
    payments: new MemoryPaymentsProvider(),
    storage: new MemoryStorageProvider(env.STORAGE_SIGNING_SECRET),
    calendar: new MemoryCalendarProvider(),
  };
}

function unknown(name: string, value: string): never {
  throw new Error(`Unknown ${name}: ${value}`);
}
