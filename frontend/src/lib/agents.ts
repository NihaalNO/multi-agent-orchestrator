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
    id: "web-researcher",
    code: "03",
    name: "Web Researcher",
    category: "Research",
    role: "Gathers live benchmarks, news, and industry context from the web.",
    features: [
      "Searches current web sources via Tavily",
      "Deduplicates overlapping URLs automatically",
      "Returns clickable citations with dates",
    ],
    capabilities: ["web.search"],
  },
  {
    id: "doc-reader",
    code: "04",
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
    code: "05",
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
    id: "fact-checker",
    code: "06",
    name: "Fact Checker",
    category: "Verification",
    role: "Cross-checks claims against evidence and flags discrepancies.",
    features: [
      "Detects conflicting or stale tool results",
      "Verifies every headline number against evidence",
      "Signs off runs with an Ed25519 receipt",
    ],
    capabilities: ["web.search", "data.compute"],
  },
];

export const AGENT_BY_ID = new Map(AGENT_CATALOGUE.map((a) => [a.id, a]));

export const POCKET_CATEGORIES: ("All" | AgentDefinition["category"])[] = [
  "All",
  "Data & Files",
  "Code & Compute",
  "Research",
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
