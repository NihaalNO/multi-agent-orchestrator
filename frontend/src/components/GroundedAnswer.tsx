"use client";

import { useRef, type ReactNode } from "react";
import { humanize, plural, safeUrl } from "@/lib/format";
import type { GroundedAnswerData } from "@/lib/types";

interface GroundedAnswerProps {
  answer: GroundedAnswerData;
  requestId: string;
}

const CLAIM_STATUS: Record<string, [string, string, string]> = {
  supported: ["ok", "✓ checked", "Every number matches the evidence it cites."],
  unverified: ["warn", "! unverified", "Code could not confirm this against the cited evidence."],
  uncited: ["bad", "✗ no evidence", "This statement cites no existing evidence."],
};

export function GroundedAnswer({ answer, requestId }: GroundedAnswerProps) {
  const anchor = `ev-${requestId}`;
  const evidenceDetailsRef = useRef<HTMLDetailsElement>(null);

  function showEvidence(id: string) {
    if (evidenceDetailsRef.current) evidenceDetailsRef.current.open = true;
    const item = document.getElementById(`${anchor}-${id}`);
    if (!item) return;
    item.scrollIntoView({ block: "center", behavior: "smooth" });
    item.classList.add("flash");
    setTimeout(() => item.classList.remove("flash"), 1600);
  }

  function renderCitedText(text: string): ReactNode[] {
    const nodes: ReactNode[] = [];
    let last = 0;
    for (const m of text.matchAll(/\[(E\d+)(\?)?\]/g)) {
      const idx = m.index ?? 0;
      if (idx > last) nodes.push(text.slice(last, idx));
      if (m[2]) {
        nodes.push(
          <span key={`${idx}-bad`} className="cite bad" title="This citation points to no evidence">
            {m[1]}?
          </span>
        );
      } else {
        nodes.push(
          <a
            key={`${idx}-${m[1]}`}
            className="cite"
            href={`#${anchor}-${m[1]}`}
            aria-label={`Evidence ${m[1]}`}
            onClick={(ev) => {
              ev.preventDefault();
              showEvidence(m[1]);
            }}
          >
            {m[1]}
          </a>
        );
      }
      last = idx + m[0].length;
    }
    if (last < text.length) nodes.push(text.slice(last));
    return nodes;
  }

  const claims = answer.claims ?? [];
  const okCount = claims.filter((c) => c.status === "supported").length;
  const allOk = okCount === claims.length && answer.cites_inline !== false;
  const evidence = answer.evidence ?? [];

  return (
    <>
      <p className="answer-text">{renderCitedText(answer.text)}</p>

      <div className={`verify${allOk ? "" : " warn"}`}>
        <span>
          {allOk
            ? `✓ ${okCount} of ${plural(claims.length, "claim")} checked against the evidence`
            : `${okCount} of ${plural(claims.length, "claim")} confirmed; the rest are marked below`}
        </span>
        {answer.model ? (
          <span className="by">Written by {answer.model}, checked by code</span>
        ) : null}
      </div>

      {answer.cites_inline === false ? (
        <p className="note-line">
          The answer text cites no evidence inline; each claim&apos;s sources are listed below.
        </p>
      ) : null}

      {answer.gaps?.length ? (
        <div className="callout">
          <strong>Not answered by the evidence</strong>
          <ul>
            {answer.gaps.map((g, i) => (
              <li key={i}>{g}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <details className="block" open={!allOk}>
        <summary>
          How this answer is supported{" "}
          <span className="count">· {plural(claims.length, "claim")}</span>
        </summary>
        <ul className="claims">
          {claims.map((c, i) => {
            const [tone, label, help] = CLAIM_STATUS[c.status] ?? CLAIM_STATUS.uncited;
            return (
              <li key={i}>
                <span className={`tag ${tone}`} title={help}>
                  {label}
                </span>
                <span>
                  {c.statement}{" "}
                  {(c.evidence ?? []).map((id) => (
                    <a
                      key={id}
                      className="cite"
                      href={`#${anchor}-${id}`}
                      onClick={(ev) => {
                        ev.preventDefault();
                        showEvidence(id);
                      }}
                    >
                      {id}
                    </a>
                  ))}
                  {c.note ? <span className="note">{c.note}</span> : null}
                </span>
              </li>
            );
          })}
        </ul>
      </details>

      <details ref={evidenceDetailsRef} className="block">
        <summary>
          Evidence{" "}
          <span className="count">· {evidence.length} items from the steps that ran</span>
        </summary>
        <ol className="evidence">
          {evidence.map((e) => {
            const href = safeUrl(e.url || "");
            const date = e.published_at ? new Date(e.published_at).toLocaleDateString() : null;
            const kind =
              e.kind === "web"
                ? "Web"
                : e.kind === "computed"
                  ? "Computed with Python"
                  : e.kind === "earlier"
                    ? "Earlier result"
                    : humanize(e.kind);
            const meta = [kind, `step ${e.task_id}`, date].filter(Boolean).join(" · ");
            return (
              <li key={e.id} id={`${anchor}-${e.id}`}>
                <span className="key">{e.id}</span>
                <div>
                  {href ? (
                    <a className="title" href={href} target="_blank" rel="noopener noreferrer">
                      {e.label}
                    </a>
                  ) : (
                    <span className="title">{e.label}</span>
                  )}
                  <span className="meta">{meta}</span>
                  <q>{e.text}</q>
                </div>
              </li>
            );
          })}
        </ol>
      </details>
    </>
  );
}
