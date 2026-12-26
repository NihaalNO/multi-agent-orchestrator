"use client";

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { AGENT_BY_ID, loadPocketFromSession, savePocketToSession } from "@/lib/agents";
import { apiFetch, fetchDevSessionKey, storedKeyGet, storedKeySet, verifyKey } from "@/lib/api";
import { formatNumber } from "@/lib/format";
import type { Principal } from "@/lib/types";
import {
  PREDEFINED_WORKFLOWS,
  saveWhiteboard,
  type PredefinedWorkflow,
} from "@/lib/workflows";
import { FormattedResult, type FormattedReport } from "@/components/FormattedResult";
import { SignInView } from "@/components/SignInView";
import { TopBar } from "@/components/TopBar";

interface LangGraphRunSnapshot {
  run_id: string;
  name: string;
  orchestrator_name: string;
  status: string;
  branch: string;
  sequence: string[];
  results: Record<string, { status?: string; reason?: string; output?: { result?: Record<string, unknown>; row_count?: number; path?: string } }>;
  messages: { from: string; to: string[]; status: string; summary: string; at: string }[];
  errors: string[];
  checkpoint_id: string | null;
  formatted?: FormattedReport | null;
}

const REVENUE_METRICS_CODE = `
rows = inputs.get("rows") or []
columns = inputs.get("columns") or (list(rows[0].keys()) if rows else [])
if not rows:
    raise ValueError("No CSV rows were loaded for revenue analysis.")

def to_float(v):
    if v is None:
        return None
    s = str(v).strip().replace(",", "").replace("$", "").replace("£", "").replace("€", "")
    if not s:
        return None
    try:
        return float(s)
    except ValueError:
        return None

target_col = None
for col in columns:
    if "revenue" in col.lower():
        target_col = col
        break
if target_col is None:
    for col in columns:
        if any(k in col.lower() for k in ("sales", "amount", "total", "price", "income")):
            if any(to_float(r.get(col)) is not None for r in rows):
                target_col = col
                break
if target_col is None:
    for col in columns:
        if any(to_float(r.get(col)) is not None for r in rows):
            target_col = col
            break
if target_col is None:
    raise ValueError(f"No numeric revenue column found in columns: {columns}")

vals = [x for x in (to_float(r.get(target_col)) for r in rows) if x is not None]
if not vals:
    raise ValueError(f"Column '{target_col}' contains no valid numeric values.")

result = {
    "file": inputs.get("path", ""),
    "column": target_col,
    "count": len(vals),
    "total_revenue": round(sum(vals), 2),
    "average_revenue": round(sum(vals) / len(vals), 2),
    "min_revenue": round(min(vals), 2),
    "max_revenue": round(max(vals), 2),
}
`.trim();

const AUDIT_METRICS_CODE = `
upstream = inputs.get("upstream") or {}
py = upstream.get("n-py") or {}
metrics = py.get("result") or {}
result = {
    "ok": bool(metrics.get("count", 0) > 0),
    "audited_file": metrics.get("file", ""),
    "audited_column": metrics.get("column", ""),
    "row_count": metrics.get("count", 0),
    "total_revenue": metrics.get("total_revenue"),
    "average_revenue": metrics.get("average_revenue"),
}
`.trim();

