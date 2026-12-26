import type { AgentDefinition } from "./types";

// Pre-defined agents displayed in the Agent Pocket card catalogue.
// Capabilities map directly to the orchestrator's registered tool capabilities.
export const AGENT_CATALOGUE: AgentDefinition[] = [
  {
    id: "data-analyst",
    code: "01",
    name: "CSV Data Analyst",
    category: "Data & Files",
    role: "Profiles uploaded spreadsheets and prepares clean tabular datasets.",
    features: [
      "Reads and validates CSV columns & rows",
      "Spots missing values and numeric outliers",
      "Produces structured summaries ready for math",
    ],
    capabilities: ["file.list", "file.read.csv", "data.tabular.load"],
  },
  {
    id: "python-quant",
    code: "02",
    name: "Python Quant",
    category: "Code & Compute",
    role: "Executes sandboxed Python calculations for fast, auditable numbers.",
    features: [
      "Calculates averages, medians, growth & deltas",
      "Runs safely inside the isolated Python sandbox",
      "Logs exact inputs, stdout, and execution time",
    ],
    capabilities: ["code.python.execute", "data.compute"],
  },
  {
    id: "doc-reader",
    code: "03",
    name: "Document Reader",
    category: "Data & Files",
    role: "Extracts grounded facts and quotes from text and JSON uploads.",
    features: [
      "Reads plain-text, notes, and JSON files",
      "Cites exact passages in every answer",
      "Keeps file access inside your user folder",
    ],
    capabilities: ["file.read.text", "file.list"],
  },
  {
    id: "code-builder",
    code: "04",
    name: "Code Builder",
    category: "Code & Compute",
    role: "Drafts clean, runnable code shown in an interactive console.",
    features: [
      "Generates functions with clear explanations",
      "Syntax-highlighted console with one-click copy",
      "Tests Python snippets directly in the sandbox",
    ],
    capabilities: ["code.python.execute"],
  },
  {
    id: "receipt-auditor",
    code: "05",
    name: "Receipt Auditor",
    category: "Verification",
    role: "Replays steps deterministically and verifies signed run receipts.",
    features: [
      "Re-runs read & compute steps to detect drift",
      "Cross-checks outputs against recorded hashes",
      "Signs off runs with an Ed25519 receipt",
    ],
    capabilities: ["data.compute"],
  },
  {
    id: "result-formatter",
    code: "06",
    name: "Result Formatter",
    category: "Verification",
    role: "Turns raw JSON execution results into user-friendly summaries and tables.",
    features: [
      "Works on every workflow returning JSON results",
      "Extracts headline metrics, counts, and status lines",
      "Formats nested JSON and row lists into clean views",
    ],
    capabilities: ["data.compute"],
  },
];

export const AGENT_BY_ID = new Map(AGENT_CATALOGUE.map((a) => [a.id, a]));

export const POCKET_CATEGORIES: ("All" | AgentDefinition["category"])[] = [
  "All",
  "Data & Files",
  "Code & Compute",
  "Verification",
];

const POCKET_STORE = "orch.agentPocket";

export function loadPocketFromSession(): string[] {
  try {
    const raw = sessionStorage.getItem(POCKET_STORE);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string" && AGENT_BY_ID.has(id))
      : [];
  } catch {
    return [];
  }
}

export function savePocketToSession(ids: string[]): void {
  try {
    sessionStorage.setItem(POCKET_STORE, JSON.stringify(ids));
  } catch {
    // Ignore private mode storage errors.
  }
}
