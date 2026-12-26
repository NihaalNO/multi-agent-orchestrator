"use client";

import { useCallback, useEffect, useState } from "react";
import { AGENT_BY_ID, loadPocketFromSession, savePocketToSession } from "@/lib/agents";
import { apiFetch, fetchDevSessionKey, storedKeyGet, storedKeySet, verifyKey } from "@/lib/api";
import type { AgentDefinition, Principal } from "@/lib/types";
import {
  loadWhiteboard,
  saveWhiteboard,
  type WorkflowEdge,
  type WorkflowNode,
} from "@/lib/workflows";
import { FormattedResult, type FormattedReport } from "@/components/FormattedResult";
import { SignInView } from "@/components/SignInView";
import { TopBar } from "@/components/TopBar";
import { WhiteboardCanvas } from "@/components/WhiteboardCanvas";

interface LangGraphRunSnapshot {
  run_id: string;
  name: string;
  orchestrator_name: string;
  status: string;
  branch: string;
  sequence: string[];
  results: Record<string, unknown>;
  messages: { from: string; to: string[]; status: string; summary: string; at: string }[];
  errors: string[];
  approval_required: boolean;
  approved: boolean | null;
  approval_note: string | null;
  checkpoint_id: string | null;
  formatted?: FormattedReport | null;
}

const TOOL_BINDINGS = [
  { value: "", label: "Default / A2A handoff" },
  { value: "file_processing.list_files", label: "file_processing.list_files" },
  { value: "file_processing.read_csv", label: "file_processing.read_csv" },
  { value: "file_processing.read_text", label: "file_processing.read_text" },
  { value: "python_exec.run", label: "python_exec.run" },
];

function buildPocketBoard(agentIds: string[]) {
  const orch: WorkflowNode = {
    id: "orch",
    kind: "orchestrator",
    label: "Custom Orchestrator",
    subtitle: "Routes & coordinates",
    x: 32,
    y: 168,
  };
  const selected = agentIds
    .map((id) => AGENT_BY_ID.get(id))
    .filter((a): a is AgentDefinition => Boolean(a));
  const nodes: WorkflowNode[] = [orch];
  selected.forEach((agent, i) => {
    const col = Math.floor(i / 3);
    const row = i % 3;
    nodes.push({
      id: `agent-${agent.id}`,
      kind: "agent",
      agentId: agent.id,
      label: agent.name,
      subtitle: agent.capabilities[0] ?? agent.category,
      x: 296 + col * 252,
      y: 36 + row * 132,
      args: {},
      requiresApproval: false,
    });
  });
  return { nodes, edges: [] as WorkflowEdge[], orchestratorName: "Custom Orchestrator" };
}

