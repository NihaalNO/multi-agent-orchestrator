# Architecture — Multi-Tool Orchestrator Agent

This document is the analysis and design response to the project seed specification
(`docs/SPEC.md`). It defines the component boundaries, the dependency order between
components, the data contracts they exchange, and the decisions taken where the
specification left room for interpretation.

---

## 1. Guiding constraint: intelligence vs. authority

The specification's core rule is that the LLM *proposes* and the engine *decides*.
This is enforced structurally, not by convention:

| Concern | Owner | Trust level |
|---|---|---|
| Understanding the request, proposing a plan, interpreting results | Planner (LLM or rule-based) | **Untrusted** — output is a proposal |
| Validating the plan, binding tools, checking permissions, scheduling | Orchestrator core (deterministic Python) | Trusted |
| Performing one declared operation | Tool adapter | Trusted to do only what it declares |
| Validating, de-duplicating, reconciling outputs | Result processor | Trusted |

Consequences that the code enforces:

1. A planner returns an `ExecutionPlan` that the orchestrator **re-validates from scratch**
   (tool exists, operation exists, operation actually provides the requested capability,
   dependencies exist, graph is acyclic, inputs match the operation's JSON Schema).
2. Permissions are evaluated by the `PermissionPolicy` using only the authenticated
   `Principal` and the operation's *registered* metadata — never fields the LLM wrote.
   An LLM cannot raise an operation's access level, mark it non-sensitive, or attach
   roles to the principal, because none of those values come from the plan. The
   **resource** being checked (e.g. `file:reports/q1.csv`) is derived by the tool adapter
   from the call's actual arguments (`ToolAdapter.resource_for`), so a plan cannot claim
   to touch one file while reading another.
3. Permission is checked in layers: the planner's catalog only lists operations the principal
   could ever use; the router only selects candidates permitted for each task's inputs; the
   bound plan is authorized task by task; and the execution engine re-checks permission
   immediately before each invocation
   (not only at planning time), so a plan that was valid when built but is no longer
   authorized (tool disabled, grant revoked) is still stopped.

---

## 2. Components and dependency order

```
            contracts + errors            (pure data, no behaviour)
                    │
        ┌───────────┼──────────────┐
        ▼           ▼              ▼
   observability  registry ◄── tool adapters (base class)
     (audit)        │
        │     ┌─────┼──────────────┐
        │     ▼     ▼              ▼
        │  router  permissions   result validation
        │     │     │              │
        │     ▼     ▼              ▼
        │   planner → execution engine → conflict resolution
        │                 │
        │                 ▼
        │           DAG scheduler
        │                 │
        └────────► orchestrator facade ◄── API layer (FastAPI)
```

Build order follows the arrows: nothing depends on a component built after it.
This is also why the roadmap puts the registry (Phase 02) before routing (03),
and permissions (04) before the scheduler (05) — the engine cannot be written
without both.

### Component summary

| # | Component | Module | Responsibility | Depends on |
|---|---|---|---|---|
| A | API layer | `orchestrator.api` | HTTP entry point, request validation, admin endpoints | facade |
| B | Orchestrator core | `orchestrator.core` | Runs the 12-stage lifecycle end-to-end | all below |
| C | Tool registry | `orchestrator.registry` | Register / discover / enable / disable / health-check tools; schema validation | contracts, adapters |
| D | Router | `orchestrator.routing` | Capability → candidate (tool, operation); scoring; plan validation | registry |
| E | Permission manager | `orchestrator.permissions` | Deterministic RBAC + operation-level + resource-scoped decisions, approvals | contracts |
| F | Execution engine | `orchestrator.execution.engine` | Validate input → authorize → invoke with timeout/retry → validate output | registry, permissions, audit |
| G | Scheduler | `orchestrator.execution.scheduler` | DAG layering, concurrency limits, dependency gating, cancellation | engine |
| H | Conflict resolution | `orchestrator.resolution` | Duplicates, contradictions, staleness, source priority, escalation | contracts |
| I | Observability | `orchestrator.observability` | Structured audit events, secret redaction | contracts |

---

## 3. Core data contracts

All contracts are immutable Pydantic v2 models in `orchestrator.contracts`.

### 3.1 Tool metadata (`ToolSpec`)

A tool exposes one or more **operations**. Capabilities, schemas, and permission
requirements are declared **per operation**, because the spec's permission matrix is
operation-level (GitHub *read repo* vs. *create issue* are the same tool, different rights).

```
ToolSpec
  tool_id            unique, ^[a-z][a-z0-9_]*$
  name, description, version
  transport          inprocess | http | mcp       (execution method)
  endpoint           optional URL for non-inprocess transports
  constraints        ExecutionConstraints
  reliability        0..1  (source priority for routing + conflict resolution)
  operations[]       OperationSpec

OperationSpec
  name
  capabilities[]     e.g. "web.search", "data.compute", "file.read"
  input_schema       JSON Schema (validated with jsonschema, Draft 2020-12)
  output_schema      JSON Schema
  access             read | write | execute | admin   (required permission level)
  sensitive          true → explicit human approval required
  idempotent         false → duplicate-execution protection applies
  timeout_s          optional override of tool default

ExecutionConstraints
  timeout_s, max_retries, max_concurrency, cost, expected_latency_ms, isolation
```

Runtime state (enabled flag, health) is **not** part of `ToolSpec`: the spec is what a tool
*declares*; `ToolState` is what the orchestrator *observes*. Mixing them would let a tool
declare itself healthy.

### 3.2 Adapters (`ToolAdapter`)

```python
class ToolAdapter(ABC):
    spec: ToolSpec
    async def op_<operation_name>(self, args: dict, ctx: ExecutionContext) -> dict
    async def health_check(self) -> bool
```

Each declared operation must have a matching `op_<name>` coroutine; the registry rejects
adapters that declare an operation they don't implement. Adding a tool = writing one
adapter class and registering it. No orchestrator code changes.

### 3.3 Plans (`ExecutionPlan`, `TaskSpec`)

```
TaskSpec
  task_id
  capability          what is needed (always set)
  tool_id/operation   optional binding proposed by planner; router fills or validates
  inputs              dict; values may be {"$ref": "<task_id>.<dot.path>"}
  depends_on[]        explicit deps; $ref targets are merged in automatically
  resource            optional resource identifier, used for scoping + write-locking
```

`ExecutionPlan.layers()` returns a deterministic topological layering (Kahn's algorithm);
tasks in the same layer have no dependency on each other and may run concurrently.
Cycles raise `PlanCycleError`.

### 3.4 Results (`TaskResult`, `ExecutionReport`)

`TaskResult` carries status (`succeeded | failed | denied | awaiting_approval | skipped |
cancelled | timed_out`), output, structured `ErrorInfo(code, message, recoverable)`,
attempts, and timings. `ExecutionReport` aggregates task results, detected `Conflict`s and
an overall status of `succeeded | partial | failed`. Partial is first-class: the report
says which parts are missing rather than hiding them.

### 3.5 Permissions

```
Principal          user_id, roles           (from API-key authentication, never from the LLM)
PermissionGrant    subject (role:x | user:y) → tool_id (or *) → operation (or *)
                   effect allow|deny, max_access, resource globs, allow_sensitive
PermissionDecision allowed, requires_approval, provisional, reason, matched_grant
ApprovalRequest    one sensitive call: user, request, task, tool, op, resource,
                   SHA-256 of canonical args, status, expiry, decided_by
```

Evaluation order: matching deny rules win → allow rules must cover the registered access level
and the adapter-derived resource → sensitive operations additionally need `allow_sensitive` and
then a human approval → otherwise **deny**. Resource globs match case-insensitively so deny rules
cannot be sidestepped by case on case-insensitive filesystems. When a resource depends on an
upstream output, resource-scoped rules match *provisionally* and the engine must re-check with
the real value.

Approvals are decided only by the approver role, never by the requester, expire after a TTL, are
single-use, and are bound to the exact arguments by digest — approving one call cannot authorize
a different one.

### 3.6 Errors

One hierarchy rooted at `OrchestratorError`, each with a stable `code` and a `recoverable`
flag. The engine's retry policy reads only `recoverable` — timeouts and transient tool
errors retry; validation, permission, and not-found errors never do. This is what prevents
infinite or pointless retry loops (spec §6.1).

---

## 4. Execution lifecycle mapping

| Spec stage | Where it happens |
|---|---|
| 1 Request intake | `POST /requests` → `Orchestrator.submit()` (validation, idempotency key, request record) |
| 2 Intent analysis, 3 Decomposition | `Planner.plan()` (LLM or rule-based) |
| 4 Capability discovery, 5 Tool selection | `CapabilityRouter.route()` (via `RoutingService.plan_and_route()`) |
| 6 Permission validation | `PermissionPolicy.check()` at plan time **and** before each invoke |
| 7 Execution planning | `ExecutionPlan` dependency graph (`layers()` for inspection; the scheduler uses a ready queue) |
| 8 Tool execution | `DagScheduler.execute()` → `ExecutionEngine.run_task()` |
| 9 Result validation | engine output-schema check; failures and their skipped dependents are reported per task |
| 10 Conflict resolution | `ConflictResolver.resolve(plan, report)` → conflicts, reconciled values, uncertainty notes |
| 11 Aggregation, 12 Response | `Orchestrator` stores a `RequestRecord`: plan, routing, authorization, resolved report, summary, stage timings |

---

## 5. Decisions where the spec left room

| Decision | Choice | Reason |
|---|---|---|
| Orchestration framework | Plain `asyncio` DAG scheduler, **no LangGraph** for the MVP | Spec §4 and §13.7 favour the simplest thing that works. Our graph is a static DAG built per request; LangGraph's value (cyclic agent loops, checkpointing) isn't needed yet. Revisit if we add iterative re-planning. |
| Schema format | JSON Schema, validated with `jsonschema` | Works for in-process, HTTP and MCP tools alike (MCP tools already publish JSON Schema). Pydantic models can emit it via `model_json_schema()`. |
| Persistence | In-memory registry, copy-on-write snapshots | Spec says add PostgreSQL/Redis only when required. Readers always see a consistent snapshot. |
| LLM provider | **Anthropic, `claude-opus-5-5`** by default; **Google Gemini, `gemini-3.8-flash`**, **Groq** and **Ollama** as alternatives (`ORCH_LLM_PROVIDER=gemini|groq|ollama`; Llama models run via Groq or Ollama); `RuleBasedPlanner` offline. All behind the `Planner` protocol | A second provider removes the dependency on one vendor's account. Prompt, output schema and parser live in `routing/llm_common.py`, so every provider is held to the same contract and adding one means writing only its API call and error mapping. |
| Groq and Ollama integration | One `OpenAICompatPlanner` over their OpenAI-compatible endpoints (the `openai` SDK used as an HTTP client), configured by a `ProviderProfile` each | Two providers for the cost of one implementation. Structured output is chosen per provider and model: schema-enforced where supported, otherwise JSON mode with the schema in the instructions; the shared parser and the router validate either way. |
| Meta's API | Not a provider | It now serves Meta's Muse models, not Llama; Llama models are reachable through Groq and Ollama. |
| Gemini integration | Interactions API (`client.aio.interactions.create`), `store=False`, optional `[gemini]` extra | The API Google now documents; `store=False` keeps user requests off Google's servers; the extra keeps default installs lean. |
| Planner output format | Structured outputs (`output_config.format` JSON Schema); task inputs as a JSON *string* | The reply is guaranteed to parse; inputs vary per tool, so they are validated against the real operation schema by the router instead of in the LLM schema. |
| Code in plans | A dedicated `code` field per task, merged into the task's inputs by the shared parser | Code nested inside `inputs_json` needs two levels of JSON escaping; in live runs models over-escaped it (literal `
`) or crammed it onto one line. A separate field needs one level, and comes back as ordinary multi-line source. |
| Planner refusals | Server-side refusal fallbacks enabled (`fallbacks="default"`, beta `server-side-fallback-2026-07-01`) | A safety-classifier decline is retried on a fallback model in the same call; a final refusal becomes a `PlanError`. |
| Planner effort | `medium` (configurable via `ORCH_LLM_EFFORT`) | Opus 5.5's default; planning is short structured output. Raise if plan quality needs it. |
| Untrusted plan handling | Router re-verifies every proposed binding; invalid ones are overridden with a recorded reason | A hallucinated or injected tool name can never be executed; the audit log shows the override. |
| API auth | Hashed API keys mapped to principals (`ORCH_PRINCIPALS_PATH`); `admin` / `approver` roles | Simple, deterministic and default-deny (no principals → nobody authenticates). JWT/OAuth can replace `ApiKeyAuthenticator` later without touching policy code. |
| Policy storage | JSON grant file (`ORCH_POLICY_PATH`), loaded at startup | Reviewable in version control; no database needed yet. No file → no grants → everything denied. |
| Approval storage | Pluggable `ApprovalStore`: in-memory by default, SQLite with `ORCH_STATE_PATH` | Pending approvals survive restarts once a state file is configured; tests and quick runs need no database. |
| Python sandbox | CPython compiled for WASI, run in wasmtime (`IsolationLevel.WASM`): read-only stdlib at `/lib`, empty scratch `/tmp`, no network or host environment, memory cap, time limit by epoch interruption, output capped as written. One compiled module per process; a fresh instance per run. Fallback: subprocess (`python -I`), selected by `ORCH_PYTHON_SANDBOX` | WebAssembly gives a real boundary without Docker, on every OS including Windows, and is testable in CI. Cost: standard library only. A subprocess is **not** a security boundary, so `auto` warns when it falls back and `wasm` refuses to start without the sandbox. |
| Scheduling strategy | Ready queue: a task starts when its own dependencies succeed | Layer-by-layer execution would make every task wait for the slowest task of the previous layer. |
| Retry safety | Non-idempotent operations retry only on `TransientToolError`, never after a timeout | After a timeout the write may already have happened; retrying could apply it twice. |
| Duplicate protection | Idempotency key (per request) → non-idempotent calls run once per (user, key, tool, op, args) for the TTL; only successes are cached | Covers client double-submits and concurrent duplicates. Two identical non-idempotent calls inside one plan under one key also run once — the conservative choice. |
| Write coordination | In-process per-resource `asyncio` locks | Enough for a single process. Multiple orchestrator processes would need a distributed lock (Redis), deferred per spec §4. |
| What gets compared | Only tasks the planner put in the same `compare_group`, identical calls, and URL-keyed result lists | Comparing arbitrary outputs of different tasks would invent conflicts between answers to different questions. The planner marks deliberate cross-checks; it cannot use the field to affect permissions or tool choice. |
| Resolution policy order | normalization → majority (≥3 sources) → recency → source priority, configurable | Cheapest certain fix first; registered reliability is the weakest evidence, so it comes last and needs a clear margin (0.2). |
| Unresolvable conflicts | Escalated with every candidate; the value is reported as `None` | Spec §2.5: never silently fabricate a resolution. `ExecutionReport.requires_review` tells the caller a human should look. |
| Request records | `RequestStore` (in-memory) or `SqliteRequestStore` with `ORCH_STATE_PATH`; one record per request, updated in place on resume | SQLite from the standard library: no server, no new dependency, one file to back up. Requests found `running` at startup are marked failed, never silently re-run, because they may have had side effects. |
| Durable state engine | SQLite (WAL, `synchronous=NORMAL`), synchronous calls on the event loop, schema version in `PRAGMA user_version` | Each call is one indexed row read or write, far below a millisecond, so a thread hop would cost more than it saves. A newer schema is refused instead of misread. Single instance only; PostgreSQL + Redis is the path to scale out. |
| Metrics source | Derived from audit events by an `AuditSink` | One source of truth: metrics can never disagree with the audit log. |
| Result summary | Deterministic text built from the report | Reproducible and testable; an LLM summary can be layered on later without changing the record shape. |
| Search results from Claude | Only structured `web_search_tool_result` blocks (titles, URLs, dates) and citation quotes (snippets); the model's prose is ignored | The search tool must report what the web returned, not what a model wrote; a hallucinated URL is impossible by construction. |
| Default web search | Not registered without a real backend | A tool that always returns nothing would turn "not searched" into "nothing found". The gap is reported as a caveat instead. |
| File uploads | `PUT /files/{path}` with a raw streamed body; permission target `uploads` separate from the file tool; `{user_id}` placeholders in grant patterns | No extra dependency (multipart needs one) and the size cap is enforced while bytes arrive. A separate target means plans can never write files. Placeholders give per-user folders with one grant instead of one per user. Uploads stage in a hidden folder and commit atomically (hard link / exclusive create), so racing uploads cannot silently replace each other. |
| Receipts | Each finished request gets a receipt of hashes, ids and statuses (question, policy, plan, per-step argument and output hashes, approvals and approvers, answer and claim statuses, earlier receipts used), chained by sequence number and previous-receipt hash and signed with Ed25519 when a key is configured; stored with the requests (SQLite) | Proof that can be shown to an auditor or customer without revealing data, checked offline with only the public key. Reusing the approval argument hash ties the receipt to the exact call that was approved. Chaining makes deletion and rewriting detectable, not just edits. |
| Replay | `POST /requests/{id}/replay` re-runs the stored plan (no planner) with a fresh idempotency key under current permissions; read/execute, non-sensitive steps only, so writes and approval-gated steps (and their dependents) are never repeated. Each step is compared with the original output, ignoring per-run fields; the report adds receipt-vs-record and policy-change checks | Answers "would this still give the same answer?" for audits and regression checks. Skipping the planner isolates tool and data drift; the safe-step rule (shared with re-planning) means a replay can never repeat a side effect. |
| Conversation memory | A follow-up sends earlier request ids (`context`, max 5). Each must be the caller's own completed request (admins get no exception). The planner sees them as R1… (question, answer, output shapes, single-value results) and references values with `{"$ref": "@R1.task.path"}`; the scheduler resolves those from the stored records at run time, also on resume. Referenced values become answer evidence | Values flow by reference, not by the LLM retyping them, so a follow-up is as checkable as a first request. The client holds the conversation (no new server state or migration); ownership is checked on every use, so ids are not capabilities. |
| Plan previews | `preview: true` stops after routing and authorization; code builds the preview (steps, tools, resources from the adapters' `resource_for`, approvals, expected time along the slowest path, declared cost). Running it applies narrow edits (drop steps with their dependents, replace literal inputs; no new references), then routes and authorizes again and never re-plans | People see exactly what will run before it runs, in terms code can vouch for. Re-checking at run time means the policy in force then decides, and an edit cannot widen access; not re-planning means the approved plan is the one that runs. |
| Saved workflows | A fully successful request's plan is saved, reviewed by an admin other than its author (like approvals), then rerun from the routing stage with no planner and no answer writer, under the runner's permissions; optional typed parameters change one top-level literal input. Stored in SQLite; receipts carry `workflow_sha256` | Reruns become deterministic, cheaper and more reliable than asking the LLM again, without becoming a way around policy: review guards what the steps do, routing and permissions guard who runs them. Excluding plans that use conversation context keeps a workflow self-contained. |
| Code answers | A request for code (detected by a strict verb-and-noun pattern, or forced with `mode: code`) is written by the planner's provider as structured output (language, file, code, explanation, runnable). Code strips fences and compiles Python without running it; Python that compiles becomes a one-step plan through the router, permission check and sandbox. Other languages are shown, not run | Code is an answer people read and copy, so it gets a console, not a paragraph. Running it through the ordinary plan path keeps one permission and audit trail for every execution; the writer cannot run anything itself. The pattern is strict so analyses "using Python" stay analyses. |
| Grounded answers | After a completed run, the planner's provider (Groq/Ollama) writes the answer from numbered evidence built from the results, citing ids; code then checks that each cited id exists and every number in a claim appears in its cited evidence, and marks each claim checked / unverified / no evidence. A failure never fails the request | Users want an answer in words, but an LLM answer is untrusted text. Making it cite evidence and checking the numbers mechanically keeps the rule "the LLM proposes, code decides": nothing it states is shown as fact unless code could match it to a tool output. CSV rows are not sent; counts only in the audit log. |
| Re-planning on errors | After plan-caused, non-recoverable failures of read/compute steps, the planner gets the errors plus result *shapes* and returns a corrected plan, which goes through routing, authorization and execution again; identical steps are reused. At most `ORCH_MAX_REPLANS` times | Plans are written before data is seen, so first plans guess (found in the first live runs). Restricting it to side-effect-free steps means a re-plan can never repeat a write; shapes instead of values keep data out of the extra LLM call. |
| Unreadable plan output | When an LLM planner's output cannot be read as a plan (off-schema, or a task's `inputs_json` is not valid JSON), routing asks the planner once more with the parse error as feedback (`PlanOutputError`, same `plan_error` code). Refusals and provider errors are not retried | Model output is not deterministic; in live Groq runs several plans had a malformed `inputs_json` and were fine on the next try. Nothing has run yet, so a retry is always safe. |
| Denial explanations | The policy attaches a `DenialExplanation` to every denial: its kind, a plain sentence naming the caller's own grants, and the narrowest grant that would allow exactly that call (this user, tool, operation, access level, resource), or none for deny rules and a plugin's scope. Router, authorization and the engine's final check carry it into the error details; the summary and chat show it. Only tools the caller can use somewhere, or that one of their grants names, are explained | A denial should say what to ask for, not just "no". Suggesting a user-scoped grant for the exact call keeps the advice minimal: an admin can widen it deliberately. Keeping hidden tools unmentioned preserves the rule that the catalog never reveals tools a user cannot use. |
| Policy simulation | `policy_sim.simulate` re-checks stored requests under the current and a proposed grant list with the same registry, principals and planned steps; rejected requests keep the planner's plan (`proposed_plan`) so they can be re-checked; capability-only steps try every available provider, as the router does. Exposed as `POST /admin/policy/simulate` and `policy simulate` (which reads the request store without crash recovery, so it is safe beside a running server) | Policy changes are where access mistakes happen. Replaying real traffic through the deterministic policy gives an exact, cheap answer ("allow 14 more, block 2") with no LLM and no side effects. Requests the planner could not plan for lack of visible tools are reported as not re-checkable rather than guessed. |
| Tool plugins | Operator-installed folders in `ORCH_PLUGIN_DIR` (`plugin.json` + one module), loaded at startup and on admin reload. The manifest repeats each operation's capabilities, access level and approval flag, declares a resource scope and an output limit; the loader refuses a plugin whose code differs from its manifest, whose module lies outside its folder, or which claims a capability another tool serves. Calls go through `PluginTool`: a daemon thread per call with its own event loop, at most `ORCH_PLUGIN_WORKERS` per plugin, output measured as strict JSON, resources outside the scope denied through the `ToolAdapter.out_of_scope` hook in `PermissionManager.check` | Developers extend the platform without core changes, and the operator reviews one file to see what a plugin can do. Trusted in-process code was chosen over a subprocess or WebAssembly because plugins need ordinary libraries (the WASM runtime has the standard library only) and the audience is the operator's own developers. **Limits:** not a sandbox (plugin code has the process's file and network access and shares its memory); a thread stuck past its timeout cannot be killed and holds a worker slot until it returns; CPU-bound plugin code competes for the interpreter lock. A per-plugin subprocess or container is the prerequisite for third-party plugins. See [PLUGINS.md](PLUGINS.md#trust-model-and-limits). |
| Plugin contract | `orchestrator.plugin_api` re-exports what plugins may use; `CONTRACT_VERSION` (major.minor) with the major named in each manifest; a snapshot test of the surface | A breaking change cannot land unnoticed, and a plugin built for another major is refused with a clear reason instead of failing on a user's request. |
| Approval timing | Approvals are requested and consumed at execution time, with resolved arguments | The approved digest must match the exact arguments, which may depend on upstream outputs unknown at plan time. |

---

## 6. Open questions (need a decision before the phase that uses them)

1. ~~LLM provider~~ — decided: Anthropic (Claude Opus 5.5).
2. ~~Web search backend~~ — decided: Anthropic's server-side web search
   (`AnthropicSearchBackend`, opt-in via `ORCH_SEARCH_BACKEND=anthropic`). Other providers remain a
   single `SearchBackend` class.
3. **Python isolation strength**: resolved in Phase 09 with a WebAssembly sandbox (see §5).
   Container execution remains an option if third-party packages are ever needed.

---

## 7. Repository layout

```
src/orchestrator/
  config.py                 Settings (env-driven)
  errors.py                 Error hierarchy
  contracts/                Pydantic data contracts
    tools.py  plan.py  results.py  permissions.py  context.py
  observability/audit.py    Audit log + redaction
  registry/registry.py      Dynamic tool registry
  tools/base.py             ToolAdapter base class
  plugin_api.py             the frozen plugin contract (CONTRACT_VERSION)
  policy_sim.py             policy simulation over stored requests
  plugins/                  manifest, loader, PluginTool wrapper, test harness, scaffold
  tools/…                   web_search, python_exec, file_processing  (Phase 03)
  routing/                  router + planners                         (Phase 03)
  permissions/              policy engine + approvals                 (Phase 04)
  execution/                engine, DAG scheduler, $ref resolution,
                            idempotency store, resource locks        (Phase 05)
  resolution/               conflict detection + resolution policies  (Phase 06)
  core.py                   Orchestrator facade, request store        (Phase 07)
  observability/metrics.py  latency/reliability metrics from audit events
  api/app.py                FastAPI application
  __main__.py               CLI: serve, hash-key, check-config        (Phase 08)
  observability/logging.py  JSON logging to stdout                    (Phase 08)
tests/                      pytest, mirrors src layout; docs/CLI/example checks
examples/                   runnable workflows (MVP, custom tool, approvals); plugins/currency
config/                     example policy and principals
docs/                       SPEC, ARCHITECTURE, ROADMAP, API, TOOLS, DEPLOYMENT
Dockerfile, docker-compose.yml, requirements.lock, .github/workflows/ci.yml
```
