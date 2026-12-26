import type { ErrorInfo, RequestRecord, SuggestedGrant, TaskResult } from "./types";

export function short(value: unknown, limit = 4000): string {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return text.length > limit ? `${text.slice(0, limit)}\n... (truncated)` : text;
}

export function formatNumber(v: number): string {
  return Number.isInteger(v)
    ? v.toLocaleString()
    : v.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export function formatValue(v: unknown): string {
  if (typeof v === "number") return formatNumber(v);
  if (typeof v === "string") return v;
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const entries = Object.entries(v as Record<string, unknown>);
    if (
      entries.length &&
      entries.length <= 8 &&
      entries.every(([, x]) => x === null || typeof x !== "object")
    ) {
      return entries.map(([k, x]) => `${k}: ${formatValue(x)}`).join("  ·  ");
    }
  }
  return short(v, 600);
}

export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export function seconds(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}

export function humanize(id: string | undefined): string {
  return (id || "").replace(/[_-]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

export function safeUrl(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

export function errorText(data: unknown, status: number): string {
  if (data && typeof data === "object") {
    const rec = data as { error?: string | { message?: string; code?: string }; detail?: unknown };
    if (rec.error) {
      return typeof rec.error === "string" ? rec.error : rec.error.message || rec.error.code || `Error (HTTP ${status})`;
    }
    if (rec.detail) {
      return typeof rec.detail === "string" ? rec.detail : JSON.stringify(rec.detail);
    }
  }
  return `Request failed (HTTP ${status}).`;
}

const PLAIN_ERRORS: Record<string, string> = {
  no_matching_tool: "None of the tools you can use can do this.",
  permission_denied: "You don't have permission for part of this request.",
  plan_error: "The planner couldn't produce a usable plan. Try rephrasing the request.",
  planner_unavailable: "The planning service is unavailable right now. Try again in a minute.",
  configuration_error: "The server isn't set up for this yet. Ask your administrator.",
  request_not_found: "An earlier message this builds on is no longer available.",
};

export function plainError(error: ErrorInfo | null | undefined): string {
  if (!error) return "Something went wrong.";
  return PLAIN_ERRORS[error.code] || error.message || error.code;
}

export function plainAnswerNote(note: string): string {
  if (/RateLimit/i.test(note)) return "the writing model is busy right now (rate limit). Your results are below.";
  return note;
}

export function grantText(g: SuggestedGrant): string {
  const defaults: Record<string, unknown> = {
    effect: "allow",
    operation: "*",
    tool_id: "*",
    max_access: "read",
    resources: [],
    allow_sensitive: false,
    description: "",
  };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(g)) {
    if (JSON.stringify(v) !== JSON.stringify(defaults[k])) out[k] = v;
  }
  return JSON.stringify(out, null, 2);
}

const CAN_LABELS: [RegExp, string][] = [
  [/^(file\.|data\.tabular)/, "read your uploaded files"],
  [/^code\.python/, "run Python on your data"],
  [/^web\.search/, "search the web"],
];

export function describeCapabilities(capabilityNames: string[]): string[] {
  return CAN_LABELS.filter(([re]) => capabilityNames.some((n) => re.test(n))).map(([, words]) => words);
}

export function canSentence(can: string[]): string {
  if (!can.length) return "";
  const list = can.length > 1 ? `${can.slice(0, -1).join(", ")} and ${can.at(-1)}` : can[0];
  return `Here I can ${list}.`;
}

export const TOOL_WORDS: Record<string, string> = {
  "file_processing.read_csv": "Read CSV",
  "file_processing.read_text": "Read text file",
  "file_processing.list_files": "List files",
  "python_exec.run": "Run Python",
  "web_search.search": "Web search",
};

export const STEP_MARK: Record<string, string> = {
  succeeded: "✓",
  failed: "✗",
  timed_out: "⏱",
  denied: "⛔",
  skipped: "–",
  cancelled: "–",
  awaiting_approval: "⏸",
  running: "◌",
  pending: "○",
};

export function toolWords(toolId?: string, op?: string): string {
  return TOOL_WORDS[`${toolId}.${op}`] || (toolId ? `${toolId}.${op}` : "");
}

export function stepMs(result: TaskResult): number | null {
  if (result.duration_ms != null) return result.duration_ms;
  if (!result.started_at || !result.finished_at) return null;
  const a = Date.parse(result.started_at);
  const b = Date.parse(result.finished_at);
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? b - a : null;
}

export function codeRun(record: RequestRecord): TaskResult | null {
  return record.report?.task_results?.find((r) => r.task_id === "run_code") ?? null;
}

export function outcomeOf(record: RequestRecord): ["ok" | "warn" | "bad" | "run", string, string] {
  const partial = record.report?.status === "partial";
  if (record.code && record.state === "completed") {
    const run = codeRun(record);
    if (!run) return ["ok", "Code written", "not run"];
    return run.status === "succeeded"
      ? ["ok", "Code written", "ran in the sandbox"]
      : ["warn", "Code written", "its run failed"];
  }
  switch (record.state) {
    case "completed":
      if (record.answer_note) return ["warn", "Results ready", "no written answer"];
      if (partial) return ["warn", "Partly completed", "some steps did not finish"];
      return ["ok", record.answer ? "Answered" : "Completed", ""];
    case "awaiting_approval":
      return ["warn", "Waiting for approval", ""];
    case "previewed":
      return ["warn", "Plan ready", "nothing has run yet"];
    case "cancelled":
      return ["bad", "Cancelled", "nothing ran"];
    case "failed":
      return ["bad", "Failed", "no step succeeded"];
    case "rejected":
      return ["bad", "Couldn't run this", ""];
    default:
      return ["run", humanize(record.state), ""];
  }
}

export function numberIn(v: unknown): number | null {
  if (typeof v === "number") return v;
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const nums = Object.values(v as Record<string, unknown>).filter(
      (x): x is number => typeof x === "number"
    );
    return nums.length === 1 ? nums[0] : null;
  }
  return null;
}

const LANG_NAMES: Record<string, string> = {
  javascript: "JavaScript",
  typescript: "TypeScript",
  csharp: "C#",
  cpp: "C++",
  sql: "SQL",
  php: "PHP",
  html: "HTML",
  css: "CSS",
  powershell: "PowerShell",
};

export function languageName(lang: string): string {
  return LANG_NAMES[lang] || humanize(lang);
}

const KW: Record<string, string> = {
  python: "False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case self print",
  c: "auto break case char const continue default do double else enum extern float for goto if int long register return short signed sizeof static struct switch typedef union unsigned void volatile while include define bool true false null nullptr class public private protected virtual new delete this namespace using template typename",
  js: "async await break case catch class const continue debugger default delete do else export extends false finally for function if import in instanceof let new null return super switch this throw true try typeof undefined var void while with yield of interface type enum implements readonly as from public private protected",
  java: "abstract boolean break byte case catch char class const continue default do double else enum extends final finally float for if implements import instanceof int interface long new null package private protected public return short static super switch this throw throws true false try void while var record",
  go: "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var true false nil",
  rust: "as async await break const continue crate else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while",
  sql: "select from where and or not insert into values update set delete create table drop alter join left right inner outer on group by order having limit offset as distinct union all null is in between like case when then else end primary key foreign references index view count sum avg min max",
  shell: "if then else elif fi for while do done case esac in function return local export echo exit set unset readonly shift",
};

const FAMILY: Record<string, [string, string, [string, string] | null, string]> = {
  python: ["python", "#", null, KW.python],
  py: ["python", "#", null, KW.python],
  javascript: ["js", "//", ["/*", "*/"], KW.js],
  typescript: ["js", "//", ["/*", "*/"], KW.js],
  js: ["js", "//", ["/*", "*/"], KW.js],
  ts: ["js", "//", ["/*", "*/"], KW.js],
  java: ["java", "//", ["/*", "*/"], KW.java],
  kotlin: ["java", "//", ["/*", "*/"], KW.java],
  csharp: ["java", "//", ["/*", "*/"], KW.java],
  "c#": ["java", "//", ["/*", "*/"], KW.java],
  c: ["c", "//", ["/*", "*/"], KW.c],
  cpp: ["c", "//", ["/*", "*/"], KW.c],
  "c++": ["c", "//", ["/*", "*/"], KW.c],
  go: ["go", "//", ["/*", "*/"], KW.go],
  rust: ["rust", "//", ["/*", "*/"], KW.rust],
  sql: ["sql", "--", ["/*", "*/"], KW.sql],
  bash: ["shell", "#", null, KW.shell],
  shell: ["shell", "#", null, KW.shell],
  sh: ["shell", "#", null, KW.shell],
  powershell: ["shell", "#", ["<#", "#>"], KW.shell],
};

function escRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export type TokenTuple = ["" | "com" | "str" | "num" | "kw", string];

export function tokenizeCode(code: string, language: string): TokenTuple[] {
  const fam = FAMILY[(language || "").toLowerCase()];
  if (!fam) return [["", code]];
  const [name, line, block, words] = fam;
  const kw = new Set(words.split(" ").map((w) => (name === "sql" ? w.toLowerCase() : w)));
  const parts: string[] = [];
  if (block) parts.push(`${escRe(block[0])}[\\s\\S]*?(?:${escRe(block[1])}|$)`);
  parts.push(`${escRe(line)}[^\\n]*`);
  const strings = name === "python" ? [`"""[\\s\\S]*?(?:"""|$)`, `'''[\\s\\S]*?(?:'''|$)`] : [];
  strings.push(`"(?:\\\\.|[^"\\\\\\n])*"?`, `'(?:\\\\.|[^'\\\\\\n])*'?`);
  if (name === "js" || name === "go" || name === "shell") strings.push("`(?:\\\\.|[^`\\\\])*`?");
  const re = new RegExp(
    `(${parts.join("|")})|(${strings.join("|")})|(\\b\\d[\\d_]*(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b)|([A-Za-z_][\\w]*)`,
    "g"
  );
  const out: TokenTuple[] = [];
  let last = 0;
  for (const m of code.matchAll(re)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push(["", code.slice(last, idx)]);
    const type: TokenTuple[0] = m[1]
      ? "com"
      : m[2]
        ? "str"
        : m[3]
          ? "num"
          : kw.has(name === "sql" ? m[4].toLowerCase() : m[4])
            ? "kw"
            : "";
    out.push([type, m[0]]);
    last = idx + m[0].length;
  }
  if (last < code.length) out.push(["", code.slice(last)]);
  return out;
}
