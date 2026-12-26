export type RequestState =
  | "pending"
  | "planning"
  | "previewed"
  | "executing"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "rejected"
  | "cancelled";

export type StepStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "failed"
  | "timed_out"
  | "denied"
  | "skipped"
  | "cancelled"
  | "awaiting_approval";

export type AnswerMode = "auto" | "code" | "task";

export interface Principal {
  user_id: string;
  roles: string[];
}

export interface AgentDefinition {
  id: string;
  code: string;
  name: string;
  category: "Data & Files" | "Code & Compute" | "Research" | "Verification";
  role: string;
  features: string[];
  capabilities: string[];
}

export interface SuggestedGrant {
  effect?: string;
  operation?: string;
  tool_id?: string;
  max_access?: string;
  resources?: string[];
  allow_sensitive?: boolean;
  description?: string;
}

export interface DenialExplanation {
  message: string;
  how_to_request: string;
  suggested_grant?: SuggestedGrant | null;
}

export interface ErrorInfo {
  code: string;
  message?: string;
  details?: {
    explanation?: DenialExplanation;
    explanations?: DenialExplanation[];
    stdout?: string;
    traceback?: string;
    [key: string]: unknown;
  };
}

export interface PlanTask {
  task_id: string;
  description?: string;
  capability?: string;
  depends_on?: string[];
  inputs?: Record<string, unknown>;
}

export interface Plan {
  tasks: PlanTask[];
}

export interface SearchResultItem {
  title?: string;
  url: string;
  source?: string;
  published_at?: string;
  snippet?: string;
}

export interface TaskOutput {
  result?: unknown;
  results?: SearchResultItem[];
  stdout?: string;
  [key: string]: unknown;
}

export interface TaskResult {
  task_id: string;
  status: StepStatus;
  tool_id?: string;
  operation?: string;
  started_at?: string;
  finished_at?: string;
  duration_ms?: number | null;
  deduplicated?: boolean;
  output?: TaskOutput | null;
  error?: ErrorInfo | null;
}

export interface ExecutionReport {
  status: string;
  task_results?: TaskResult[];
  uncertainty?: string[];
}

export interface EvidenceItem {
  id: string;
  kind: string;
  label: string;
  task_id: string;
  url?: string;
  published_at?: string;
  text: string;
}

export interface ClaimItem {
  statement: string;
  status: "supported" | "unverified" | "uncited";
  evidence?: string[];
  note?: string;
}

export interface GroundedAnswerData {
  text: string;
  claims?: ClaimItem[];
  evidence?: EvidenceItem[];
  gaps?: string[];
  model?: string;
  cites_inline?: boolean;
}

export interface CodeAnswerData {
  code: string;
  filename: string;
  language: string;
  explanation?: string;
  syntax_ok?: boolean | null;
  syntax_error?: string;
  run_note?: string;
  model?: string;
}

export interface StageTiming {
  stage: string;
  duration_ms: number;
}

export interface ReceiptData {
  sequence: number;
  signature?: string | null;
  key_id?: string | null;
  [key: string]: unknown;
}

export interface PreviewStep {
  task_id: string;
  description?: string;
  tool_id?: string;
  tool_name?: string;
  operation?: string;
  resource?: string | null;
  resource_pending?: boolean;
  depends_on: string[];
  expected_ms?: number;
  needs_approval?: boolean;
}

export interface PreviewData {
  steps: PreviewStep[];
  reads: string[];
  writes: string[];
  approvals: string[];
  notes: string[];
  expected_ms?: number;
  cost?: number;
}

export interface WorkflowRef {
  workflow_id?: string;
  name: string;
}

export interface RequestRecord {
  request_id: string;
  user_id?: string;
  text: string;
  state: RequestState;
  plan?: Plan | null;
  report?: ExecutionReport | null;
  answer?: GroundedAnswerData | null;
  answer_note?: string | null;
  code?: CodeAnswerData | null;
  error?: ErrorInfo | null;
  stages?: StageTiming[];
  receipt?: ReceiptData | null;
  preview?: PreviewData | null;
  workflow?: WorkflowRef | null;
  context?: string[];
  unsupported?: string[];
  pending_approvals?: Record<string, string>;
}

export interface ApprovalDetails {
  approval_id?: string;
  tool_id: string;
  operation: string;
  resource?: string | null;
  args_preview: string;
}

export interface ReplayStep {
  task_id: string;
  outcome: "identical" | "differs" | "failed" | "not_rerun" | string;
  original_ms?: number | null;
  replay_ms?: number | null;
  note?: string;
  changed?: string[];
}

export interface ReplayData {
  verdict: "identical" | "differs" | "incomplete";
  steps: ReplayStep[];
  policy_changed?: boolean;
  receipt_matches_record?: boolean;
  note: string;
}

export interface WorkflowParameter {
  name: string;
  default: string | number | boolean;
  description?: string;
}

export interface WorkflowRecord {
  workflow_id: string;
  name: string;
  status: "approved" | "pending_review" | "rejected" | "retired" | string;
  created_by: string;
  runs?: number;
  review_note?: string;
  parameters?: WorkflowParameter[];
  tasks?: { task_id: string }[];
}

export interface ProgressEvent {
  type:
    | "planner_retry"
    | "planned"
    | "executing"
    | "task_started"
    | "task_retry"
    | "task_finished"
    | "approval_needed"
    | "replanning"
    | "coding"
    | "coded"
    | "answering"
    | "finished";
  tasks?: string[];
  task_id?: string;
  tool?: string;
  operation?: string;
  attempt?: number;
  status?: StepStatus;
  deduplicated?: boolean;
  duration_ms?: number | null;
  error?: string;
  failed?: string[];
  runnable?: boolean;
  language?: string;
}

export interface TurnProgress {
  phase: string;
  tasks: {
    task_id: string;
    status: StepStatus;
    info: string;
    ms: string;
    divider?: boolean;
  }[];
  elapsedSec: number;
}

export interface ConversationTurn {
  id: string;
  number: number;
  text: string;
  files: string[];
  agents: AgentDefinition[];
  status: "ok" | "warn" | "bad" | "run";
  progress: TurnProgress | null;
  record: RequestRecord | null;
  httpStatus: number;
  localError?: string | null;
}

export interface ApiResponse<T = unknown> {
  ok: boolean;
  status: number;
  data: T | null;
}
