# Agent-Network

[![CI](https://github.com/NihaalNO/multi-agent-orchestrator/actions/workflows/ci.yml/badge.svg)](https://github.com/NihaalNO/multi-agent-orchestrator/actions/workflows/ci.yml)
![Python](https://img.shields.io/badge/python-3.11%2B-blue)
![Next.js](https://img.shields.io/badge/Next.js-15-black)
![LangGraph](https://img.shields.io/badge/orchestration-LangGraph-orange)

**A network-based ecosystem for AI Agents to communicate and work together.**

Agents on their own sit in silos — outputting incompatible formats, losing context, and skipping permission checks. **Agent-Network** connects them through a deterministic **LangGraph** orchestrator with shared state, default-deny permissions, parallel execution, human-in-the-loop checkpoints, and readable reports.

---

## Highlights

| Capability | What it does |
|---|---|
| **LangGraph A2A engine** | Runs explicit agent-to-agent graphs (`src/orchestrator/langgraph_orchestrator.py`) with conditional routing, parallel fan-out/fan-in, shared state reducers, checkpointing (`MemorySaver`), HITL `interrupt` / `Command(resume=...)` approvals, and custom handlers. |
| **Agent Pocket (`/pockets`)** | Waterproof notebook catalogue showcasing all specialist agents with category logos, capabilities, and an add-to-cart pocket before building a workflow. |
| **Pre-built Workflows (`/workflows`)** | Curated LangGraph pipelines with dedicated orchestrators, including a **CSV Revenue Pipeline** that uploads and reads real `.csv` files and computes exact revenue metrics in Python. |
| **Manual Whiteboard Builder (`/workflows/builder`)** | Interactive drag-and-wire canvas where users define task sequences, bind API/tool operations (`file_processing`, `python_exec`), configure all 6 LangGraph capabilities manually, pause/resume checkpoints, and inspect A2A messages. |
| **Result Formatter agent** | Deterministically converts raw JSON execution results into human-readable headlines, big-figure metric cards, key-value sections, and row tables across every workflow format. |
| **Default-deny permissions** | Role- and user-based grants per tool, operation, access level, and file resource (`file:users/{user_id}/*`). Deny rules always win. |
| **Cryptographic receipts** | Hash-chained run receipts signed with Ed25519 when a receipt key is configured. |
| **Zero external LLM keys required** | Runs 100% locally with deterministic Python orchestration and built-in tools. |

---

## Built-in Agent Pocket

| # | Agent | Category | Primary Capabilities |
|---|---|---|---|
| `01` | **CSV Data Analyst** | Data & Files | `file.list`, `file.read.csv`, `data.tabular.load` |
| `02` | **Python Quant** | Code & Compute | `code.python.execute`, `data.compute` |
| `03` | **Document Reader** | Data & Files | `file.read.text`, `file.list` |
| `04` | **Code Builder** | Code & Compute | `code.python.execute` |
| `05` | **Receipt Auditor** | Verification | `data.compute` |
| `06` | **Result Formatter** | Verification | `data.compute` |

---

## Pages & Routes

| Route | Auth | Description |
|---|---|---|
| `/home` (and `/`, `/ui`) | Public | Story-driven landing page with interactive Furrow SVG survey map, Silos-vs-Network diagram, pipeline schematic, and scroll animations |
| `/login` | Public | Log in / Sign up page supporting hashed orchestrator API keys and local dev sign-in |
| `/pockets` | Protected | Agent Pocket card catalogue with category filters, logos, and pocket cart |
| `/workflows` | Protected | Pre-built Workflows dashboard (HTML for browsers, JSON saved-workflows list for authenticated API clients) |
| `/workflows/builder` | Protected | Manual Whiteboard Builder dashboard with node/edge inspector and LangGraph controls |
| `POST /langgraph/runs` | Protected | Compile and execute a LangGraph A2A workflow (`202` when paused for HITL approval) |
| `GET /langgraph/runs/{run_id}` | Protected | Inspect shared state, A2A handoff messages, sequence, and checkpoint ID |
| `POST /langgraph/runs/{run_id}/resume` | Protected | Resume a paused LangGraph checkpoint with a human approval/rejection decision |
| `GET /health` | Public | Server health check |

Protected pages automatically redirect unauthenticated visitors to `/login?next=<route>`. All HTTP endpoints are documented in [docs/API.md](docs/API.md).

---

## Quick Start

### 1. Backend setup

```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install -e ".[dev]"
```

Run the local development server (creates a local `dev` user and API key in `config/dev/api-key.txt`, auto-reloads on `src/` edits):

```powershell
.\.venv\Scripts\python scripts\dev_server.py
```

The server listens on **http://127.0.0.1:8000** (API docs at http://127.0.0.1:8000/docs).

### 2. Frontend build (Next.js + TypeScript)

The frontend is built as a static export (`frontend/out`) and served directly by FastAPI:

```powershell
cd frontend
npm install
npm run typecheck
npm run build
```

### 3. Try the offline demo

```powershell
.\.venv\Scripts\python examples\mvp_demo.py
```

Reads `examples/data/sales.csv`, computes the average `Revenue` in Python via an explicit local plan, and prints the summary, stage timings, and tool success rates.

---

## LangGraph Architecture

`src/orchestrator/langgraph_orchestrator.py` implements:

1. **Task sequence definition:** Directed `GraphNodeSpec` / `GraphEdgeSpec` graphs validated with topological sorting (cycles rejected with `422`).
2. **API / tool integration:** Nodes invoke registered tools (`file_processing`, `python_exec`) via `ToolRegistry` and `PermissionManager`, forwarding upstream outputs (e.g., CSV `rows` & `columns`) through shared state.
3. **All 6 LangGraph capabilities:**
   - **Conditional agent routing** (`add_conditional_edges` with edge conditions & `route_hint`)
   - **Parallel execution & branching** (fan-out / fan-in supersteps)
   - **Shared state between agents** (`AgentGraphState` `TypedDict` with `_merge_dicts` and `operator.add` reducers)
   - **Checkpointing & recovery** (`MemorySaver` keyed by `thread_id=run_id`)
   - **Human-in-the-loop approvals** (`interrupt(...)` + `Command(resume=...)`)
   - **Custom orchestration logic** (injectable `custom_handlers`, `custom_router`, and per-node Python/JSON args)

---

## Tech Stack

- **Backend:** Python 3.11+, FastAPI, Uvicorn, Pydantic v2, `jsonschema`, `cryptography` (Ed25519 receipts)
- **Orchestration:** **LangGraph** (`StateGraph`, `MemorySaver`, `interrupt`, `Command`)
- **Frontend:** Next.js 15 (App Router, static export), React 19, TypeScript, **Hallmark Furrow** design system (`Red Hat Display`, `Red Hat Text`, `Red Hat Mono`)
- **Sandbox:** WebAssembly Python sandbox (`wasmtime`, optional `python.wasm` via `scripts/fetch_python_wasm.py`) with subprocess fallback
- **Security:** SHA-256 hashed API keys, strict SHA-256 script-hash CSP (no `unsafe-inline`), default-deny policy engine, client-side route protection
- **State & Ops:** Optional SQLite durable state, JSONL audit logs, Docker & Docker Compose, GitHub Actions CI

---

## Testing

```powershell
# Python tests (API, LangGraph, docs, permissions, plugins, receipts, uploads)
.\.venv\Scripts\python -m pytest -q

# Frontend typecheck & production export build
cd frontend
npm run typecheck
npm run build
```

---

## Project Structure

```text
src/orchestrator/
  langgraph_orchestrator.py   # LangGraph A2A engine + Result Formatter
  core.py                     # Core execution lifecycle & receipt chaining
  config.py                   # ORCH_* environment settings
  api/app.py                  # FastAPI endpoints + static Next.js export serving
  permissions/                # Default-deny policy engine & approvals
  registry/                   # Dynamic capability-based tool registry
  tools/                      # file_processing, python_exec (WASM/subprocess)
  plugins/                    # Operator-installed tool plugin loader
frontend/src/
  app/
    home/page.tsx             # Storytelling welcome page + SVG diagrams
    login/page.tsx            # Log in / Sign up page
    pockets/page.tsx          # Agent Pocket card catalogue (protected)
    workflows/page.tsx        # Pre-built Workflows dashboard (protected)
    workflows/builder/        # Manual Whiteboard Builder dashboard (protected)
  components/                 # SurveyMapCanvas, HomeDiagrams, AgentIcon, WhiteboardCanvas, FormattedResult, TopBar
  lib/                        # agents.ts, workflows.ts, api.ts, format.ts, types.ts
scripts/
  dev_server.py               # Local dev server with .env loading & auto-restart
  fetch_python_wasm.py        # SHA-256 verified python.wasm fetcher
docs/
  API.md                      # Full HTTP API reference (verified by CI)
  DEPLOYMENT.md               # Deployment & configuration guide
  PLUGINS.md                  # Tool plugin development guide
```

---

## Documentation

- [docs/API.md](docs/API.md) — HTTP endpoints and schemas
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — Environment variables and Docker deployment
- [docs/PLUGINS.md](docs/PLUGINS.md) — Writing custom tool plugins
- [LICENSE](LICENSE) — License details
