"use client";

export class ApiFailure extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public issues?: { path: string; message: string }[],
  ) {
    super(message);
  }
}

/** Calls the API on this origin. Errors carry the plain-language message the API sends. */
export async function api<T = unknown>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: init.body === undefined ? undefined : { "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    credentials: "same-origin",
  });
  const data = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  if (!res.ok) {
    throw new ApiFailure(
      res.status,
      data?.error ?? "error",
      data?.message ?? "Something went wrong. Please try again.",
      data?.issues,
    );
  }
  return data as T;
}

export interface Me {
  user: { id: string; email: string; name: string; isStudioAdmin: boolean };
  twoFactor: { required: boolean; enrolled: boolean; verified: boolean };
  /** Still on the temporary password from their invitation. */
  mustCreatePassword: boolean;
  memberships: { slug: string; name: string; type: string; role: string; status: string }[];
}

export const ROLE_LABELS: Record<string, string> = {
  owner: "Owner",
  manager: "Manager",
  staff: "Staff",
  volunteer: "Volunteer",
  member: "Member or customer",
};
