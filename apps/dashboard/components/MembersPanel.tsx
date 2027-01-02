"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Alert, Field, Select } from "./ui";
import { api, ApiFailure, ROLE_LABELS } from "@/lib/api";
import { useSession } from "@/lib/session";

interface Member {
  id: string;
  role: string;
  status: string;
  email: string;
  name: string;
  twoFactorEnabled: boolean;
}

/**
 * People in an organization. `assignable` lists the roles the viewer may give;
 * the database enforces the same rules, this only keeps the screen honest.
 */
export function MembersPanel({
  slug,
  heading = "People",
  assignable,
  onChange,
}: {
  /** Null when the page already says it. */
  heading?: string | null;
  slug: string;
  assignable: string[];
  onChange?: () => void;
}) {
  const { me } = useSession();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [form, setForm] = useState({
    email: "",
    name: "",
    role: assignable.includes("staff") ? "staff" : (assignable[0] ?? "member"),
  });
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);

  const load = useCallback(
    () => api<Member[]>(`/api/orgs/${slug}/members`).then(setMembers),
    [slug],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (fn: () => Promise<unknown>, success: string) => {
    setMessage(null);
    try {
      await fn();
      setMessage({ kind: "success", text: success });
      await load();
      onChange?.();
    } catch (e) {
      setMessage({
        kind: "error",
        text: e instanceof ApiFailure ? e.message : "Something went wrong.",
      });
    }
  };

  const invite = (e: FormEvent) => {
    e.preventDefault();
    void act(
      () => api(`/api/orgs/${slug}/members`, { body: form }),
      `Invitation sent to ${form.email}.`,
    ).then(() => setForm((f) => ({ ...f, email: "", name: "" })));
  };

  return (
    <section aria-label="People" className="pb-stack">
      {heading && <h2>{heading}</h2>}
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {members && (
        <table className="pb-table pb-table--stack">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Role</th>
              <th scope="col">Status</th>
              <th scope="col">
                <span className="pb-skip">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {members.map((m) => {
              const canEdit = assignable.includes(m.role);
              return (
                <tr key={m.id}>
                  <td data-label="Name">
                    <strong>{m.name || m.email}</strong>
                    <br />
                    <span className="pb-muted">{m.email}</span>
                  </td>
                  <td data-label="Role">
                    {canEdit ? (
                      <select
                        className="pb-select"
                        aria-label={`Role for ${m.name || m.email}`}
                        value={m.role}
                        onChange={(e) =>
                          void act(
                            () =>
                              api(`/api/orgs/${slug}/members/${m.id}`, {
                                method: "PATCH",
                                body: { role: e.target.value },
                              }),
                            "Role updated.",
                          )
                        }
                      >
                        {assignable.map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABELS[r]}
                          </option>
                        ))}
                      </select>
                    ) : (
                      ROLE_LABELS[m.role]
                    )}
                  </td>
                  <td data-label="Status">
                    {m.status === "invited" ? (
                      <span className="pb-badge pb-badge--warn">Invited</span>
                    ) : (
                      <span className="pb-badge">Active</span>
                    )}
                    {["owner", "manager"].includes(m.role) && !m.twoFactorEnabled && (
                      <span className="pb-muted" style={{ display: "block", fontSize: "0.8rem" }}>
                        Two-factor not set up yet
                      </span>
                    )}
                  </td>
                  <td>
                    {canEdit && m.email !== me.user.email && (
                      <button
                        type="button"
                        className="pb-button pb-button--quiet"
                        style={{ margin: "0 8px 8px 0" }}
                        onClick={() => {
                          if (
                            confirm(
                              `Email ${m.name || m.email} a temporary password? Their current password stops working and they're signed out everywhere.`,
                            )
                          )
                            void act(
                              () =>
                                api(`/api/orgs/${slug}/members/${m.id}/temp-password`, {
                                  body: {},
                                }),
                              `Temporary password sent to ${m.email}.`,
                            );
                        }}
                      >
                        Send a temporary password
                      </button>
                    )}
                    {canEdit && (
                      <button
                        type="button"
                        className="pb-button pb-button--danger"
                        onClick={() => {
                          if (
                            confirm(
                              `Remove ${m.name || m.email}? They will lose access straight away.`,
                            )
                          )
                            void act(
                              () => api(`/api/orgs/${slug}/members/${m.id}`, { method: "DELETE" }),
                              "Person removed.",
                            );
                        }}
                      >
                        Remove
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {assignable.length > 0 && (
        <form onSubmit={invite} className="pb-card pb-stack d-teal" noValidate>
          <h3>Invite someone</h3>
          <Field
            label="Email address"
            type="email"
            required
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
          />
          <Field
            label="Name"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
          <Select
            label="Role"
            value={form.role}
            onChange={(e) => setForm({ ...form, role: e.target.value })}
          >
            {assignable.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </Select>
          <button className="pb-button pb-button--accent" type="submit" disabled={!form.email}>
            Send the invitation
          </button>
        </form>
      )}
    </section>
  );
}
