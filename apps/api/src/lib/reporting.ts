import * as Sentry from "@sentry/node";
import { REPORTING_OPTIONS } from "@pb/ui/reporting";

export type Report = (
  err: unknown,
  tags?: { method?: string; route?: string; job?: string },
) => void;

type Options = NonNullable<Parameters<typeof Sentry.initWithoutDefaultIntegrations>[0]>;

/**
 * Sends unexpected errors to Sentry when SENTRY_DSN is set; otherwise does
 * nothing. What a report may hold is decided in @pb/ui's reporting.ts.
 */
export function startReporting(
  env: Record<string, string | undefined>,
  transport?: Options["transport"],
): Report {
  if (!env.SENTRY_DSN) return () => {};
  Sentry.initWithoutDefaultIntegrations({
    ...REPORTING_OPTIONS,
    dsn: env.SENTRY_DSN,
    environment: env.PB_ENVIRONMENT ?? env.RAILWAY_ENVIRONMENT_NAME ?? env.NODE_ENV,
    release: env.RAILWAY_GIT_COMMIT_SHA,
    initialScope: { tags: { app: "api" } },
    integrations: [
      Sentry.linkedErrorsIntegration(),
      Sentry.onUncaughtExceptionIntegration(),
      // "strict": report, then stop, as Node does by itself.
      Sentry.onUnhandledRejectionIntegration({ mode: "strict" }),
    ],
    ...(transport ? { transport } : {}),
  });
  return (err, tags) => {
    Sentry.captureException(err, { tags });
  };
}

/** Sends what's waiting before the process stops. */
export const finishReporting = () => Sentry.close(2000);
