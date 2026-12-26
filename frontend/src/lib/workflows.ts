import type { AgentDefinition } from "./types";

export interface WorkflowEdge {
  id: string;
  from: string; // node id
  to: string; // node id
  condition?: string | null;
}

export interface WorkflowNode {
  id: string;
  kind: "orchestrator" | "agent";
  agentId?: string;
  label: string;
  subtitle: string;
  x: number;
  y: number;
  toolId?: string | null;
  operation?: string | null;
  args?: Record<string, unknown>;
  requiresApproval?: boolean;
}

export interface PredefinedWorkflow {
  id: string;
  code: string;
  name: string;
  orchestratorName: string;
  orchestratorRole: string;
  description: string;
  agentIds: AgentDefinition["id"][];
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export const PREDEFINED_WORKFLOWS: PredefinedWorkflow[] = [
  {
    id: "csv-revenue-report",
    code: "W1",
    name: "CSV Revenue Pipeline",
    orchestratorName: "Tabular Orchestrator",
    orchestratorRole: "Loads CSV schema, delegates Python aggregation, and verifies receipt.",
    description:
      "Reads an uploaded CSV file, runs summary statistics in the Python sandbox, audits the run, and formats results into a clean report.",
    agentIds: ["data-analyst", "python-quant", "receipt-auditor", "result-formatter"],
    nodes: [
      { id: "orch", kind: "orchestrator", label: "Tabular Orchestrator", subtitle: "Routes & authorizes steps", x: 24, y: 150 },
      { id: "n-csv", kind: "agent", agentId: "data-analyst", label: "CSV Data Analyst", subtitle: "file.read.csv", x: 268, y: 56 },
      { id: "n-py", kind: "agent", agentId: "python-quant", label: "Python Quant", subtitle: "data.compute", x: 268, y: 244 },
      { id: "n-aud", kind: "agent", agentId: "receipt-auditor", label: "Receipt Auditor", subtitle: "Ed25519 receipt", x: 516, y: 150 },
      { id: "n-fmt", kind: "agent", agentId: "result-formatter", label: "Result Formatter", subtitle: "JSON → readable report", x: 752, y: 150 },
    ],
    edges: [
      { id: "e1", from: "orch", to: "n-csv" },
      { id: "e2", from: "n-csv", to: "n-py" },
      { id: "e3", from: "n-py", to: "n-aud" },
      { id: "e4", from: "n-aud", to: "n-fmt" },
    ],
  },
  {
    id: "document-brief",
    code: "W2",
    name: "Document Extraction Sheet",
    orchestratorName: "Document Orchestrator",
    orchestratorRole: "Scopes file access to your folder and verifies every extracted fact.",
    description:
      "Inspects plain-text and JSON uploads, extracts structured passages, and produces a signed verification record.",
    agentIds: ["doc-reader", "receipt-auditor"],
    nodes: [
      { id: "orch", kind: "orchestrator", label: "Document Orchestrator", subtitle: "Permission-checked reader", x: 40, y: 140 },
      { id: "n-doc", kind: "agent", agentId: "doc-reader", label: "Document Reader", subtitle: "file.read.text", x: 320, y: 140 },
      { id: "n-aud", kind: "agent", agentId: "receipt-auditor", label: "Receipt Auditor", subtitle: "Hash chain check", x: 600, y: 140 },
    ],
    edges: [
      { id: "e1", from: "orch", to: "n-doc" },
      { id: "e2", from: "n-doc", to: "n-aud" },
    ],
  },
  {
    id: "code-sandbox-run",
    code: "W3",
    name: "Sandboxed Code Check",
    orchestratorName: "Execution Orchestrator",
    orchestratorRole: "Coordinates code drafting and isolated WebAssembly Python execution.",
    description:
      "Drafts runnable Python code, executes it in the sandbox, and logs stdout and timing under a signed receipt.",
    agentIds: ["code-builder", "python-quant", "receipt-auditor"],
    nodes: [
      { id: "orch", kind: "orchestrator", label: "Execution Orchestrator", subtitle: "Sandbox scheduler", x: 36, y: 150 },
      { id: "n-code", kind: "agent", agentId: "code-builder", label: "Code Builder", subtitle: "code.python.execute", x: 310, y: 60 },
      { id: "n-quant", kind: "agent", agentId: "python-quant", label: "Python Quant", subtitle: "data.compute", x: 310, y: 240 },
      { id: "n-aud", kind: "agent", agentId: "receipt-auditor", label: "Receipt Auditor", subtitle: "Replay & receipt", x: 590, y: 150 },
    ],
    edges: [
      { id: "e1", from: "orch", to: "n-code" },
      { id: "e2", from: "orch", to: "n-quant" },
      { id: "e3", from: "n-code", to: "n-aud" },
      { id: "e4", from: "n-quant", to: "n-aud" },
    ],
  },
  {
    id: "full-data-desk",
    code: "W4",
    name: "Full Data Desk Pipeline",
    orchestratorName: "Desk Orchestrator",
    orchestratorRole: "Runs file readers in parallel, feeds compute, then audits the full graph.",
    description:
      "Combines CSV analysis, document reading, Python computation, and receipt auditing in one parallel workflow.",
    agentIds: ["data-analyst", "doc-reader", "python-quant", "receipt-auditor"],
    nodes: [
      { id: "orch", kind: "orchestrator", label: "Desk Orchestrator", subtitle: "Parallel DAG runner", x: 32, y: 150 },
      { id: "n-csv", kind: "agent", agentId: "data-analyst", label: "CSV Data Analyst", subtitle: "file.read.csv", x: 280, y: 44 },
      { id: "n-doc", kind: "agent", agentId: "doc-reader", label: "Document Reader", subtitle: "file.read.text", x: 280, y: 256 },
      { id: "n-py", kind: "agent", agentId: "python-quant", label: "Python Quant", subtitle: "data.compute", x: 536, y: 150 },
      { id: "n-aud", kind: "agent", agentId: "receipt-auditor", label: "Receipt Auditor", subtitle: "Ed25519 receipt", x: 786, y: 150 },
    ],
    edges: [
      { id: "e1", from: "orch", to: "n-csv" },
      { id: "e2", from: "orch", to: "n-doc" },
      { id: "e3", from: "n-csv", to: "n-py" },
      { id: "e4", from: "n-doc", to: "n-py" },
      { id: "e5", from: "n-py", to: "n-aud" },
    ],
  },
];

const WHITEBOARD_STORE = "orch.whiteboard";

export interface SavedWhiteboard {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  orchestratorName: string;
  routeHint?: string;
  payloadJson?: string;
  requireApproval?: boolean;
}

export function loadWhiteboard(): SavedWhiteboard | null {
  try {
    const raw = sessionStorage.getItem(WHITEBOARD_STORE);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedWhiteboard;
    if (!Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveWhiteboard(board: SavedWhiteboard): void {
  try {
    sessionStorage.setItem(WHITEBOARD_STORE, JSON.stringify(board));
  } catch {
    // Ignore private mode storage errors.
  }
}

export function topologicalOrder(nodes: WorkflowNode[], edges: WorkflowEdge[]): string[] {
  const ids = new Set(nodes.map((n) => n.id));
  const indeg = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const id of ids) {
    indeg.set(id, 0);
    adj.set(id, []);
  }
  for (const e of edges) {
    if (!ids.has(e.from) || !ids.has(e.to)) continue;
    adj.get(e.from)!.push(e.to);
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  }
  const queue = [...indeg.entries()].filter(([, d]) => d === 0).map(([id]) => id);
  const order: string[] = [];
  while (queue.length) {
    const cur = queue.shift()!;
    order.push(cur);
    for (const next of adj.get(cur) ?? []) {
      const nd = (indeg.get(next) ?? 1) - 1;
      indeg.set(next, nd);
      if (nd === 0) queue.push(next);
    }
  }
  return order;
}
