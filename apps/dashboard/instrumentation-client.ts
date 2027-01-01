import { REPORTING_OPTIONS, scrubPath, scrubReport } from "@pb/ui/reporting";
import * as Sentry from "@sentry/nextjs";

// Errors in people's browsers. Off unless SENTRY_DSN was set when this was built.
if (process.env.NEXT_PUBLIC_SENTRY_DSN)
  Sentry.init({
    ...REPORTING_OPTIONS,
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
    release: process.env.NEXT_PUBLIC_SENTRY_RELEASE,
    integrations: [
      Sentry.globalHandlersIntegration(),
      Sentry.linkedErrorsIntegration(),
      Sentry.dedupeIntegration(),
    ],
    beforeSend: (event) =>
      scrubReport({
        ...event,
        tags: { app: "dashboard", route: scrubPath(window.location.pathname) },
      }),
  });
