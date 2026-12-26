"use client";

import { useState } from "react";
import { humanize, plural, seconds, toolWords } from "@/lib/format";
import type { RequestRecord } from "@/lib/types";

interface PlanPreviewProps {
  record: RequestRecord;
  onRun: (edits: { remove: string[]; inputs: Record<string, Record<string, unknown>> }) => void;
  onCancel: () => void;
}

export function PlanPreview({ record, onRun, onCancel }: PlanPreviewProps) {
  const p = record.preview ?? { steps: [], reads: [], writes: [], approvals: [], notes: [] };
  const tasks = new Map((record.plan?.tasks ?? []).map((t) => [t.task_id, t]));

  const [wanted, setWanted] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(p.steps.map((s) => [s.task_id, true]))
  );
  const [inputText, setInputText] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      p.steps.map((s) => [s.task_id, JSON.stringify(tasks.get(s.task_id)?.inputs ?? {}, null, 2)])
    )
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fileLabel = (r: string) => r.replace(/^file:/, "") || "the file list";

  // Effective inclusion: step is enabled only if wanted and every dependency is enabled.
  const effectiveCache = new Map<string, boolean>();
  const isIncluded = (id: string): boolean => {
    if (effectiveCache.has(id)) return effectiveCache.get(id)!;
    effectiveCache.set(id, false);
    const step = p.steps.find((s) => s.task_id === id);
    const ok = Boolean(step && wanted[id] && step.depends_on.every(isIncluded));
    effectiveCache.set(id, ok);
    return ok;
  };

  const facts = [
    plural(p.steps.length, "step"),
    p.expected_ms ? `about ${seconds(p.expected_ms)}` : "",
    p.approvals.length
      ? `${p.approvals.length} need${p.approvals.length === 1 ? "s" : ""} approval`
      : "",
    p.cost ? `${p.cost} cost units` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  function handleRun() {
    setError(null);
    const remove: string[] = [];
    const inputs: Record<string, Record<string, unknown>> = {};
    for (const s of p.steps) {
      if (!isIncluded(s.task_id)) {
        remove.push(s.task_id);
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(inputText[s.task_id] ?? "{}");
      } catch {
        parsed = null;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        setError(`The inputs of ${s.task_id} are not a valid JSON object.`);
        return;
      }
      const original = tasks.get(s.task_id)?.inputs ?? {};
      const changed = Object.entries(parsed as Record<string, unknown>).filter(
        ([k, v]) => JSON.stringify(v) !== JSON.stringify(original[k])
      );
      if (changed.length) inputs[s.task_id] = Object.fromEntries(changed);
    }
    if (remove.length === p.steps.length) {
      setError("Nothing is left to run; use Cancel instead.");
      return;
    }
    setBusy(true);
    onRun({ remove, inputs });
  }

  return (
    <section className="plan-preview" aria-label="Plan preview">
      <h3>Check the plan before it runs</h3>
      <p className="note-line">
        {facts}. Untick a step to leave it out (steps that use its result go too), or open its
        inputs to change them. Permissions are checked again when it runs.
      </p>

      {p.reads.length || p.writes.length ? (
        <dl className="plan-facts">
          {p.reads.length ? (
            <>
              <dt>Reads</dt>
              <dd>{p.reads.map(fileLabel).join(", ")}</dd>
            </>
          ) : null}
          {p.writes.length ? (
            <>
              <dt>Changes</dt>
              <dd>{p.writes.map(fileLabel).join(", ")}</dd>
            </>
          ) : null}
        </dl>
      ) : null}

      {p.notes.length ? (
        <div className="callout">
          <strong>Not in this plan</strong>
          <ul>
            {p.notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <ol className="plan-steps">
        {p.steps.map((s) => {
          const depsOn = s.depends_on.every(isIncluded);
          const included = isIncluded(s.task_id);
          const where = s.resource
            ? fileLabel(s.resource)
            : s.resource_pending
              ? "file decided by an earlier step"
              : "";
          const meta = [
            toolWords(s.tool_id, s.operation) || s.tool_name,
            where,
            s.depends_on.length ? `after ${s.depends_on.join(", ")}` : "",
            s.expected_ms ? `about ${seconds(s.expected_ms)}` : "",
          ]
            .filter(Boolean)
            .join(" · ");
          const raw = inputText[s.task_id] ?? "{}";

          return (
            <li key={s.task_id} className={included ? "" : "off"}>
              <label className="step-head">
                <input
                  type="checkbox"
                  checked={included}
                  disabled={!depsOn}
                  aria-label={`Include ${s.description || s.task_id}`}
                  onChange={(ev) =>
                    setWanted((prev) => ({ ...prev, [s.task_id]: ev.target.checked }))
                  }
                />
                <span className="what">
                  <b>{s.description || humanize(s.task_id)}</b>
                  <span>{meta}</span>
                </span>
                {s.needs_approval ? <span className="tag warn">needs approval</span> : null}
              </label>
              <details>
                <summary>Inputs</summary>
                <textarea
                  className="inputs-edit"
                  spellCheck={false}
                  rows={Math.min(14, raw.split("\n").length + 1)}
                  aria-label={`Inputs of ${s.task_id} (JSON)`}
                  value={raw}
                  onChange={(ev) =>
                    setInputText((prev) => ({ ...prev, [s.task_id]: ev.target.value }))
                  }
                />
              </details>
            </li>
          );
        })}
      </ol>

      {error ? (
        <p className="error note-line" role="alert">
          {error}
        </p>
      ) : null}

      <div className="actions">
        <button type="button" className="btn primary" disabled={busy} onClick={handleRun}>
          Run plan
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            onCancel();
          }}
        >
          Cancel
        </button>
      </div>
    </section>
  );
}
