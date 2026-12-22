import { z } from "zod";
import { isModuleKey } from "@pb/db";

export const slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lowercase letters, numbers and single dashes.")
  .min(2)
  .max(63);

export const email = z
  .string()
  .trim()
  .toLowerCase()
  .email("That email address doesn't look right.")
  .max(254);
export const role = z.enum(["owner", "manager", "staff", "volunteer", "member"]);
export const orgType = z.enum(["nonprofit", "business"]);
export const timezone = z.string().refine((tz) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, "Unknown time zone.");

export const labels = z
  .object({
    contact: z.string().trim().min(1).max(40),
    contacts: z.string().trim().min(1).max(40),
    item: z.string().trim().min(1).max(40),
    items: z.string().trim().min(1).max(40),
  })
  .partial()
  .strict();

export const moduleOverrides = z
  .record(z.string(), z.boolean())
  .refine((o) => Object.keys(o).every(isModuleKey), "Unknown module.");
export const limitOverrides = z.record(
  z.string().regex(/^[a-z_]+$/),
  z.number().int().min(0).max(100_000),
);
export const branding = z.record(z.string(), z.string().max(300));
export const reason = z
  .string()
  .trim()
  .min(10, "Please give a reason of at least 10 characters.")
  .max(1000);
