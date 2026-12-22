"use client";

export interface Report {
  month: string;
  title: string;
  headline: string;
  complete: boolean;
  sections: { key: string; heading: string; lines: string[] }[];
}

/** The owner's monthly report: a headline, then short sentences by topic. */
export function ReportView({ report, level = 2 }: { report: Report; level?: 2 | 3 }) {
  const H = level === 2 ? "h2" : "h3";
  const S = level === 2 ? "h3" : "h4";
  return (
    <article className="pb-card pb-stack" aria-labelledby={`report-${report.month}`}>
      <H id={`report-${report.month}`} style={{ margin: 0 }}>
        {report.title}
        {!report.complete && <span className="pb-muted"> (so far)</span>}
      </H>
      <p style={{ margin: 0, fontSize: "1.125rem" }}>{report.headline}</p>
      {report.sections.map((s) => (
        <section key={s.key} className="pb-stack" style={{ gap: 4 }}>
          <S style={{ margin: 0 }}>{s.heading}</S>
          {s.lines.map((l) => (
            <p key={l} style={{ margin: 0 }}>
              {l}
            </p>
          ))}
        </section>
      ))}
    </article>
  );
}
