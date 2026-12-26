"use client";

import { useRef, useState, type PointerEvent } from "react";
import { topologicalOrder, type WorkflowEdge, type WorkflowNode } from "@/lib/workflows";

const NODE_W = 216;
const NODE_H = 88;
const CANVAS_W = 1040;
const CANVAS_H = 440;

interface WhiteboardCanvasProps {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  orchestratorName: string;
  onChange: (nodes: WorkflowNode[], edges: WorkflowEdge[]) => void;
  onLoadPocket: () => void;
  pocketCount: number;
}

export function WhiteboardCanvas({
  nodes,
  edges,
  orchestratorName,
  onChange,
  onLoadPocket,
  pocketCount,
}: WhiteboardCanvasProps) {
  const boardRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<{
    id: string;
    offsetX: number;
    offsetY: number;
  } | null>(null);
  const [pendingFrom, setPendingFrom] = useState<string | null>(null);

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const order = topologicalOrder(nodes, edges);
  const hasCycle = nodes.length > 0 && order.length < nodes.length;

  function startDrag(ev: PointerEvent<HTMLDivElement>, node: WorkflowNode) {
    if ((ev.target as HTMLElement).closest("button")) return;
    const rect = boardRef.current?.getBoundingClientRect();
    if (!rect) return;
    ev.currentTarget.setPointerCapture(ev.pointerId);
    setDragging({
      id: node.id,
      offsetX: ev.clientX - rect.left - node.x,
      offsetY: ev.clientY - rect.top - node.y,
    });
  }

  function moveDrag(ev: PointerEvent<HTMLDivElement>) {
    if (!dragging || !boardRef.current) return;
    const rect = boardRef.current.getBoundingClientRect();
    const x = Math.max(12, Math.min(CANVAS_W - NODE_W - 12, Math.round(ev.clientX - rect.left - dragging.offsetX)));
    const y = Math.max(12, Math.min(CANVAS_H - NODE_H - 12, Math.round(ev.clientY - rect.top - dragging.offsetY)));
    onChange(
      nodes.map((n) => (n.id === dragging.id ? { ...n, x, y } : n)),
      edges
    );
  }

  function endDrag() {
    setDragging(null);
  }

  function handleOutPort(nodeId: string) {
    setPendingFrom((prev) => (prev === nodeId ? null : nodeId));
  }

  function handleInPort(targetId: string) {
    if (!pendingFrom || pendingFrom === targetId) {
      setPendingFrom(null);
      return;
    }
    const exists = edges.some((e) => e.from === pendingFrom && e.to === targetId);
    if (!exists) {
      const nextEdge: WorkflowEdge = {
        id: `e-${pendingFrom}-${targetId}-${Date.now()}`,
        from: pendingFrom,
        to: targetId,
      };
      onChange(nodes, [...edges, nextEdge]);
    }
    setPendingFrom(null);
  }

  function removeEdge(edgeId: string) {
    onChange(
      nodes,
      edges.filter((e) => e.id !== edgeId)
    );
  }

  function removeNode(nodeId: string) {
    const target = nodeMap.get(nodeId);
    if (!target || target.kind === "orchestrator") return;
    onChange(
      nodes.filter((n) => n.id !== nodeId),
      edges.filter((e) => e.from !== nodeId && e.to !== nodeId)
    );
    if (pendingFrom === nodeId) setPendingFrom(null);
  }

  function clearWires() {
    onChange(nodes, []);
    setPendingFrom(null);
  }

  function autoChain() {
    if (nodes.length < 2) return;
    const orch = nodes.find((n) => n.kind === "orchestrator");
    const agents = nodes.filter((n) => n.kind === "agent");
    const nextEdges: WorkflowEdge[] = [];
    if (orch && agents.length > 0) {
      nextEdges.push({ id: `auto-0`, from: orch.id, to: agents[0].id });
    }
    for (let i = 0; i < agents.length - 1; i++) {
      nextEdges.push({ id: `auto-${i + 1}`, from: agents[i].id, to: agents[i + 1].id });
    }
    onChange(nodes, nextEdges);
    setPendingFrom(null);
  }

  function edgePath(from: WorkflowNode, to: WorkflowNode) {
    const x1 = from.x + NODE_W;
    const y1 = from.y + NODE_H / 2;
    const x2 = to.x;
    const y2 = to.y + NODE_H / 2;
    const dx = Math.max(48, Math.abs(x2 - x1) * 0.5);
    return {
      d: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`,
      mx: (x1 + x2) / 2,
      my: (y1 + y2) / 2,
    };
  }

  return (
    <div className="wb-shell">
      <div className="wb-toolbar">
        <div className="wb-toolbar-group">
          <button type="button" className="btn small primary" onClick={onLoadPocket}>
            Load pocket ({pocketCount})
          </button>
          <button type="button" className="btn small" disabled={nodes.length < 2} onClick={autoChain}>
            Auto-connect
          </button>
          <button type="button" className="btn small" disabled={edges.length === 0} onClick={clearWires}>
            Clear wires
          </button>
        </div>
        <div className="wb-hint">
          {pendingFrom
            ? `Select an In port to connect from ${nodeMap.get(pendingFrom)?.label ?? pendingFrom}`
            : "Drag cards to arrange. Click Out, then In to wire steps."}
        </div>
      </div>

      <div className="wb-scroll">
        <div
          ref={boardRef}
          className="wb-canvas"
          style={{ width: `${CANVAS_W}px`, height: `${CANVAS_H}px` }}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <svg
            className="wb-wires"
            width={CANVAS_W}
            height={CANVAS_H}
            viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`}
            aria-label="Workflow connections"
          >
            {edges.map((e) => {
              const from = nodeMap.get(e.from);
              const to = nodeMap.get(e.to);
              if (!from || !to) return null;
              const { d, mx, my } = edgePath(from, to);
              return (
                <g key={e.id} className="wb-wire-group">
                  <path d={d} className="wb-wire" />
                  <circle
                    cx={mx}
                    cy={my}
                    r={10}
                    className="wb-wire-del"
                    role="button"
                    tabIndex={0}
                    aria-label={`Remove connection from ${from.label} to ${to.label}`}
                    onClick={() => removeEdge(e.id)}
                  />
                  <text x={mx} y={my + 4} textAnchor="middle" className="wb-wire-del-x">
                    ×
                  </text>
                </g>
              );
            })}
          </svg>

          {nodes.map((node) => {
            const isOutActive = pendingFrom === node.id;
            const canReceive = Boolean(pendingFrom && pendingFrom !== node.id);
            return (
              <div
                key={node.id}
                className={`wb-node${node.kind === "orchestrator" ? " orchestrator" : ""}${
                  dragging?.id === node.id ? " dragging" : ""
                }`}
                style={{ left: `${node.x}px`, top: `${node.y}px`, width: `${NODE_W}px`, height: `${NODE_H}px` }}
                onPointerDown={(ev) => startDrag(ev, node)}
              >
                <div className="wb-node-head">
                  <span className="wb-node-kind">
                    {node.kind === "orchestrator" ? "Orchestrator" : "Agent"}
                  </span>
                  {node.kind === "agent" ? (
                    <button
                      type="button"
                      className="wb-node-rm"
                      aria-label={`Remove ${node.label}`}
                      onClick={() => removeNode(node.id)}
                    >
                      ×
                    </button>
                  ) : null}
                </div>
                <div className="wb-node-body">
                  <b>{node.label}</b>
                  <span>{node.subtitle}</span>
                </div>

                {node.kind === "agent" ? (
                  <button
                    type="button"
                    className={`wb-port wb-port-in${canReceive ? " ready" : ""}`}
                    title="Connect into this step"
                    aria-label={`Input port for ${node.label}`}
                    onClick={() => handleInPort(node.id)}
                  >
                    In
                  </button>
                ) : null}

                <button
                  type="button"
                  className={`wb-port wb-port-out${isOutActive ? " active" : ""}`}
                  title="Start connection from this step"
                  aria-label={`Output port for ${node.label}`}
                  onClick={() => handleOutPort(node.id)}
                >
                  Out
                </button>
              </div>
            );
          })}
        </div>
      </div>

      <footer className="wb-order">
        <b>{orchestratorName}</b>
        {hasCycle ? (
          <span className="wb-order-warn">Cycle detected — remove a wire so steps can run in order.</span>
        ) : order.length === 0 ? (
          <span className="wb-order-empty">No steps on the whiteboard yet.</span>
        ) : (
          <ol className="wb-order-list">
            {order.map((id, i) => (
              <li key={id}>
                <span className="num">{String(i + 1).padStart(2, "0")}</span>{" "}
                {nodeMap.get(id)?.label ?? id}
              </li>
            ))}
          </ol>
        )}
      </footer>
    </div>
  );
}
