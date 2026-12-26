"use client";

import { useState } from "react";
import { apiFetch } from "@/lib/api";
import { errorText, humanize, plural } from "@/lib/format";
import type { ConversationTurn, Principal, WorkflowRecord } from "@/lib/types";

const RAIL_MARK: Record<string, [string, string]> = {
  ok: ["✓", "answered"],
  warn: ["!", "needs attention"],
  bad: ["✗", "did not run"],
  run: ["◌", "running"],
};

const WF_STATUS: Record<string, [string, string]> = {
  approved: ["ok", "approved"],
  pending_review: ["warn", "waiting for review"],
  rejected: ["bad", "rejected"],
  retired: ["", "retired"],
};

interface RailProps {
  apiKey: string;
  me: Principal;
  turns: ConversationTurn[];
  workflows: WorkflowRecord[];
  onNewConversation: () => void;
  onJumpToTurn: (id: string) => void;
  onRunWorkflow: (wf: WorkflowRecord, values: Record<string, string | number | boolean>) => void;
  onRefreshWorkflows: () => void;
  onUnauthorized: () => void;
}

function WorkflowCard({
  apiKey,
  me,
  workflow,
  onRun,
  onRefresh,
  onUnauthorized,
}: {
  apiKey: string;
  me: Principal;
  workflow: WorkflowRecord;
  onRun: (values: Record<string, string | number | boolean>) => void;
  onRefresh: () => void;
  onUnauthorized: () => void;
}) {
  const [tone, label] = WF_STATUS[workflow.status] ?? ["", workflow.status];
  const mine = workflow.created_by === me.user_id;
  const meta = [
    label,
    mine ? "yours" : `by ${workflow.created_by}`,
    workflow.runs ? plural(workflow.runs, "run") : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const params = workflow.parameters ?? [];
  const [showParams, setShowParams] = useState(false);
  const [values, setValues] = useState<Record<string, string | number | boolean>>(() =>
    Object.fromEntries(params.map((p) => [p.name, p.default]))
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(decision: "approve" | "reject") {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch(
        apiKey,
        "POST",
        `/workflows/${encodeURIComponent(workflow.workflow_id)}/review`,
        { body: { decision }, onUnauthorized }
      );
      if (!res.ok) {
        setError(errorText(res.data, res.status));
        setBusy(false);
        return;
      }
      onRefresh();
    } catch {
      setError("Could not reach the server.");
      setBusy(false);
    }
  }

  return (
    <li className="workflow">
      <b>{workflow.name}</b>
      <span className={`meta ${tone}`}>{meta}</span>
      {workflow.review_note ? <span className="meta">Review: {workflow.review_note}</span> : null}

      {workflow.status === "approved" && params.length && showParams ? (
        <div className="params">
          {params.map((p) => {
            const kind = typeof p.default;
            return (
              <label key={p.name} className="param" title={p.description || ""}>
                <span>{humanize(p.name)}</span>
                {kind === "boolean" ? (
                  <input
                    type="checkbox"
                    checked={Boolean(values[p.name])}
                    onChange={(ev) =>
                      setValues((prev) => ({ ...prev, [p.name]: ev.target.checked }))
                    }
                  />
                ) : (
                  <input
                    type={kind === "number" ? "number" : "text"}
                    value={String(values[p.name] ?? "")}
                    onChange={(ev) =>
                      setValues((prev) => ({
                        ...prev,
                        [p.name]: kind === "number" ? Number(ev.target.value) : ev.target.value,
                      }))
                    }
                  />
                )}
              </label>
            );
          })}
        </div>
      ) : null}

      <div className="actions">
        {workflow.status === "approved" ? (
          <button
            type="button"
            className="btn small"
            onClick={() => {
              if (params.length && !showParams) {
                setShowParams(true);
                return;
              }
              onRun(values);
            }}
          >
            {params.length && showParams ? "Run with these values" : "Run"}
          </button>
        ) : null}

        {workflow.status === "pending_review" && me.roles.includes("admin") && !mine ? (
          <>
            <button
              type="button"
              className="btn small primary"
              disabled={busy}
              onClick={() => decide("approve")}
            >
              Approve
            </button>
            <button
              type="button"
              className="btn small"
              disabled={busy}
              onClick={() => decide("reject")}
            >
              Reject
            </button>
          </>
        ) : null}
      </div>
      {error ? <span className="error">{error}</span> : null}
    </li>
  );
}

export function Rail({
  apiKey,
  me,
  turns,
  workflows,
  onNewConversation,
  onJumpToTurn,
  onRunWorkflow,
  onRefreshWorkflows,
  onUnauthorized,
}: RailProps) {
  return (
    <nav className="rail" aria-label="This conversation">
      <button
        type="button"
        className="btn"
        title="Forget earlier messages; follow-ups start fresh"
        onClick={onNewConversation}
      >
        New conversation
      </button>

      <h2>Questions</h2>
      {turns.length === 0 ? (
        <p className="rail-empty">Your questions appear here.</p>
      ) : (
        <ol className="turns">
          {turns.map((turn) => {
            const [glyph, label] = RAIL_MARK[turn.status] ?? RAIL_MARK.run;
            const snippet = turn.text.length > 70 ? `${turn.text.slice(0, 68)}…` : turn.text;
            return (
              <li key={turn.id}>
                <a
                  href={`#${turn.id}`}
                  onClick={(ev) => {
                    ev.preventDefault();
                    onJumpToTurn(turn.id);
                  }}
                >
                  <span className="n">{String(turn.number).padStart(2, "0")}</span>
                  <span>{snippet}</span>
                  <span className={`mark ${turn.status}`} aria-label={label}>
                    {glyph}
                  </span>
                </a>
              </li>
            );
          })}
        </ol>
      )}

      <section className="workflows-section" aria-labelledby="workflows-title">
        <h2 id="workflows-title">Saved workflows</h2>
        {workflows.length === 0 ? (
          <p className="rail-empty">
            Save a reply whose steps all succeeded; once an admin approves it, it reruns without the
            planner.
          </p>
        ) : (
          <ul className="workflows">
            {workflows.map((wf) => (
              <WorkflowCard
                key={wf.workflow_id}
                apiKey={apiKey}
                me={me}
                workflow={wf}
                onRun={(values) => onRunWorkflow(wf, values)}
                onRefresh={onRefreshWorkflows}
                onUnauthorized={onUnauthorized}
              />
            ))}
          </ul>
        )}
      </section>
    </nav>
  );
}