export default function PrebuiltWorkflowsDashboard() {
  const [booting, setBooting] = useState(true);
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [me, setMe] = useState<Principal | null>(null);
  const [pocket, setPocket] = useState<string[]>([]);

  const [csvFiles, setCsvFiles] = useState<string[]>([]);
  const [selectedCsv, setSelectedCsv] = useState("");
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const [runningId, setRunningId] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [runSnapshot, setRunSnapshot] = useState<LangGraphRunSnapshot | null>(null);

  const refreshCsvFiles = useCallback(async (key: string) => {
    try {
      const res = await apiFetch<{ files?: { path: string }[] }>(key, "GET", "/files");
      if (!res.ok || !res.data?.files) return;
      const list = res.data.files
        .map((f) => f.path)
        .filter((p) => p.toLowerCase().endsWith(".csv"));
      setCsvFiles(list);
      setSelectedCsv((prev) => (prev && list.includes(prev) ? prev : list[0] ?? ""));
    } catch {
      // Ignore transient list errors.
    }
  }, []);

  const finishSignIn = useCallback(
    async (key: string): Promise<boolean> => {
      const principal = await verifyKey(key);
      if (!principal) return false;
      setApiKey(key);
      setMe(principal);
      storedKeySet(key);
      setPocket(loadPocketFromSession());
      void refreshCsvFiles(key);
      return true;
    },
    [refreshCsvFiles]
  );

  useEffect(() => {
    let active = true;
    (async () => {
      const saved = storedKeyGet();
      if (saved && (await finishSignIn(saved))) {
        if (active) setBooting(false);
        return;
      }
      const devKey = await fetchDevSessionKey();
      if (devKey && (await finishSignIn(devKey))) {
        if (active) setBooting(false);
        return;
      }
      if (active) setBooting(false);
    })();
    return () => {
      active = false;
    };
  }, [finishSignIn]);

  async function handleUploadCsv(ev: ChangeEvent<HTMLInputElement>) {
    const file = ev.target.files?.[0];
    ev.target.value = "";
    if (!file || !apiKey || !me) return;
    if (!file.name.toLowerCase().endsWith(".csv")) {
      setRunError("Please select a .csv file.");
      return;
    }
    setUploading(true);
    setRunError(null);
    const remotePath = `users/${me.user_id}/${file.name}`;
    try {
      const res = await apiFetch<{ path: string }>(
        apiKey,
        "PUT",
        `/files/${encodeURI(remotePath)}?overwrite=true`,
        { raw: file, onUnauthorized: signOut }
      );
      if (!res.ok || !res.data) {
        setRunError(`CSV upload failed (HTTP ${res.status}).`);
      } else {
        await refreshCsvFiles(apiKey);
        setSelectedCsv(res.data.path);
      }
    } catch {
      setRunError("Could not upload CSV file.");
    } finally {
      setUploading(false);
    }
  }

  function openInBuilder(wf: PredefinedWorkflow) {
    const isCsv = wf.id === "csv-revenue-report";
    const nodes = wf.nodes.map((n) => {
      if (!isCsv) return n;
      if (n.id === "n-csv") {
        return {
          ...n,
          toolId: "file_processing",
          operation: "read_csv",
          args: selectedCsv ? { path: selectedCsv } : {},
        };
      }
      if (n.id === "n-py") {
        return {
          ...n,
          toolId: "python_exec",
          operation: "run",
          args: { code: REVENUE_METRICS_CODE },
        };
      }
      if (n.id === "n-aud") {
        return {
          ...n,
          toolId: "python_exec",
          operation: "run",
          args: { code: AUDIT_METRICS_CODE },
        };
      }
      return n;
    });
    setPocket(wf.agentIds);
    savePocketToSession(wf.agentIds);
    saveWhiteboard({
      nodes,
      edges: wf.edges,
      orchestratorName: wf.orchestratorName,
      routeHint: isCsv ? "csv" : "",
      payloadJson: isCsv && selectedCsv ? JSON.stringify({ path: selectedCsv }, null, 2) : "{}",
      requireApproval: false,
    });
    window.location.href = "/workflows/builder";
  }

  async function runPrebuilt(wf: PredefinedWorkflow) {
    if (!apiKey) return;
    const isCsv = wf.id === "csv-revenue-report";
    if (isCsv && !selectedCsv) {
      setRunError("Upload or select a .csv file before running the CSV Revenue Pipeline.");
      return;
    }
    setRunningId(wf.id);
    setRunError(null);
    setRunSnapshot(null);

    const nodes = wf.nodes.map((n) => {
      if (isCsv && n.id === "n-csv") {
        return {
          id: n.id,
          kind: n.kind,
          agent_id: n.agentId ?? null,
          label: n.label,
          tool_id: "file_processing",
          operation: "read_csv",
          args: { path: selectedCsv },
        };
      }
      if (isCsv && n.id === "n-py") {
        return {
          id: n.id,
          kind: n.kind,
          agent_id: n.agentId ?? null,
          label: n.label,
          tool_id: "python_exec",
          operation: "run",
          args: { code: REVENUE_METRICS_CODE },
        };
      }
      if (isCsv && n.id === "n-aud") {
        return {
          id: n.id,
          kind: n.kind,
          agent_id: n.agentId ?? null,
          label: n.label,
          tool_id: "python_exec",
          operation: "run",
          args: { code: AUDIT_METRICS_CODE },
        };
      }
      return {
        id: n.id,
        kind: n.kind,
        agent_id: n.agentId ?? null,
        label: n.label,
      };
    });

    try {
      const res = await apiFetch<LangGraphRunSnapshot>(apiKey, "POST", "/langgraph/runs", {
        body: {
          name: wf.name,
          orchestrator_name: wf.orchestratorName,
          route_hint: isCsv ? "csv" : null,
          payload: isCsv ? { path: selectedCsv } : {},
          nodes,
          edges: wf.edges.map((e) => ({
            id: e.id,
            source: e.from,
            target: e.to,
            condition: e.condition ?? null,
          })),
          require_approval: false,
        },
        onUnauthorized: signOut,
      });
      if (!res.ok || !res.data) {
        setRunError(`Workflow run failed (HTTP ${res.status}).`);
      } else {
        setRunSnapshot(res.data);
      }
    } catch {
      setRunError("Could not reach the LangGraph runner.");
    } finally {
      setRunningId(null);
    }
  }

  function signOut() {
    setApiKey(null);
    setMe(null);
    setPocket([]);
    setCsvFiles([]);
    setSelectedCsv("");
    savePocketToSession([]);
    storedKeySet(null);
  }

  const metrics =
    runSnapshot?.results?.["n-py"]?.output?.result &&
    typeof runSnapshot.results["n-py"].output.result.total_revenue === "number"
      ? (runSnapshot.results["n-py"].output.result as {
          file: string;
          column: string;
          count: number;
          total_revenue: number;
          average_revenue: number;
          min_revenue: number;
          max_revenue: number;
        })
      : null;

  return (
    <>
      <TopBar active="workflows" pocketCount={pocket.length} me={me} onSignOut={signOut} />
      {booting ? (
        <main className="boot">Loading Pre-built Workflows…</main>
      ) : !me ? (
        <SignInView onSignIn={finishSignIn} />
      ) : (
        <main className="wf-page">
          <div className="wf-inner">
            <header className="pocket-head">
              <div>
                <h1>Pre-built Workflows</h1>
                <p>
                  Curated LangGraph pipelines, each with its own orchestrator and Agent Pocket
                  specialists. Upload a CSV to compute real revenue metrics, or edit any graph in the
                  manual whiteboard builder.
                </p>
              </div>
              <div className="wf-tabs">
                <a href="/workflows" className="filter-pill" aria-selected="true">
                  Pre-built dashboard
                </a>
                <a href="/workflows/builder" className="btn small primary">
                  Open whiteboard builder
                </a>
              </div>
            </header>

            <input
              ref={fileRef}
              type="file"
              accept=".csv,text/csv"
              hidden
              onChange={(ev) => void handleUploadCsv(ev)}
            />

            <div className="wf-grid">
              {PREDEFINED_WORKFLOWS.map((wf) => {
                const isCsv = wf.id === "csv-revenue-report";
                return (
                  <article key={wf.id} className="agent-card">
                    <div className="agent-card-top">
                      <span className="agent-code">{wf.code}</span>
                      <span className="agent-cat">{wf.orchestratorName}</span>
                    </div>
                    <div className="agent-card-body">
                      <h3>{wf.name}</h3>
                      <p className="agent-role">{wf.description}</p>
                      <div className="wf-orch-note">
                        <b>Orchestrator:</b> {wf.orchestratorRole}
                      </div>

                      {isCsv ? (
                        <div className="inspector-field">
                          <span>CSV file input</span>
                          {csvFiles.length > 0 ? (
                            <select
                              value={selectedCsv}
                              onChange={(ev) => setSelectedCsv(ev.target.value)}
                            >
                              {csvFiles.map((p) => (
                                <option key={p} value={p}>
                                  {p}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span className="rail-empty">No CSV uploaded yet.</span>
                          )}
                          <button
                            type="button"
                            className="btn small"
                            disabled={uploading}
                            onClick={() => fileRef.current?.click()}
                          >
                            {uploading ? "Uploading…" : "Upload CSV file"}
                          </button>
                        </div>
                      ) : null}

                      <ul className="agent-features">
                        {wf.agentIds.map((id) => {
                          const agent = AGENT_BY_ID.get(id);
                          return <li key={id}>{agent ? agent.name : id}</li>;
                        })}
                      </ul>
                    </div>
                    <div className="agent-card-foot wf-card-actions">
                      <button
                        type="button"
                        className="btn small primary"
                        disabled={runningId === wf.id || (isCsv && !selectedCsv)}
                        onClick={() => void runPrebuilt(wf)}
                      >
                        {runningId === wf.id ? "Running…" : "Run with LangGraph"}
                      </button>
                      <button
                        type="button"
                        className="btn small"
                        onClick={() => openInBuilder(wf)}
                      >
                        Edit in builder
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>

            {runError ? <p className="error note-line">{runError}</p> : null}

            {runSnapshot ? (
              <section className="panel" aria-label="Pre-built workflow run result">
                <div className="wf-snapshot-head">
                  <span
                    className={`state ${
                      runSnapshot.status === "completed"
                        ? "ok"
                        : runSnapshot.errors?.length
                          ? "bad"
                          : "warn"
                    }`}
                  >
                    {runSnapshot.status.replace(/_/g, " ")}
                  </span>
                  <b>{runSnapshot.name}</b>
                  <span className="note-line">
                    Branch: <code className="num">{runSnapshot.branch}</code>
                  </span>
                  {runSnapshot.checkpoint_id ? (
                    <span className="note-line">
                      Checkpoint: <code className="num">{runSnapshot.checkpoint_id.slice(0, 12)}</code>
                    </span>
                  ) : null}
                </div>

                {runSnapshot.errors?.length ? (
                  <div className="callout bad" style={{ marginTop: "12px" }}>
                    <strong>Step errors</strong>
                    <ul>
                      {runSnapshot.errors.map((err, i) => (
                        <li key={i}>{err}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {metrics ? (
                  <div className="metrics-grid">
                    <div className="figure">
                      <div className="label">Total revenue ({metrics.column})</div>
                      <div className="value">{formatNumber(metrics.total_revenue)}</div>
                    </div>
                    <div className="figure">
                      <div className="label">Average revenue</div>
                      <div className="value">{formatNumber(metrics.average_revenue)}</div>
                    </div>
                    <div className="figure">
                      <div className="label">Min / Max</div>
                      <div className="value" style={{ fontSize: "34px" }}>
                        {formatNumber(metrics.min_revenue)} / {formatNumber(metrics.max_revenue)}
                      </div>
                    </div>
                    <div className="figure">
                      <div className="label">Rows analyzed</div>
                      <div className="value">{formatNumber(metrics.count)}</div>
                    </div>
                  </div>
                ) : null}

                {runSnapshot.formatted ? <FormattedResult report={runSnapshot.formatted} /> : null}

                <details className="block" open>
                  <summary>
                    Agent-to-agent messages <span className="count">{runSnapshot.messages.length}</span>
                  </summary>
                  <ol className="trace">
                    {runSnapshot.messages.map((m, i) => (
                      <li
                        key={i}
                        className={
                          m.status === "failed" || m.status === "denied" ? "failed" : "succeeded"
                        }
                      >
                        <div className="row">
                          <span className="mark">
                            {m.status === "failed" || m.status === "denied" ? "✗" : "✓"}
                          </span>
                          <span className="what">
                            <b>{m.summary}</b>
                            <span>
                              {m.from} → {m.to.length ? m.to.join(", ") : "end"}
                            </span>
                          </span>
                          <span className="ms">{m.status}</span>
                        </div>
                      </li>
                    ))}
                  </ol>
                </details>

                <details className="block">
                  <summary>Shared state results</summary>
                  <pre>{JSON.stringify(runSnapshot.results, null, 2)}</pre>
                </details>
              </section>
            ) : null}
          </div>
        </main>
      )}
    </>
  );
}
