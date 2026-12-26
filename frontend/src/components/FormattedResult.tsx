"use client";

export interface FormattedHighlight {
  label: string;
  value: number;
  display: string;
  source: string;
}

export interface FormattedSection {
  node_id: string;
  status: string;
  tool: string;
  key_points: { label: string; value: string }[];
  table: {
    columns: string[];
    rows: string[][];
    total_rows: number;
  } | null;
}

export interface FormattedReport {
  headline: string;
  summary: string;
  branch: string;
  highlights: FormattedHighlight[];
  sections: FormattedSection[];
  raw_keys: string[];
}

export function FormattedResult({ report }: { report: FormattedReport }) {
  return (
    <div className="fmt-report">
      <div className="fmt-head">
        <h3>{report.headline}</h3>
        <p className="note-line">{report.summary}</p>
      </div>

      {report.highlights.length > 0 ? (
        <div className="metrics-grid">
          {report.highlights.map((h, i) => (
            <div key={`${h.source}-${h.label}-${i}`} className="figure">
              <div className="label">{h.label}</div>
              <div className="value fmt-value">{h.display}</div>
              <div className="source">
                <span>Step {h.source}</span>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <div className="fmt-sections">
        {report.sections.map((sec) => {
          const bad = sec.status === "failed" || sec.status === "denied";
          return (
            <section key={sec.node_id} className="fmt-section">
              <header className="fmt-section-head">
                <b>{sec.node_id}</b>
                <span className="note-line">{sec.tool}</span>
                <span className={`tag ${bad ? "bad" : "ok"}`}>{sec.status}</span>
              </header>

              {sec.key_points.length > 0 ? (
                <dl className="fmt-kv">
                  {sec.key_points.map((kp, i) => (
                    <div key={`${kp.label}-${i}`} className="fmt-kv-row">
                      <dt>{kp.label}</dt>
                      <dd>{kp.value}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}

              {sec.table && sec.table.columns.length > 0 ? (
                <div className="fmt-table-wrap">
                  <table className="fmt-table">
                    <thead>
                      <tr>
                        {sec.table.columns.map((col) => (
                          <th key={col}>{col}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {sec.table.rows.map((row, rIdx) => (
                        <tr key={rIdx}>
                          {row.map((cell, cIdx) => (
                            <td key={cIdx}>{cell}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {sec.table.total_rows > sec.table.rows.length ? (
                    <p className="note-line">
                      Showing first {sec.table.rows.length} of {sec.table.total_rows} rows.
                    </p>
                  ) : null}
                </div>
              ) : null}
            </section>
          );
        })}
      </div>
    </div>
  );
}
