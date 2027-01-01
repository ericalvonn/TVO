import type { Instrumentation } from "next";
import { REPORTING_OPTIONS } from "@pb/ui/reporting";
import * as Sentry from "@sentry/nextjs";

/** Errors while making pages on the server. Off unless SENTRY_DSN is set. */
export function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || !process.env.SENTRY_DSN) return;
  Sentry.init({
    ...REPORTING_OPTIONS,
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
    release: process.env.NEXT_PUBLIC_SENTRY_RELEASE,
    integrations: [Sentry.linkedErrorsIntegration()],
  });
}

export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (!process.env.SENTRY_DSN) return;
  // The route's pattern ("/w/[slug]/page"), never the address.
  Sentry.captureException(err, {
    tags: { app: "dashboard", method: request.method, route: context.routePath },
  });
  await Sentry.flush(2000);
};
