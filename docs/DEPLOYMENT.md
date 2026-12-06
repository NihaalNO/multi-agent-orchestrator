# Deployment and operations

## Quick start (Docker)

> CI (`.github/workflows/ci.yml`) builds and smoke-tests this image on every push to `main` and
> every pull request. The `docker compose` flow below has not been run end to end by hand.
> The image expects `/config/policy.json` and `/config/principals.json` to be mounted and will not
> start without them.

```powershell
Copy-Item .env.example .env                      # then set ANTHROPIC_API_KEY
Copy-Item config\policy.example.json config\policy.json
Copy-Item config\principals.example.json config\principals.json
docker compose run --rm orchestrator python -m orchestrator hash-key --generate   # once per user
docker compose run --rm orchestrator python -m orchestrator check-config
docker compose up -d
```

Put each generated hash in `config/principals.json` and give the key to its user. Uploads and the
audit log live in `./data`; the policy and principals are mounted read-only from `./config`. The
port is bound to `127.0.0.1` — expose it through a reverse proxy that terminates TLS.

## Without Docker

```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements.lock
.\.venv\Scripts\python -m pip install --no-deps .
.\.venv\Scripts\python -m orchestrator check-config
.\.venv\Scripts\python -m orchestrator serve --host 127.0.0.1 --port 8000
```

`requirements.lock` pins every runtime dependency, including the optional provider SDKs (Gemini,
and `openai` for Groq/Ollama); installing from it reproduces the tested set. A plain
`pip install .` supports Anthropic only; add `".[gemini]"` and/or `".[openai-compat]"` for the others.

## Command line

