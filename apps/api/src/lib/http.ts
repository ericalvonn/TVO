import type { FastifyReply, FastifyRequest } from "fastify";
import { ZodError } from "zod";
import { toRuleError } from "@pb/db";
import { TwoFactorError } from "../auth/two-factor.js";

/** An error the API means to send, with a stable code the UI turns into plain words. */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

const MESSAGES: Record<string, string> = {
  not_signed_in: "Please sign in.",
  two_factor_required: "Enter the code from your authenticator app to continue.",
  two_factor_setup_required: "Set up two-factor sign-in to continue.",
  not_allowed: "You don't have access to do that.",
  not_found: "We couldn't find that.",
  already_member: "That person is already part of this organization.",
  last_owner: "Every organization needs at least one owner. Add another owner first.",
  reason_required: "Please give a reason of at least 10 characters.",
  invalid_email: "That email address doesn't look right.",
  invalid_code: "That code didn't work. Check your authenticator app and try again.",
  locked: "Too many tries. Please wait 15 minutes and try again.",
  already_enrolled: "Two-factor sign-in is already set up.",
  not_enrolled: "Two-factor sign-in isn't set up yet.",
  invalid_input: "Some details need fixing.",
  already_exists: "That already exists.",
  org_context_mismatch: "You don't have access to do that.",
  user_disabled: "That account is turned off.",
};

export function errorHandler(err: unknown, req: FastifyRequest, reply: FastifyReply) {
  if (err instanceof ApiError) {
    const issues = (err as ApiError & { issues?: unknown }).issues;
    if (issues)
      return reply
        .status(err.status)
        .send({ error: err.code, message: MESSAGES[err.code] ?? err.message, issues });
    return send(reply, err.status, err.code);
  }
  if (err instanceof TwoFactorError) return send(reply, err.status, err.code);
  if (err instanceof ZodError) {
    return reply.status(422).send({
      error: "invalid_input",
      message: MESSAGES.invalid_input,
      issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  const rule = toRuleError(err);
  if (rule) return send(reply, rule.status, rule.message);
  const status = (err as { statusCode?: number }).statusCode;
  if (status && status >= 400 && status < 500)
    return reply
      .status(status)
      .send({ error: "bad_request", message: "That request couldn't be read." });
  req.log.error(err);
  return reply.status(500).send({
    error: "server_error",
    message: "Something went wrong on our side. Please try again.",
  });
}

function send(reply: FastifyReply, status: number, code: string) {
  return reply
    .status(status)
    .send({ error: code, message: MESSAGES[code] ?? "Something went wrong." });
}
