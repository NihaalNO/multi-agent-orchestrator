"use client";

import { useState } from "react";
import { apiFetch, copyText } from "@/lib/api";
import {
  errorText,
  grantText,
  humanize,
  plural,
  seconds,
  short,
  STEP_MARK,
  stepMs,
  toolWords,
} from "@/lib/format";
import type {
  DenialExplanation,
  Principal,
  ReceiptData,
  ReplayData,
  RequestRecord,
  TurnProgress,
} from "@/lib/types";

const REPLAY_OUTCOME: Record<string, [string, string]> = {
  identical: ["ok", "same"],
  differs: ["warn", "changed"],
  failed: ["bad", "failed"],
  not_rerun: ["", "not re-run"],
};

export function WhyDenied({ explanations }: { explanations: (DenialExplanation | undefined)[] }) {
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const items = explanations.filter((x): x is DenialExplanation => Boolean(x));
  if (!items.length) return null;

  return (
    <div className="why-denied">
      {items.map((e, i) => {
        const text = e.suggested_grant ? grantText(e.suggested_grant) : "";
        return (
          <div key={i}>
            <p>{e.message}</p>
            <p className="hint">{e.how_to_request}</p>
            {e.suggested_grant ? (
              <details className="grant">
                <summary>The grant to ask for</summary>
                <pre>{text}</pre>
                <div className="actions">
                  <button
                    type="button"
                    className="btn small"
                    onClick={async () => {
                      const ok = await copyText(text);
                      if (ok) {
                        setCopiedIdx(i);
                        setTimeout(() => setCopiedIdx(null), 2000);
                      }
                    }}
                  >
                    Copy grant
                  </button>
                  {copiedIdx === i ? (
                    <span className="copied" role="status">
                      Copied
                    </span>
                  ) : null}
                </div>
              </details>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export function ReceiptBlock({ receipt }: { receipt: ReceiptData }) {
  const [status, setStatus] = useState<string>("");
  const [bad, setBad] = useState(false);
  const signed = receipt.signature
    ? `signed with key ${receipt.key_id}`
    : "not signed (this server has no signing key)";

  async function handleCopy() {
    const ok = await copyText(JSON.stringify(receipt, null, 2));
    setBad(!ok);
    setStatus(
      ok ? "Copied to clipboard" : "Copy failed; select the receipt from the record instead"
    );
    setTimeout(() => setStatus(""), 2500);
  }

  return (
    <div className="receipt">
      <span className="line">
        <b>Receipt #{receipt.sequence}</b> · {signed}
      </span>
      <div className="actions">
        <button
          type="button"
          className="btn small"
          title="Copy this receipt as JSON: hashes of the plan, every step's arguments and output, the answer and the policy, chained to the previous receipt"
          onClick={handleCopy}
        >
          Copy receipt
        </button>
        {status ? (
          <span className={bad ? "error note-line" : "copied"} role="status">
            {status}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function ReplayControl({
  apiKey,
  requestId,
  onUnauthorized,
}: {
  apiKey: string;
  requestId: string;
  onUnauthorized: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ReplayData | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleReplay() {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<ReplayData>(
        apiKey,
        "POST",
        `/requests/${encodeURIComponent(requestId)}/replay`,
        { onUnauthorized }
      );
      if (res.ok && res.data) setResult(res.data);
      else setError(errorText(res.data, res.status));
    } catch (e) {
      setError(e instanceof Error && e.message === "unauthorized" ? "Signed out." : "Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }

  const headline = result
    ? {
        identical: "Replayed now: every re-run step gave the same result.",
        differs: "Replayed now: some results changed since the original run.",
        incomplete: "Replayed now: some steps could not run again.",
      }[result.verdict]
    : "";

  const facts: string[] = [];
  if (result) {
    if (result.policy_changed === true)
      facts.push("Your permissions policy has changed since the original run.");
    if (result.receipt_matches_record === false)
      facts.push("Warning: the original record no longer matches its receipt.");
    else if (result.receipt_matches_record === true)
      facts.push("The original record still matches its signed receipt.");
    facts.push(result.note);
  }

  return (
    <div className="receipt">
      <span className="line">Would this still give the same result today?</span>
      <div className="actions">
        <button type="button" className="btn small" disabled={busy} onClick={handleReplay}>
          {busy ? "Replaying…" : result ? "Replay again" : "Replay steps"}
        </button>
      </div>
      {error ? <p className="error note-line">{error}</p> : null}
      {result ? (
        <div className="replay-result">
          <p>{headline}</p>
          <ul className="replay-steps">
            {result.steps.map((s) => {
              const [tone, label] = REPLAY_OUTCOME[s.outcome] ?? ["", s.outcome];
              const timing =
                s.original_ms != null && s.replay_ms != null
                  ? ` · ${seconds(s.original_ms)} → ${seconds(s.replay_ms)}`
                  : "";
              const detail = [
                s.note,
                s.changed?.length ? `changed: ${s.changed.join(", ")}` : "",
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <li key={s.task_id}>
                  <span className={`tag ${tone}`}>{label}</span>
                  <span>
                    {s.task_id}
                    {timing}
                  </span>
                  {detail ? <span className="note">{detail}</span> : null}
                </li>
              );
            })}
          </ul>
          <p className="note-line">{facts.join(" ")}</p>
        </div>
      ) : null}
    </div>
  );
}

function SaveWorkflowControl({
  apiKey,
  record,
  onUnauthorized,
  onSaved,
}: {
  apiKey: string;
  record: RequestRecord;
  onUnauthorized: () => void;
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(() =>
    record.text.length > 80 ? `${record.text.slice(0, 78)}…` : record.text
  );
  const [savedName, setSavedName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSave() {
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ name: string }>(apiKey, "POST", "/workflows", {
        body: { request_id: record.request_id, name: name.trim() },
        onUnauthorized,
      });
      if (!res.ok || !res.data) {
        setError(errorText(res.data, res.status));
        setBusy(false);
        return;
      }
      setSavedName(res.data.name);
      onSaved();
    } catch {
      setError("Could not reach the server.");
      setBusy(false);
    }
  }

  if (savedName) {
    return (
      <div className="receipt save-workflow">
        <p className="note-line">
          Saved as “{savedName}”. It can run once an admin other than you approves it.
        </p>
      </div>
    );
  }

  if (!editing) {
    return (
      <div className="receipt save-workflow">
        <span className="line">Rerun these steps later without the planner?</span>
        <div className="actions">
          <button type="button" className="btn small" onClick={() => setEditing(true)}>
            Save as workflow
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="receipt save-workflow">
      <label className="line">Name it</label>
      <div className="save-row">
        <input
          type="text"
          maxLength={120}
          aria-label="Workflow name"
          value={name}
          onChange={(ev) => setName(ev.target.value)}
        />
        <button type="button" className="btn small primary" disabled={busy} onClick={handleSave}>
          Save
        </button>
      </div>
      {error ? (
        <span className="error note-line" role="status">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function LiveTracePanel({ progress }: { progress: TurnProgress }) {
  return (
    <section className="panel" aria-label="Steps running">
      <h3>Steps</h3>
      <ol className="trace">
        {progress.tasks.map((t, idx) =>
          t.divider ? (
            <li key={`div-${idx}`} className="divider">
              {t.info}
            </li>
          ) : (
            <li key={`${t.task_id}-${idx}`} className={t.status}>
              <div className="row">
                <span className="mark">{STEP_MARK[t.status] || "•"}</span>
                <span className="what">
                  <b>{humanize(t.task_id)}</b>
                  {t.info ? <span>{t.info}</span> : null}
                </span>
                <span className="ms">{t.ms}</span>
              </div>
            </li>
          )
        )}
      </ol>
    </section>
  );
}

export function TracePanel({
  apiKey,
  me,
  record,
  onUnauthorized,
  onWorkflowSaved,
}: {
  apiKey: string;
  me: Principal;
  record: RequestRecord;
  onUnauthorized: () => void;
  onWorkflowSaved: () => void;
}) {
  const results = record.report?.task_results ?? [];
  const tasks = new Map((record.plan?.tasks ?? []).map((t) => [t.task_id, t]));
  const maxMs = Math.max(0, ...results.map((r) => stepMs(r) ?? 0));
  const total = record.stages?.find((s) => s.stage === "total");

  const saveable =
    record.state === "completed" &&
    record.report?.status === "succeeded" &&
    Boolean(record.plan) &&
    !record.workflow &&
    !(record.context ?? []).length &&
    record.user_id === me.user_id;

  return (
    <section className="panel" aria-label="Steps that ran">
      <h3>
        Steps <span className="count">{plural(results.length, "step")}</span>
      </h3>
      <ol className="trace">
        {results.map((r) => {
          const task = tasks.get(r.task_id);
          const ms = stepMs(r);
          const inputs = task?.inputs ? { ...task.inputs } : null;
          const codeInput = inputs && typeof inputs.code === "string" ? inputs.code : null;
          if (inputs && codeInput !== null) delete inputs.code;
          const hasInputs = inputs && Object.keys(inputs).length > 0;
          const widthPct = ms != null && maxMs ? `${Math.max(0.5, (ms / maxMs) * 100).toFixed(1)}%` : null;

          return (
            <li key={r.task_id} className={r.status}>
              <details>
                <summary aria-label={`Show inputs and output of ${r.task_id}`}>
                  <span className="mark" aria-label={r.status}>
                    {STEP_MARK[r.status] || "•"}
                  </span>
                  <span className="what">
                    <b>{task?.description || humanize(r.task_id)}</b>
                    <span>
                      {[toolWords(r.tool_id, r.operation), r.deduplicated ? "reused" : "", r.task_id]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                  <span className="ms">{ms != null ? seconds(ms) : ""}</span>
                  {widthPct ? (
                    <span className="bar-track" aria-hidden="true">
                      <span className="bar-fill" style={{ width: widthPct }} />
                    </span>
                  ) : null}
                </summary>
                <div className="io">
                  {codeInput !== null ? (
                    <>
                      <h4>Code</h4>
                      <pre>{codeInput}</pre>
                    </>
                  ) : null}
                  {hasInputs ? (
                    <>
                      <h4>Inputs</h4>
                      <pre>{short(inputs, 1500)}</pre>
                    </>
                  ) : null}
                  {r.output ? (
                    <>
                      <h4>Output</h4>
                      <pre>{short(r.output, 2500)}</pre>
                    </>
                  ) : null}
                  {r.error ? (
                    <>
                      <h4>What went wrong</h4>
                      <pre>{r.error.message || r.error.code}</pre>
                      <WhyDenied explanations={[r.error.details?.explanation]} />
                    </>
                  ) : null}
                </div>
              </details>
            </li>
          );
        })}
      </ol>

      {total ? (
        <div className="total">
          <span>Total, planning and answer included</span>
          <span>{seconds(total.duration_ms)}</span>
        </div>
      ) : null}

      {record.receipt ? <ReceiptBlock receipt={record.receipt} /> : null}
      {record.plan && record.report && (record.state === "completed" || record.state === "failed") ? (
        <ReplayControl
          apiKey={apiKey}
          requestId={record.request_id}
          onUnauthorized={onUnauthorized}
        />
      ) : null}
      {saveable ? (
        <SaveWorkflowControl
          apiKey={apiKey}
          record={record}
          onUnauthorized={onUnauthorized}
          onSaved={onWorkflowSaved}
        />
      ) : null}
    </section>
  );
}