export default function WorkflowBuilderDashboard() {
  const [booting, setBooting] = useState(true);
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [me, setMe] = useState<Principal | null>(null);
  const [pocket, setPocket] = useState<string[]>([]);

  const [orchestratorName, setOrchestratorName] = useState("Custom Orchestrator");
  const [routeHint, setRouteHint] = useState("");
  const [payloadJson, setPayloadJson] = useState("{}");
  const [requireApproval, setRequireApproval] = useState(false);

  const [nodes, setNodes] = useState<WorkflowNode[]>([]);
  const [edges, setEdges] = useState<WorkflowEdge[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [nodeArgsText, setNodeArgsText] = useState("{}");

  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [runSnapshot, setRunSnapshot] = useState<LangGraphRunSnapshot | null>(null);

  const selectedNode = nodes.find((n) => n.id === selectedNodeId) ?? null;
  const selectedEdge = edges.find((e) => e.id === selectedEdgeId) ?? null;

  const finishSignIn = useCallback(async (key: string): Promise<boolean> => {
    const principal = await verifyKey(key);
    if (!principal) return false;
    setApiKey(key);
    setMe(principal);
    storedKeySet(key);
    const loadedPocket = loadPocketFromSession();
    setPocket(loadedPocket);

    const saved = loadWhiteboard();
    if (saved) {
      setNodes(saved.nodes);
      setEdges(saved.edges);
      setOrchestratorName(saved.orchestratorName || "Custom Orchestrator");
      setRouteHint(saved.routeHint || "");
      setPayloadJson(saved.payloadJson || "{}");
      setRequireApproval(Boolean(saved.requireApproval));
    } else {
      const initial = buildPocketBoard(loadedPocket);
      setNodes(initial.nodes);
      setEdges(initial.edges);
      setOrchestratorName(initial.orchestratorName);
    }
    return true;
  }, []);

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

  useEffect(() => {
    if (selectedNode) {
      setNodeArgsText(JSON.stringify(selectedNode.args ?? {}, null, 2));
    }
  }, [selectedNodeId]); // eslint-disable-line react-hooks/exhaustive-deps

  function persist(
    nextNodes = nodes,
    nextEdges = edges,
    nextOrch = orchestratorName,
    nextHint = routeHint,
    nextPayload = payloadJson,
    nextHitl = requireApproval
  ) {
    saveWhiteboard({
      nodes: nextNodes,
      edges: nextEdges,
      orchestratorName: nextOrch,
      routeHint: nextHint,
      payloadJson: nextPayload,
      requireApproval: nextHitl,
    });
  }

  function updateBoard(nextNodes: WorkflowNode[], nextEdges: WorkflowEdge[]) {
    setNodes(nextNodes);
    setEdges(nextEdges);
    persist(nextNodes, nextEdges);
  }

  function handleLoadPocket() {
    const fresh = loadPocketFromSession();
    setPocket(fresh);
    const board = buildPocketBoard(fresh);
    setNodes(board.nodes);
    setEdges(board.edges);
    setOrchestratorName(board.orchestratorName);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    persist(board.nodes, board.edges, board.orchestratorName);
  }

  function handleAddCustomNode() {
    const idx = nodes.length + 1;
    const node: WorkflowNode = {
      id: `step-${Date.now().toString(36)}`,
      kind: "agent",
      label: `Custom Step ${idx}`,
      subtitle: "API / custom tool",
      x: 300 + ((idx * 36) % 240),
      y: 60 + ((idx * 44) % 240),
      toolId: "python_exec",
      operation: "run",
      args: {},
      requiresApproval: false,
    };
    const next = [...nodes, node];
    updateBoard(next, edges);
    setSelectedNodeId(node.id);
    setSelectedEdgeId(null);
  }

  function updateSelectedNode(patch: Partial<WorkflowNode>) {
    if (!selectedNode) return;
    const next = nodes.map((n) => (n.id === selectedNode.id ? { ...n, ...patch } : n));
    updateBoard(next, edges);
  }

  function applyNodeArgs(raw: string) {
    setNodeArgsText(raw);
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        updateSelectedNode({ args: parsed as Record<string, unknown> });
      }
    } catch {
      // Wait until JSON is valid.
    }
  }

  function updateSelectedEdge(condition: string) {
    if (!selectedEdge) return;
    const trimmed = condition.trim();
    const next = edges.map((e) =>
      e.id === selectedEdge.id ? { ...e, condition: trimmed || null } : e
    );
    updateBoard(nodes, next);
  }

  async function runGraph() {
    if (!apiKey || nodes.length === 0) return;
    setRunError(null);
    let payloadObj: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(payloadJson || "{}") as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        setRunError("Shared initial payload must be a valid JSON object.");
        return;
      }
      payloadObj = parsed as Record<string, unknown>;
    } catch {
      setRunError("Shared initial payload is not valid JSON.");
      return;
    }

    setRunning(true);
    try {
      const res = await apiFetch<LangGraphRunSnapshot>(apiKey, "POST", "/langgraph/runs", {
        body: {
          name: orchestratorName,
          orchestrator_name: orchestratorName,
          route_hint: routeHint.trim() || null,
          payload: payloadObj,
          require_approval: requireApproval,
          nodes: nodes.map((n) => ({
            id: n.id,
            kind: n.kind,
            agent_id: n.agentId ?? null,
            label: n.label,
            tool_id: n.toolId ?? null,
            operation: n.operation ?? null,
            args: n.args ?? {},
            requires_approval: Boolean(n.requiresApproval),
          })),
          edges: edges.map((e) => ({
            id: e.id,
            source: e.from,
            target: e.to,
            condition: e.condition ?? null,
          })),
        },
        onUnauthorized: signOut,
      });
      if (!res.ok || !res.data) setRunError(`LangGraph run failed (HTTP ${res.status}).`);
      else setRunSnapshot(res.data);
    } catch {
      setRunError("Could not reach the LangGraph runner.");
    } finally {
      setRunning(false);
    }
  }

  async function decideRun(approved: boolean) {
    if (!apiKey || !runSnapshot) return;
    setRunning(true);
    setRunError(null);
    try {
      const res = await apiFetch<LangGraphRunSnapshot>(
        apiKey,
        "POST",
        `/langgraph/runs/${encodeURIComponent(runSnapshot.run_id)}/resume`,
        {
          body: { approved, note: approved ? "Approved in builder" : "Rejected in builder" },
          onUnauthorized: signOut,
        }
      );
      if (res.ok && res.data) setRunSnapshot(res.data);
      else setRunError(`Resume failed (HTTP ${res.status}).`);
    } catch {
      setRunError("Could not resume checkpoint.");
    } finally {
      setRunning(false);
    }
  }

  async function reloadCheckpoint() {
    if (!apiKey || !runSnapshot) return;
    setRunning(true);
    setRunError(null);
    try {
      const res = await apiFetch<LangGraphRunSnapshot>(
        apiKey,
        "GET",
        `/langgraph/runs/${encodeURIComponent(runSnapshot.run_id)}`,
        { onUnauthorized: signOut }
      );
      if (res.ok && res.data) setRunSnapshot(res.data);
      else setRunError(`Checkpoint lookup failed (HTTP ${res.status}).`);
    } catch {
      setRunError("Could not reload checkpoint.");
    } finally {
      setRunning(false);
    }
  }

  function signOut() {
    setApiKey(null);
    setMe(null);
    setPocket([]);
    savePocketToSession([]);
    storedKeySet(null);
  }

  const currentBinding =
    selectedNode?.toolId && selectedNode?.operation
      ? `${selectedNode.toolId}.${selectedNode.operation}`
      : "";

  return (
    <>
      <TopBar active="workflows" pocketCount={pocket.length} me={me} onSignOut={signOut} />
      {booting ? (
        <main className="boot">Loading Whiteboard Builder…</main>
      ) : !me ? (
        <SignInView onSignIn={finishSignIn} />
      ) : (
        <main className="wf-page">
          <div className="wf-inner">
            <header className="pocket-head">
              <div>
                <h1>Manual Whiteboard Builder</h1>
                <p>
                  Define task sequence, bind API/tools per node, and configure all 6 LangGraph
                  capabilities manually before running.
                </p>
              </div>
              <div className="wf-tabs">
                <a href="/workflows" className="btn small">
                  Pre-built dashboard
                </a>
                <a href="/workflows/builder" className="filter-pill" aria-selected="true">
                  Whiteboard builder
                </a>
              </div>
            </header>

            <div className="builder-layout">
              <div className="builder-main">
                <WhiteboardCanvas
                  nodes={nodes}
                  edges={edges}
                  orchestratorName={orchestratorName}
                  selectedNodeId={selectedNodeId}
                  selectedEdgeId={selectedEdgeId}
                  onSelectNode={setSelectedNodeId}
                  onSelectEdge={setSelectedEdgeId}
                  onChange={updateBoard}
                  onLoadPocket={handleLoadPocket}
                  onAddNode={handleAddCustomNode}
                  pocketCount={pocket.length}
                />

                <section className="panel">
                  <div className="wf-run-bar">
                    <div className="wb-toolbar-group">
                      <button
                        type="button"
                        className="btn primary"
                        disabled={running || nodes.length === 0}
                        onClick={() => void runGraph()}
                      >
                        {running ? "Running LangGraph…" : "Run with LangGraph"}
                      </button>
                      {runSnapshot ? (
                        <button
                          type="button"
                          className="btn small"
                          disabled={running}
                          onClick={() => void reloadCheckpoint()}
                        >
                          Reload checkpoint
                        </button>
                      ) : null}
                    </div>
                    <span className="note-line">
                      {runSnapshot?.checkpoint_id ? (
                        <>
                          Active checkpoint:{" "}
                          <code className="num">{runSnapshot.checkpoint_id.slice(0, 12)}</code>
                        </>
                      ) : (
                        "Checkpointing enabled (MemorySaver)"
                      )}
                    </span>
                  </div>

                  {runError ? <p className="error note-line">{runError}</p> : null}

                  {runSnapshot ? (
                    <div className="wf-snapshot">
                      <div className="wf-snapshot-head">
                        <span
                          className={`state ${
                            runSnapshot.status === "completed"
                              ? "ok"
                              : runSnapshot.status === "awaiting_approval"
                                ? "warn"
                                : runSnapshot.status === "rejected"
                                  ? "bad"
                                  : "run"
                          }`}
                        >
                          {runSnapshot.status.replace(/_/g, " ")}
                        </span>
                        <span className="note-line">
                          Branch: <code className="num">{runSnapshot.branch}</code>
                        </span>
                        <span className="note-line">
                          Sequence: {runSnapshot.sequence.join(" → ")}
                        </span>
                      </div>

                      {runSnapshot.status === "awaiting_approval" ? (
                        <div className="approval">
                          <strong>Human-in-the-loop approval required</strong>
                          <span>
                            Paused at checkpoint{" "}
                            <code className="num">{runSnapshot.checkpoint_id?.slice(0, 12)}</code>.
                          </span>
                          <div className="actions">
                            <button
                              type="button"
                              className="btn primary small"
                              disabled={running}
                              onClick={() => void decideRun(true)}
                            >
                              Approve &amp; resume
                            </button>
                            <button
                              type="button"
                              className="btn small"
                              disabled={running}
                              onClick={() => void decideRun(false)}
                            >
                              Reject
                            </button>
                          </div>
                        </div>
                      ) : null}

                      {runSnapshot.formatted ? <FormattedResult report={runSnapshot.formatted} /> : null}

                      <details className="block" open>
                        <summary>
                          Agent-to-agent messages{" "}
                          <span className="count">{runSnapshot.messages.length}</span>
                        </summary>
                        <ol className="trace">
                          {runSnapshot.messages.map((m, idx) => (
                            <li
                              key={idx}
                              className={
                                m.status === "rejected" || m.status === "denied"
                                  ? "failed"
                                  : "succeeded"
                              }
                            >
                              <div className="row">
                                <span className="mark">
                                  {m.status === "rejected" || m.status === "denied" ? "✗" : "✓"}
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
                    </div>
                  ) : null}
                </section>
              </div>

              <aside className="builder-inspector">
                <section className="panel inspector-box">
                  <h3>Graph &amp; LangGraph settings</h3>
                  <label className="inspector-field">
                    <span>Custom orchestrator name</span>
                    <input
                      type="text"
                      value={orchestratorName}
                      onChange={(ev) => {
                        setOrchestratorName(ev.target.value);
                        persist(nodes, edges, ev.target.value);
                      }}
                    />
                  </label>
                  <label className="inspector-field">
                    <span>Conditional route hint</span>
                    <input
                      type="text"
                      placeholder="auto (or csv, document, compute)"
                      value={routeHint}
                      onChange={(ev) => {
                        setRouteHint(ev.target.value);
                        persist(nodes, edges, orchestratorName, ev.target.value);
                      }}
                    />
                  </label>
                  <label className="inspector-field">
                    <span>Shared initial state payload (JSON)</span>
                    <textarea
                      rows={4}
                      spellCheck={false}
                      value={payloadJson}
                      onChange={(ev) => {
                        setPayloadJson(ev.target.value);
                        persist(nodes, edges, orchestratorName, routeHint, ev.target.value);
                      }}
                    />
                  </label>
                  <label className="option">
                    <input
                      type="checkbox"
                      checked={requireApproval}
                      onChange={(ev) => {
                        setRequireApproval(ev.target.checked);
                        persist(
                          nodes,
                          edges,
                          orchestratorName,
                          routeHint,
                          payloadJson,
                          ev.target.checked
                        );
                      }}
                    />
                    Global human-in-the-loop approval
                  </label>
                </section>

                <section className="panel inspector-box">
                  <h3>
                    {selectedNode
                      ? `Node: ${selectedNode.label}`
                      : selectedEdge
                        ? "Conditional edge"
                        : "Inspector"}
                  </h3>
                  {selectedNode ? (
                    <>
                      <label className="inspector-field">
                        <span>Step label</span>
                        <input
                          type="text"
                          value={selectedNode.label}
                          onChange={(ev) => updateSelectedNode({ label: ev.target.value })}
                        />
                      </label>
                      {selectedNode.kind === "agent" ? (
                        <>
                          <label className="inspector-field">
                            <span>API / Tool integration</span>
                            <select
                              value={currentBinding}
                              onChange={(ev) => {
                                const val = ev.target.value;
                                if (!val) {
                                  updateSelectedNode({ toolId: null, operation: null });
                                  return;
                                }
                                const [toolId, operation] = val.split(".");
                                updateSelectedNode({ toolId, operation });
                              }}
                            >
                              {TOOL_BINDINGS.map((b) => (
                                <option key={b.value} value={b.value}>
                                  {b.label}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="inspector-field">
                            <span>Tool / custom args (JSON)</span>
                            <textarea
                              rows={5}
                              spellCheck={false}
                              value={nodeArgsText}
                              onChange={(ev) => applyNodeArgs(ev.target.value)}
                            />
                          </label>
                          <label className="option">
                            <input
                              type="checkbox"
                              checked={Boolean(selectedNode.requiresApproval)}
                              onChange={(ev) =>
                                updateSelectedNode({ requiresApproval: ev.target.checked })
                              }
                            />
                            Pause for approval on this node
                          </label>
                        </>
                      ) : (
                        <p className="note-line">
                          Orchestrator hub routes outgoing conditional or parallel branches.
                        </p>
                      )}
                    </>
                  ) : selectedEdge ? (
                    <>
                      <p className="note-line">
                        {selectedEdge.from} → {selectedEdge.to}
                      </p>
                      <label className="inspector-field">
                        <span>Route condition (leave blank for parallel)</span>
                        <input
                          type="text"
                          placeholder="e.g. csv, document, compute"
                          value={selectedEdge.condition ?? ""}
                          onChange={(ev) => updateSelectedEdge(ev.target.value)}
                        />
                      </label>
                    </>
                  ) : (
                    <p className="rail-empty">
                      Select any node to bind its API/tool, JSON args, or approval gate, or click a
                      wire to set a conditional route.
                    </p>
                  )}
                </section>
              </aside>
            </div>
          </div>
        </main>
      )}
    </>
  );
}
