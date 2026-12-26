"use client";

import { useCallback, useEffect, useState } from "react";
import { AGENT_BY_ID, loadPocketFromSession, savePocketToSession } from "@/lib/agents";
import { fetchDevSessionKey, storedKeyGet, storedKeySet, verifyKey } from "@/lib/api";
import type { AgentDefinition, Principal } from "@/lib/types";
import {
  loadWhiteboard,
  PREDEFINED_WORKFLOWS,
  saveWhiteboard,
  type PredefinedWorkflow,
  type WorkflowEdge,
  type WorkflowNode,
} from "@/lib/workflows";
import { SignInView } from "@/components/SignInView";
import { TopBar } from "@/components/TopBar";
import { WhiteboardCanvas } from "@/components/WhiteboardCanvas";

function buildPocketBoard(agentIds: string[]): { nodes: WorkflowNode[]; edges: WorkflowEdge[]; orchestratorName: string } {
  const orch: WorkflowNode = {
    id: "orch",
    kind: "orchestrator",
    label: "Custom Orchestrator",
    subtitle: "Runs your connected agents",
    x: 36,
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
      x: 312 + col * 256,
      y: 36 + row * 132,
    });
  });
  return { nodes, edges: [], orchestratorName: "Custom Orchestrator" };
}

export default function WorkflowsPage() {
  const [booting, setBooting] = useState(true);
  const [me, setMe] = useState<Principal | null>(null);
  const [pocket, setPocket] = useState<string[]>([]);
  const [tab, setTab] = useState<"predefined" | "whiteboard">("predefined");

  const [orchestratorName, setOrchestratorName] = useState("Custom Orchestrator");
  const [nodes, setNodes] = useState<WorkflowNode[]>([]);
  const [edges, setEdges] = useState<WorkflowEdge[]>([]);

  const finishSignIn = useCallback(async (key: string): Promise<boolean> => {
    const principal = await verifyKey(key);
    if (!principal) return false;
    setMe(principal);
    storedKeySet(key);
    const loadedPocket = loadPocketFromSession();
    setPocket(loadedPocket);

    const savedBoard = loadWhiteboard();
    if (savedBoard) {
      setNodes(savedBoard.nodes);
      setEdges(savedBoard.edges);
      setOrchestratorName(savedBoard.orchestratorName || "Custom Orchestrator");
    } else {
      const initial = buildPocketBoard(loadedPocket);
      setNodes(initial.nodes);
      setEdges(initial.edges);
      setOrchestratorName(initial.orchestratorName);
    }

    if (typeof window !== "undefined" && window.location.search.includes("tab=whiteboard")) {
      setTab("whiteboard");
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

  function updateBoard(nextNodes: WorkflowNode[], nextEdges: WorkflowEdge[], nextOrch = orchestratorName) {
    setNodes(nextNodes);
    setEdges(nextEdges);
    setOrchestratorName(nextOrch);
    saveWhiteboard({ nodes: nextNodes, edges: nextEdges, orchestratorName: nextOrch });
  }

  function handleLoadPocket() {
    const fresh = loadPocketFromSession();
    setPocket(fresh);
    const board = buildPocketBoard(fresh);
    updateBoard(board.nodes, board.edges, board.orchestratorName);
  }

  function openPredefinedOnBoard(wf: PredefinedWorkflow) {
    // Also place this workflow's agents into the user's pocket for easy editing.
    setPocket(wf.agentIds);
    savePocketToSession(wf.agentIds);
    updateBoard(wf.nodes, wf.edges, wf.orchestratorName);
    setTab("whiteboard");
  }

  function signOut() {
    setMe(null);
    setPocket([]);
    savePocketToSession([]);
    storedKeySet(null);
  }

  return (
    <>
      <TopBar active="workflows" pocketCount={pocket.length} me={me} onSignOut={signOut} />
      {booting ? (
        <main className="boot">Loading Workflows…</main>
      ) : !me ? (
        <SignInView onSignIn={finishSignIn} />
      ) : (
        <main className="wf-page">
          <div className="wf-inner">
            <header className="pocket-head">
              <div>
                <h1>Workflows</h1>
                <p>
                  Choose a pre-defined workflow with its own orchestrator, or wire the agents from
                  your pocket on the whiteboard.
                </p>
              </div>
              <div className="wf-tabs" role="tablist" aria-label="Workflow views">
                <button
                  type="button"
                  role="tab"
                  className="filter-pill"
                  aria-selected={tab === "predefined"}
                  onClick={() => setTab("predefined")}
                >
                  Pre-defined ({PREDEFINED_WORKFLOWS.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  className="filter-pill"
                  aria-selected={tab === "whiteboard"}
                  onClick={() => setTab("whiteboard")}
                >
                  Whiteboard builder
                </button>
              </div>
            </header>

            {tab === "predefined" ? (
              <div className="wf-grid">
                {PREDEFINED_WORKFLOWS.map((wf) => (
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
                      <ul className="agent-features">
                        {wf.agentIds.map((id) => {
                          const agent = AGENT_BY_ID.get(id);
                          return <li key={id}>{agent ? agent.name : id}</li>;
                        })}
                      </ul>
                    </div>
                    <div className="agent-card-foot">
                      <button
                        type="button"
                        className="btn small primary"
                        onClick={() => openPredefinedOnBoard(wf)}
                      >
                        Open on whiteboard
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <section className="wf-board-section">
                {pocket.length === 0 ? (
                  <div className="callout">
                    <strong>Your pocket is empty</strong>
                    <p>
                      Pick agents on the <a href="/pockets">Agent Pocket</a> page first, then click{" "}
                      <b>Load pocket</b> to wire them here.
                    </p>
                  </div>
                ) : null}
                <WhiteboardCanvas
                  nodes={nodes}
                  edges={edges}
                  orchestratorName={orchestratorName}
                  pocketCount={pocket.length}
                  onChange={(n, e) => updateBoard(n, e)}
                  onLoadPocket={handleLoadPocket}
                />
              </section>
            )}
          </div>
        </main>
      )}
    </>
  );
}