| Command | Purpose |
|---|---|
| `python -m orchestrator serve [--host] [--port] [--proxy-headers]` | run the API with JSON logging. Refuses to start (exit 1, readable errors) if the settings, policy or principals cannot be loaded. Use `--proxy-headers` only behind a proxy you control. |
| `python -m orchestrator hash-key` | hash a key typed at a hidden prompt (or piped on stdin) |
| `python -m orchestrator hash-key --generate` | create a new random key and print it with its hash |
| `python -m orchestrator check-config` | load settings, policy and principals; print errors and warnings; exit 1 on errors |
| `python -m orchestrator policy simulate <proposed.json>` | re-check recent requests under a proposed policy file; see [Testing a policy change](#testing-a-policy-change) |
| `python -m orchestrator policy explain <user> <tool> <operation> [--resource R \| --input JSON]` | allowed or denied, why, and the grant that would allow it |
| `python -m orchestrator plugin new \| check \| run` | create, check and run tool plugins; see [PLUGINS.md](PLUGINS.md) |

`check-config` warns about the common mistakes: no principals (nobody can log in), no grants
(everything denied), no admin or approver, example placeholder hashes still present, and a Claude
planner without credentials. A Gemini planner or search backend without `GEMINI_API_KEY` (or
`GOOGLE_API_KEY`) is an **error**, not a warning: unlike `ant auth login` for Claude, Google's SDK
has no sign-in fallback, so the server would not start.

## Configuration

All settings are environment variables. Invalid values stop the server at startup with a
`configuration_error`.

| Variable | Default | Meaning |
|---|---|---|
| `ORCH_ENVIRONMENT` | `development` | free-form label shown by `check-config` |
| `ORCH_MAX_CONCURRENCY` | `8` | tool calls running at once, across all requests |
| `ORCH_MAX_RETRIES_CAP` | `3` | ceiling over every tool's own `max_retries` |
| `ORCH_HEALTH_CHECK_TIMEOUT_S` | `5` | a health check slower than this marks the tool unhealthy |
| `ORCH_RETRY_BASE_DELAY_S` | `0.2` | first retry delay; doubles per attempt, with jitter |
| `ORCH_RETRY_MAX_DELAY_S` | `5` | longest delay between retries |
| `ORCH_IDEMPOTENCY_TTL_S` | `86400` | how long a non-idempotent call's result is remembered for duplicate protection |
| `ORCH_EXECUTION_DEADLINE_S` | unset | time limit for a whole plan; unfinished tasks are cancelled |
| `ORCH_FILE_TOOL_ROOT` | `data/uploads` | the only folder the file tool can read |
| `ORCH_PYTHON_EXEC_TIMEOUT_S` | `10` | Python snippets are killed after this |
| `ORCH_PYTHON_SANDBOX` | `auto` | `auto`: WebAssembly sandbox when available, else a plain subprocess (startup warning); `wasm`: refuse to start without the sandbox (recommended in production); `subprocess`: never sandbox |
| `ORCH_PYTHON_WASM_DIR` | `data/wasi/python-3.15.2` | CPython WASI build (`python.wasm` + `lib/`), fetched and checksum-verified by `scripts/fetch_python_wasm.py` |
| `ORCH_PYTHON_MEMORY_MB` | `256` | memory cap for sandboxed Python (WebAssembly only) |
| `ORCH_UPLOAD_MAX_BYTES` | `5242880` (5 MB) | largest accepted upload; matches the file tool's read limit, since a bigger file could not be read |
| `ORCH_UPLOAD_EXTENSIONS` | `csv,txt,md,json` | comma-separated file types accepted by `PUT /files`; text types must be UTF-8 |
| `ORCH_SEARCH_BACKEND` | `none` | `none`: no web search tool. `anthropic`: Claude's server-side web search. `gemini`: Gemini with Google Search grounding. `tavily`: Tavily's search API (key in `TAVILY_API_KEY`, from https://app.tavily.com/). All are billed per search by the provider |
| `ORCH_TAVILY_SEARCH_DEPTH` | `basic` | Tavily only: `basic` (1 credit per search), `advanced` (2 credits, more relevant chunks), `fast`, `ultra-fast` |
| `ORCH_SEARCH_MODEL` | provider default | model used for web search (`claude-opus-5-5` / `gemini-3.8-flash`) |
| `ORCH_SEARCH_MAX_USES` | `3` | searches Claude may run for one web search call (1–10; Anthropic only) |
| `ORCH_LLM_PROVIDER` | `anthropic` | `anthropic` (Claude), `gemini` (Google Gemini), `groq`, `ollama`, `openai` (any OpenAI-compatible endpoint) or `rule_based` (offline, deterministic) |
| `ORCH_LLM_MODEL` | provider default | planner model: `claude-opus-5-5` (Anthropic), `gemini-3.8-flash` (Gemini), `openai/gpt-oss-120b` (Groq; `openai/gpt-oss-20b` is faster but makes more plan mistakes), `gpt-oss:20b` (Ollama). Llama: `llama-3.3-70b-versatile` on Groq, `llama3.3` on Ollama; **required** for `openai` (the model name the endpoint serves) |
| `ORCH_LLM_BASE_URL` | provider default | Groq/Ollama/OpenAI-compatible endpoint override, e.g. `http://gpu-box:11434/v1` for a remote Ollama, `https://ollama.com/v1` for Ollama's cloud, or `http://localhost:8000/v1` for a vLLM server. For `openai`, `OPENAI_BASE_URL` is used when this is unset (default `https://api.openai.com/v1`) |
| `ORCH_MAX_REPLANS` | `1` | when a run fails because of the plan (code error, wrong field, bad input) on read/compute steps, show the planner the errors and result *shapes* and run its corrected plan, up to this many times. Costs one planner call each; `0` disables; never used for writes, permissions or approvals |
| `ORCH_LLM_MAX_OUTPUT_TOKENS` | `4096` | Groq/Ollama output budget per plan, reasoning included. Groq counts it against your tokens-per-minute limit (8,000 on its on-demand tier), so prompt + budget must stay under that |
| `ORCH_RECEIPTS` | `auto` | every finished request gets a hash-chained receipt (hashes, ids and statuses; no data). `off` disables them |
| `ORCH_RECEIPT_KEY_PATH` | unset | Ed25519 private key (PEM) that signs receipts; create it with `python -m orchestrator receipt-key --out <path>`. Unset: receipts are chained but unsigned (startup warning) |
| `ORCH_ANSWERS` | `auto` | grounded answers: after the tools run, the planner's provider writes an answer that cites the tool results and code checks every claim. `auto`: on for Groq/Ollama planners; `off`: deterministic summary only. Sends tool outputs (computed values, search snippets, file text; never raw CSV rows) to the provider |
| `ORCH_LLM_JSON_MODE` | `auto` | Groq/Ollama output mode. `auto`: schema-enforced output where the provider supports it for the model (Groq: gpt-oss and a few others; local Ollama: any model), otherwise JSON mode with the schema in the instructions. `json_schema` / `json_object` force one |
| `ORCH_LLM_EFFORT` | `medium` | `low` / `medium` / `high` / `xhigh` / `max` (Anthropic only) |
| `ORCH_LLM_API_KEY` | unset | key for the planner's provider (and web search when it uses the same provider). Otherwise each SDK reads its own: `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` / `ant auth login`, or `GEMINI_API_KEY` / `GOOGLE_API_KEY` (Google's SDK prefers `GOOGLE_API_KEY` if both are set), `GROQ_API_KEY`, `OPENAI_API_KEY` (OpenAI-compatible; not needed for a local server), `OLLAMA_API_KEY` (Ollama's cloud only). Tavily search always uses `TAVILY_API_KEY` |
| `ORCH_PLUGIN_DIR` | unset | folder of tool plugin folders (`plugin.json` + one module each), loaded at startup and on `POST /admin/plugins/reload`; unset loads none. Plugins run in-process with the server's rights: install only code you have reviewed. See [PLUGINS.md](PLUGINS.md) |
| `ORCH_PLUGIN_MAX_TIMEOUT_S` | `60` | a plugin whose operation declares a longer timeout is refused |
| `ORCH_PLUGIN_MAX_OUTPUT_BYTES` | `1048576` | ceiling over every plugin's own `limits.max_output_bytes`; larger outputs fail the step |
| `ORCH_PLUGIN_WORKERS` | `4` | calls one plugin may run at once; a call stuck past its timeout keeps its slot until it returns |
| `ORCH_POLICY_PATH` | unset | grants file; unset → everything denied |
| `ORCH_PRINCIPALS_PATH` | unset | API-key principals; unset → nobody authenticates |
| `ORCH_ADMIN_ROLE` | `admin` | role name for administration |
| `ORCH_APPROVER_ROLE` | `approver` | role name for deciding approvals |
| `ORCH_APPROVAL_TTL_S` | `3600` | approvals expire after this |
| `ORCH_STATE_PATH` | unset (Docker: `/data/state/orchestrator.db`) | SQLite file for requests, approvals and duplicate protection, so they survive restarts. Unset → kept in memory and lost on restart |
| `ORCH_AUDIT_LOG_PATH` | unset | append audit events as JSON lines to this file |
| `ORCH_AUDIT_TO_LOG` | `false` | also write audit events to the application log (stdout) |
| `ORCH_LOG_LEVEL` | `info` | `debug` / `info` / `warning` / `error` |

## Testing a policy change

Before replacing the policy file, see what the new one would do to real traffic:

```powershell
python -m orchestrator policy simulate config/policy.proposed.json
```

```
This change would allow 14 more requests and block 2. 3 requests could not be re-checked.
grants: 1 added, 1 removed; 497 of 500 recent requests re-checked

NEWLY BLOCKED     9f3c… bob 2026-12-04 10:12 (allowed -> denied)  'average revenue in shared/q1.csv'
    load [file_processing.read_csv on file:shared/q1.csv]: allowed -> denied: no grant covers the resource …
```

It reads the current policy, principals and past requests from `ORCH_POLICY_PATH`,
`ORCH_PRINCIPALS_PATH` and `ORCH_STATE_PATH` (or `--policy`, `--principals`, `--state`), registers
the same tools the server would (web search with an offline stand-in, plugins from
`ORCH_PLUGIN_DIR`), and re-checks the last `--limit` requests (500) under both policies. It is
safe to run next to a live server: it only reads the state file, runs no tool and calls no LLM.
`--json` prints the full report; `--include-unchanged` lists every request. The same report is
available to admins as `POST /admin/policy/simulate` ([API.md](API.md#post-adminpolicysimulate)).

To answer "why can't Alice do this?":

```powershell
python -m orchestrator policy explain alice file_processing read_csv --resource file:shared/restricted/pay.csv
```

```
DENIED  alice (roles: analyst) may not use file_processing.read_csv on file:shared/restricted/pay.csv: denied by rule for role:analyst: …
why:    A rule for role:analyst blocks file_processing.read_csv on file:shared/restricted/pay.csv: ...except shared/restricted.
fix:    This is blocked on purpose. Ask an admin if you need an exception.
```

Users see the same explanation in the chat and in the request record when they are denied,
with the narrowest grant that would allow the call ([API.md](API.md#permission-denials-explain-themselves)).

## Monitoring and logging

| Signal | Where |
|---|---|
| Liveness | `GET /health` (public); the Docker `HEALTHCHECK` uses it |
| Application logs | stdout, one JSON object per line (`ts`, `level`, `logger`, `message`) |
| Audit trail | `ORCH_AUDIT_LOG_PATH` (JSONL), optionally mirrored to stdout. Every registration, routing decision, permission decision, approval transition, task start/finish/retry, conflict and request outcome, with request/execution/task ids. Values under secret-looking keys are redacted. |
| Metrics | `GET /admin/metrics`: request states and p50/p95 latency; per tool: call count, statuses, success rate, retries, p50/p95/max latency; conflict counts by kind and outcome |
| Per request | the record's `stages` (time spent planning, executing, resolving) and per-task durations |

Worth alerting on: a tool's success rate dropping, `planner_unavailable` rejections, rising p95
latency, approvals piling up (`GET /approvals`), and `requires_review` requests.

Metrics are in-memory and reset on restart. Exporting them to OpenTelemetry/Prometheus is a
planned extension; the audit stream they are built from is already durable if
`ORCH_AUDIT_LOG_PATH` is set.

## Durable state and restarts

With `ORCH_STATE_PATH` set (the Docker image sets it to `/data/state/orchestrator.db`), request
records, approvals and duplicate-protection records are kept in a SQLite file, so a restart or
redeploy keeps them:

- **Pending approvals** stay pending and can still be approved, then resumed with
  `POST /requests/{id}/resume`; finished tasks are reused, not re-run.
- **Idempotency keys** keep working: re-sending a request with the same `Idempotency-Key` after a
  restart returns the original request.
- **Requests that were running** when the process stopped are marked `failed` with
  `interrupted_by_restart` on the next start. They are **not** re-run automatically: a half-finished
  request may already have had side effects. Re-submit them if appropriate.

The file contains request text, tool outputs and approval previews: protect it like the audit log
(it is created owner-only on Linux). Back it up by copying it while the service is stopped, or with
`sqlite3 orchestrator.db ".backup backup.db"` while running. A database written by a newer version
of the orchestrator is refused at startup rather than misread; `check-config` reports this too.
Metrics and the per-resource write locks stay in memory: they reset on restart by design.

## Scaling

Run **one instance**. The SQLite file and the in-process locks around requests and writes are for
a single process; a second replica must not share the file, and would not see the first one's
in-flight calls. Scaling out needs a shared database plus a distributed lock (for example
PostgreSQL and Redis), deliberately deferred until it is needed.

## Security checklist

- [ ] TLS in front of the service; the container binds to localhost only.
- [ ] Every API key generated with `hash-key --generate`; only hashes stored; placeholder hashes removed.
- [ ] A receipt signing key (`receipt-key --out /config/receipt-key.pem`, mounted read-only, `ORCH_RECEIPT_KEY_PATH` set), kept out of backups that leave your control; publish `GET /receipts/public-key` to auditors. Keep `ORCH_STATE_PATH` set so the receipt chain survives restarts.
- [ ] Grants are minimal; sensitive operations go through approvers who are not the requesters.
- [ ] `.env` and the real `config/*.json` are not committed (both are gitignored).
- [ ] **Python runs in the WebAssembly sandbox** (`ORCH_PYTHON_SANDBOX=wasm`, set in the Docker
      image): no host files except a read-only standard library, no network, memory and time caps.
      With `subprocess` (or `auto` when the sandbox is missing) code can read files the service
      account can read and use the network; grant `python_exec` only to trusted users then.
- [ ] The file tool is limited to `ORCH_FILE_TOOL_ROOT`; keep nothing sensitive there.
- [ ] Every plugin in `ORCH_PLUGIN_DIR` was reviewed before installing (it runs with the server's
      file and network access), the folder is writable by the operator only, `check-config` warns about
      no refused plugins, and grants name each plugin's operations and resources narrowly.
- [ ] The chat page (`/ui`) is public static content; it needs a valid API key for everything it
      does. Serve it over TLS like the API, since users paste their key into it.
- [ ] Upload grants are scoped (e.g. `file:users/{user_id}/*`) so users cannot read or overwrite
      each other's files; only admins write to shared folders.
- [ ] Rotate a key by replacing its hash and restarting; remove a user by deleting their entry.
