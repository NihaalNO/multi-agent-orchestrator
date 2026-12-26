"use client";

import { useState } from "react";
import {
  canSentence,
  errorText,
  formatNumber,
  formatValue,
  humanize,
  numberIn,
  outcomeOf,
  plainAnswerNote,
  plainError,
  plural,
  safeUrl,
} from "@/lib/format";
import type { ConversationTurn, Principal, RequestRecord, SearchResultItem } from "@/lib/types";
import { ApprovalCard } from "./ApprovalCard";
import { CodeConsole } from "./CodeConsole";
import { GroundedAnswer } from "./GroundedAnswer";
import { PlanPreview } from "./PlanPreview";
import { LiveTracePanel, ReceiptBlock, TracePanel, WhyDenied } from "./TracePanel";

interface TurnCardProps {
  turn: ConversationTurn;
  apiKey: string;
  me: Principal;
  can: string[];
  onUnauthorized: () => void;
  onRunPreview: (
    turnId: string,
    requestId: string,
    edits: { remove: string[]; inputs: Record<string, Record<string, unknown>> }
  ) => void;
  onCancelPreview: (turnId: string, requestId: string) => void;
  onResume: (turnId: string, requestId: string) => void;
  onWorkflowSaved: () => void;
}

function SearchSources({ results }: { results: SearchResultItem[] }) {
  return (
    <ol className="evidence">
      {results.slice(0, 10).map((s, i) => {
        const href = safeUrl(s.url);
        const meta = [s.source, s.published_at ? new Date(s.published_at).toLocaleDateString() : null]
          .filter(Boolean)
          .join(" · ");
        return (
          <li key={`${s.url}-${i}`}>
            <span className="key">{i + 1}</span>
            <div>
              {href ? (
                <a className="title" href={href} target="_blank" rel="noopener noreferrer">
                  {s.title || s.url}
                </a>
              ) : (
                <span className="title">{s.title || s.url || ""}</span>
              )}
              {meta ? <span className="meta">{meta}</span> : null}
              {s.snippet ? <q>{s.snippet}</q> : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function HeadlineFigure({ record }: { record: RequestRecord }) {
  const results = record.report?.task_results ?? [];
  const hit = results.find(
    (r) => r.status === "succeeded" && r.output && numberIn(r.output.result) != null
  );
  if (!hit) return null;
  const value = numberIn(hit.output?.result);
  if (value == null) return null;
  const task = record.plan?.tasks.find((t) => t.task_id === hit.task_id);
  const label = task?.description || humanize(hit.task_id);
  const ev = record.answer?.evidence?.find(
    (e) => e.task_id === hit.task_id && e.kind === "computed"
  );
  const checked =
    ev &&
    record.answer?.claims?.some(
      (c) => c.status === "supported" && (c.evidence ?? []).includes(ev.id)
    );

  return (
    <div className="figure">
      <div className="label">{label}</div>
      <div className="value">{formatNumber(value)}</div>
      <div className="source">
        <b>Source</b>
        {ev ? <span className="cite">{ev.id}</span> : null}
        <span>Python · step {hit.task_id}</span>
        {checked ? <span className="checked">✓ checked by code</span> : null}
      </div>
    </div>
  );
}

export function TurnCard({
  turn,
  apiKey,
  me,
  can,
  onUnauthorized,
  onRunPreview,
  onCancelPreview,
  onResume,
  onWorkflowSaved,
}: TurnCardProps) {
  const metaParts: string[] = [];
  if (turn.agents.length) metaParts.push(`With agents: ${turn.agents.map((a) => a.name).join(", ")}`);
  if (turn.files.length) metaParts.push(`With ${turn.files.join(", ")}`);

  const [decidedCount, setDecidedCount] = useState(0);

  const record = turn.record;
  const hasTrace = Boolean(record?.report?.task_results?.length);
  const isSingle = Boolean(turn.localError || !record || record.state === "previewed" || !hasTrace);

  let mainContent: React.ReactNode = null;
  let sideContent: React.ReactNode = null;

  if (turn.localError) {
    mainContent = (
      <div className="callout bad">
        <p>{turn.localError}</p>
      </div>
    );
  } else if (!record && turn.progress) {
    mainContent = (
      <span className="state run">
        {turn.progress.phase}
        {turn.progress.elapsedSec >= 2 ? (
          <span className="sub"> · {turn.progress.elapsedSec}s</span>
        ) : null}
      </span>
    );
    sideContent = <LiveTracePanel progress={turn.progress} />;
  } else if (!record || !record.state) {
    mainContent = (
      <div className="callout bad">
        <strong>This request didn&apos;t go through</strong>
        <p>{errorText(record, turn.httpStatus)}</p>
      </div>
    );
  } else {
    const [tone, label, sub] = outcomeOf(record);
    const used = (record.context ?? []).length;
    const bits = [sub, used ? `builds on ${plural(used, "earlier message")}` : ""]
      .filter(Boolean)
      .join(" · ");
    const caveats = [
      ...(record.report?.uncertainty ?? []),
      ...(record.unsupported ?? []).map((u) => `Not supported by any available tool: ${u}`),
    ];
    const pendingEntries = Object.entries(record.pending_approvals ?? {});
    const isApprover = me.roles.includes("approver");
    const showContinue = pendingEntries.length > 0 && (!isApprover || decidedCount >= pendingEntries.length);

    mainContent = (
      <>
        <span className={`state ${tone}`}>
          {label}
          {bits ? <span className="sub"> · {bits}</span> : null}
        </span>

        {record.state === "rejected" ? (
          <div className="callout bad">
            <strong>{plainError(record.error)}</strong>
            {record.error?.details?.explanations?.length ? (
              <WhyDenied explanations={record.error.details.explanations} />
            ) : (
              <p>
                {[canSentence(can), "Try rephrasing, or ask about an uploaded file or the web."]
                  .filter(Boolean)
                  .join(" ")}
              </p>
            )}
          </div>
        ) : null}

        {record.state === "previewed" ? (
          <PlanPreview
            record={record}
            onRun={(edits) => onRunPreview(turn.id, record.request_id, edits)}
            onCancel={() => onCancelPreview(turn.id, record.request_id)}
          />
        ) : null}

        {record.workflow && record.state !== "previewed" ? (
          <p className="note-line">
            {!["rejected", "cancelled"].includes(record.state)
              ? `Saved workflow “${record.workflow.name}”: the reviewed steps ran again, with no LLM call.`
              : `Saved workflow “${record.workflow.name}”: nothing ran.`}
          </p>
        ) : null}

        {!record.code && record.state !== "previewed" ? <HeadlineFigure record={record} /> : null}

        {record.code && record.state !== "previewed" ? (
          <CodeConsole record={record} />
        ) : record.answer && record.state !== "previewed" ? (
          <GroundedAnswer answer={record.answer} requestId={record.request_id} />
        ) : record.state !== "previewed" ? (
          <>
            {record.answer_note ? (
              <div className="callout">
                <strong>No written answer this time</strong>
                <p>
                  The steps finished, but{" "}
                  {plainAnswerNote(
                    record.answer_note.replace(
                      /^the answer could not be written \(([^)]+)\)\.?$/,
                      "$1"
                    )
                  )}
                </p>
              </div>
            ) : null}
            <div className="highlights">
              {(record.report?.task_results ?? []).map((r) => {
                if (r.status !== "succeeded" || !r.output) return null;
                if (Array.isArray(r.output.results) && r.output.results.length) {
                  return (
                    <details key={r.task_id} className="block">
                      <summary>
                        Web results{" "}
                        <span className="count">
                          · {r.output.results.length} from step {r.task_id}
                        </span>
                      </summary>
                      <SearchSources results={r.output.results} />
                    </details>
                  );
                }
                if ("result" in r.output && numberIn(r.output.result) == null) {
                  return (
                    <p key={r.task_id} className="answer-text">
                      <b>{humanize(r.task_id)}: </b>
                      {formatValue(r.output.result)}
                    </p>
                  );
                }
                return null;
              })}
            </div>
          </>
        ) : null}

        {caveats.length && record.state !== "rejected" ? (
          <div className="callout">
            <strong>Worth knowing</strong>
            <ul>
              {caveats.map((c, i) => (
                <li key={i}>{c}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {pendingEntries.map(([taskId, approvalId]) => (
          <ApprovalCard
            key={approvalId}
            apiKey={apiKey}
            me={me}
            taskId={taskId}
            approvalId={approvalId}
            onUnauthorized={onUnauthorized}
            onDecided={() => setDecidedCount((c) => c + 1)}
          />
        ))}

        {showContinue ? (
          <div>
            <button
              type="button"
              className="btn primary"
              onClick={() => onResume(turn.id, record.request_id)}
            >
              Continue
            </button>
          </div>
        ) : null}

        {!hasTrace && record.receipt ? (
          <div className="panel">
            <ReceiptBlock receipt={record.receipt} />
          </div>
        ) : null}
      </>
    );

    if (hasTrace) {
      sideContent = (
        <TracePanel
          apiKey={apiKey}
          me={me}
          record={record}
          onUnauthorized={onUnauthorized}
          onWorkflowSaved={onWorkflowSaved}
        />
      );
    }
  }

  return (
    <article className="turn" id={turn.id} aria-label={`Question ${turn.number}`}>
      <header className="question">
        <span className="n">{String(turn.number).padStart(2, "0")}</span>
        <p>{turn.text}</p>
        {metaParts.length ? <span className="files">{metaParts.join(" · ")}</span> : null}
      </header>
      <div className={`reply${isSingle && !turn.progress ? " single" : ""}`}>
        <div className="main-col">{mainContent}</div>
        {sideContent ? <div className="side-col">{sideContent}</div> : null}
      </div>
    </article>
  );
}
