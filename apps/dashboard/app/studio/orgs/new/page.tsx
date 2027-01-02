"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Shell } from "@/components/Shell";
import { Alert, Checkbox, Field, Select } from "@/components/ui";
import { api, ApiFailure } from "@/lib/api";
import { SessionGate } from "@/lib/session";

interface Plan {
  code: string;
  name: string;
  monthly_price_cents: number;
  price_is_minimum: boolean;
  price_is_quote: boolean;
}

const toSlug = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);

function NewOrg() {
  const router = useRouter();
  const [plans, setPlans] = useState<Plan[]>([]);
  const [form, setForm] = useState({
    name: "",
    slug: "",
    type: "nonprofit",
    planCode: "foundation",
    timezone: "America/Chicago",
    ownerEmail: "",
    ownerName: "",
  });
  const [slugTouched, setSlugTouched] = useState(false);
  const [error, setError] = useState<ApiFailure | null>(null);
  const [cleared, setCleared] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Plan[]>("/api/studio/plans").then(setPlans);
  }, []);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/studio/orgs", {
        body: {
          name: form.name,
          slug: form.slug,
          type: form.type,
          planCode: form.planCode || null,
          timezone: form.timezone,
          owner: form.ownerEmail ? { email: form.ownerEmail, name: form.ownerName } : undefined,
        },
      });
      router.push(`/studio/orgs/${form.slug}`);
    } catch (err) {
      setError(
        err instanceof ApiFailure ? err : new ApiFailure(500, "error", "Something went wrong."),
      );
      setBusy(false);
    }
  }

  const issue = (path: string) =>
    error?.issues?.find((i) => i.path === path || i.path.startsWith(`${path}.`))?.message;

  return (
    <Shell>
      <p className="pb-eyebrow">Studio</p>
      <h1>Add an organization</h1>
      <form onSubmit={submit} className="pb-stack" style={{ maxWidth: 560 }} noValidate>
        {error && (
          <Alert kind="error">
            {error.code === "already_exists"
              ? "That web address is already taken. Try another."
              : error.message}
          </Alert>
        )}
        <Field
          label="Organization name"
          required
          value={form.name}
          error={issue("name")}
          onChange={(e) => {
            set("name")(e);
            if (!slugTouched) setForm((f) => ({ ...f, slug: toSlug(e.target.value) }));
          }}
        />
        <Field
          label="Short web name"
          hint="Used in portal links, like portal…/northside-neighbors"
          required
          value={form.slug}
          error={issue("slug")}
          onChange={(e) => {
            setSlugTouched(true);
            set("slug")(e);
          }}
        />
        <Select label="Type" value={form.type} onChange={set("type")}>
          <option value="nonprofit">Nonprofit</option>
          <option value="business">Business</option>
        </Select>
        <Select
          label="Plan"
          hint="Switches modules on automatically. You can adjust them after."
          value={form.planCode}
          onChange={set("planCode")}
        >
          <option value="">No plan yet</option>
          {plans.map((p) => (
            <option key={p.code} value={p.code}>
              {p.name} —{" "}
              {p.price_is_quote
                ? "custom quote"
                : `${p.price_is_minimum ? "from " : ""}$${(p.monthly_price_cents / 100).toLocaleString("en-US")}/mo`}
            </option>
          ))}
        </Select>
        <Field
          label="Time zone"
          value={form.timezone}
          onChange={set("timezone")}
          error={issue("timezone")}
        />
        <fieldset className="pb-card pb-stack" style={{ border: "1px solid var(--pb-line)" }}>
          <legend style={{ fontWeight: 700, padding: "0 6px" }}>Owner (optional)</legend>
          <Field
            label="Owner's email"
            type="email"
            value={form.ownerEmail}
            onChange={set("ownerEmail")}
            error={issue("owner.email")}
          />
          <Field label="Owner's name" value={form.ownerName} onChange={set("ownerName")} />
          <p className="pb-hint" style={{ margin: 0 }}>
            We&apos;ll email them a temporary password. They create their own when they first sign
            in.
          </p>
        </fieldset>
        <Checkbox
          label="This client is approved and has paid"
          checked={cleared}
          onChange={(e) => setCleared(e.target.checked)}
        />
        <button
          className="pb-button pb-button--accent"
          type="submit"
          disabled={busy || !form.name || !form.slug || !cleared}
        >
          {busy ? "Creating…" : "Create the organization"}
        </button>
      </form>
    </Shell>
  );
}

export default function Page() {
  return (
    <SessionGate>
      <NewOrg />
    </SessionGate>
  );
}
