"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useState } from "react";
import { FilePick } from "@/components/FilePick";
import {
  Alert,
  Field,
  Messages,
  PageHead,
  TextArea,
  formatDate,
  useAction,
  useApi,
} from "@/components/ui";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { ApiFailure, api } from "@/lib/api";
import { EMPTY, fileSize, openFile, type Brief, type SentFile } from "@/lib/newsletters";
import { upload } from "@/lib/upload";

interface Detail {
  id: string;
  issue: string;
  status: "writing" | "requested" | "ready";
  brief: Partial<Brief>;
  sentInAt: string | null;
  canChange: boolean;
  files: SentFile[];
}

const row = <T,>(list: T[], i: number, part: Partial<T>) =>
  list.map((x, j) => (i === j ? { ...x, ...part } : x));

function NewsletterForm({ d, reload }: { d: Detail; reload: () => Promise<void> }) {
  const ws = useWs();
  const router = useRouter();
  const path = `/api/ws/${ws.slug}/newsletters/${d.id}`;
  const [issue, setIssue] = useState(d.issue);
  const [b, setB] = useState<Brief>({
    ...EMPTY,
    numbers: [{ number: "", what: "" }],
    stories: [{ headline: "", words: "", link: "" }],
    ...d.brief,
  });
  const act = useAction();
  const files = useAction();
  const up = (p: Partial<Brief>) => setB({ ...b, ...p });
  const text = (k: keyof Brief) => ({
    value: b[k] as string,
    onChange: (e: { target: { value: string } }) => up({ [k]: e.target.value }),
  });
  const save = () =>
    api(path, {
      method: "PUT",
      body: {
        issue,
        brief: {
          ...b,
          numbers: b.numbers.filter((n) => n.number.trim() || n.what.trim()),
          stories: b.stories.filter((s) => s.headline.trim() || s.words.trim() || s.link.trim()),
        },
      },
    });
  const add = (list: File[]) =>
    void files.run(async () => {
      const bad: string[] = [];
      for (const f of list) {
        try {
          await upload(`${path}/files?${new URLSearchParams({ name: f.name })}`, f);
        } catch (e) {
          bad.push(`${f.name}: ${e instanceof Error ? e.message : "didn't upload."}`);
        }
      }
      await reload();
      if (bad.length) throw new ApiFailure(0, "error", bad.join(" "));
      return list.length === 1 ? "File added." : `${list.length} files added.`;
    });
  const sent = d.status !== "writing";
  return (
    <div className="pb-stack">
      <p style={{ margin: 0 }}>
        <Link href={`${ws.base}/campaigns`}>← Email</Link>
      </p>
      <PageHead title={`${d.issue} newsletter`}>
        {d.canChange
          ? "Fill in what you have. Skip anything that doesn't fit this issue."
          : "Your newsletter is designed, so this is here to look back on."}
      </PageHead>
      {sent && d.canChange && d.sentInAt && (
        <Alert kind="success">
          You sent this to us {formatDate(d.sentInAt)}. You can still change it: save, and
          we&apos;ll see the latest.
        </Alert>
      )}
      <div className="d-cols">
        <form
          className="pb-stack d-wide"
          aria-label="Newsletter information"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void act.run(save, "Saved.");
          }}
        >
          <fieldset className="d-group pb-stack" disabled={!d.canChange}>
            <section className="pb-card pb-stack" aria-labelledby="n1">
              <h2 id="n1" style={{ margin: 0 }}>
                1. The big picture
              </h2>
              <div className="pb-grid">
                <Field
                  label="Which issue"
                  maxLength={120}
                  value={issue}
                  onChange={(e) => setIssue(e.target.value)}
                />
                <Field label="Send it by" type="date" {...text("sendBy")} />
              </div>
              <Field label="Main headline" maxLength={200} {...text("title")} />
              <TextArea
                label="Opening message"
                hint="A few sentences from you."
                rows={4}
                maxLength={3000}
                {...text("opening")}
              />
            </section>
            <section className="pb-card pb-stack" aria-labelledby="n2">
              <h2 id="n2" style={{ margin: 0 }}>
                2. Numbers worth showing
              </h2>
              {b.numbers.map((n, i) => (
                <div key={i} className="pb-grid">
                  <Field
                    label={`Number ${i + 1}`}
                    placeholder="312"
                    maxLength={40}
                    value={n.number}
                    onChange={(e) => up({ numbers: row(b.numbers, i, { number: e.target.value }) })}
                  />
                  <Field
                    label={`What number ${i + 1} counts`}
                    placeholder="families helped"
                    maxLength={120}
                    value={n.what}
                    onChange={(e) => up({ numbers: row(b.numbers, i, { what: e.target.value }) })}
                  />
                </div>
              ))}
              {b.numbers.length < 12 && (
                <div>
                  <button
                    type="button"
                    className="pb-button pb-button--quiet"
                    onClick={() => up({ numbers: [...b.numbers, { number: "", what: "" }] })}
                  >
                    Add a number
                  </button>
                </div>
              )}
            </section>
            <section className="pb-card pb-stack" aria-labelledby="n3">
              <h2 id="n3" style={{ margin: 0 }}>
                3. Stories
              </h2>
              {b.stories.map((s, i) => (
                <div key={i} className="pb-stack">
                  <Field
                    label={`Story ${i + 1} headline`}
                    maxLength={200}
                    value={s.headline}
                    onChange={(e) =>
                      up({ stories: row(b.stories, i, { headline: e.target.value }) })
                    }
                  />
                  <TextArea
                    label={`Story ${i + 1} words`}
                    rows={5}
                    maxLength={6000}
                    value={s.words}
                    onChange={(e) => up({ stories: row(b.stories, i, { words: e.target.value }) })}
                  />
                  <Field
                    label={`Story ${i + 1} link (optional)`}
                    type="url"
                    placeholder="https://"
                    maxLength={500}
                    value={s.link}
                    onChange={(e) => up({ stories: row(b.stories, i, { link: e.target.value }) })}
                  />
                </div>
              ))}
              {b.stories.length < 10 && (
                <div>
                  <button
                    type="button"
                    className="pb-button pb-button--quiet"
                    onClick={() =>
                      up({ stories: [...b.stories, { headline: "", words: "", link: "" }] })
                    }
                  >
                    Add a story
                  </button>
                </div>
              )}
            </section>
            <section className="pb-card pb-stack" aria-labelledby="n4">
              <h2 id="n4" style={{ margin: 0 }}>
                4. Short news and dates
              </h2>
              <TextArea
                label="Short news"
                hint="One on each line."
                rows={4}
                maxLength={4000}
                {...text("news")}
              />
              <TextArea
                label="Dates to remember"
                hint="One on each line, with the time and place."
                rows={4}
                maxLength={4000}
                {...text("dates")}
              />
            </section>
            <section className="pb-card pb-stack" aria-labelledby="n5">
              <h2 id="n5" style={{ margin: 0 }}>
                5. What should people do?
              </h2>
              <div className="pb-grid">
                <Field
                  label="Button words"
                  placeholder="Save your seat"
                  maxLength={80}
                  {...text("button")}
                />
                <Field
                  label="Where the button goes"
                  type="url"
                  placeholder="https://"
                  maxLength={500}
                  {...text("buttonLink")}
                />
              </div>
              <Field
                label="Video link (optional)"
                type="url"
                placeholder="https://"
                maxLength={500}
                {...text("video")}
              />
              <TextArea
                label="Your branding"
                hint="Colors, fonts, or anything we should match. We'll remember it for next time."
                rows={3}
                maxLength={2000}
                {...text("brand")}
              />
            </section>
          </fieldset>
          <Messages error={act.error} done={act.done} />
          {d.canChange && (
            <div className="pb-row">
              {!sent && (
                <button
                  type="button"
                  className="pb-button pb-button--accent"
                  disabled={act.busy}
                  onClick={() =>
                    void act.run(async () => {
                      await save();
                      await api(`${path}/send-in`, { body: {} });
                      await reload();
                      window.scrollTo({ top: 0 });
                      return "Sent. We'll design it and bring it back here for your approval.";
                    })
                  }
                >
                  Send it to Proof &amp; Batter
                </button>
              )}
              <button
                type="submit"
                className={`pb-button${sent ? "" : " pb-button--quiet"}`}
                disabled={act.busy}
              >
                {sent ? "Save changes" : "Save and finish later"}
              </button>
              {!sent && (
                <button
                  type="button"
                  className="pb-button pb-button--danger"
                  disabled={act.busy}
                  onClick={() =>
                    window.confirm(
                      `Throw away "${d.issue}" and its files? This can't be undone.`,
                    ) &&
                    void act.run(async () => {
                      await api(path, { method: "DELETE" });
                      router.push(`${ws.base}/campaigns`);
                    })
                  }
                >
                  Throw it away
                </button>
              )}
            </div>
          )}
        </form>
        <div className="d-narrow pb-stack">
          <section className="pb-card pb-stack" aria-labelledby="nf">
            <h2 id="nf" style={{ margin: 0 }}>
              Photos and files
            </h2>
            <p style={{ margin: 0 }}>
              Add your logo and photos. Have it written already? Add the document and skip the form.
            </p>
            {d.canChange && (
              <FilePick
                label="Choose files"
                hint="Or drop them here. Up to 10 MB each."
                multiple
                busy={files.busy}
                onFiles={add}
              />
            )}
            <Messages error={files.error} done={files.done} />
            {d.files.length > 0 && (
              <ul className="pb-list">
                {d.files.map((f) => (
                  <li key={f.id}>
                    <span style={{ overflowWrap: "anywhere" }}>{f.name}</span>{" "}
                    <span className="pb-muted">{fileSize(f.bytes)}</span>
                    <div className="pb-row">
                      <button
                        type="button"
                        className="pb-textbutton"
                        onClick={() => void files.run(() => openFile(`${path}/files/${f.id}`))}
                      >
                        Open<span className="pb-sr"> {f.name}</span>
                      </button>
                      {d.canChange && (
                        <button
                          type="button"
                          className="pb-textbutton"
                          disabled={files.busy}
                          onClick={() =>
                            window.confirm(`Remove ${f.name}?`) &&
                            void files.run(async () => {
                              await api(`${path}/files/${f.id}`, { method: "DELETE" });
                              await reload();
                            })
                          }
                        >
                          Remove<span className="pb-sr"> {f.name}</span>
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function NewsletterPage({ id }: { id: string }) {
  const ws = useWs();
  const { data, error, reload } = useApi<Detail>(`/api/ws/${ws.slug}/newsletters/${id}`);
  if (error) return <Alert kind="error">{error.message}</Alert>;
  if (!data) return <p role="status">Loading…</p>;
  return <NewsletterForm key={data.id} d={data} reload={reload} />;
}

export default function Page({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <NewsletterPage id={id} />
    </WorkspacePage>
  );
}
