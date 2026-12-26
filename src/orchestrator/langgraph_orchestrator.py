"""LangGraph-powered agent-to-agent (A2A) orchestrator.

Implements:
1. Explicit task sequence definition (nodes + directed edges, topologically checked).
2. Tool/API integration so each agent accesses registered orchestrator tools under permissions.
3. Open-source LangGraph runtime providing:
   - Conditional agent routing (``add_conditional_edges``)
   - Parallel execution & branching (fan-out / fan-in supersteps with state reducers)
   - Shared state between agents (``TypedDict`` + ``Annotated`` merge/add reducers)
   - Checkpointing & recovery (``MemorySaver`` keyed by ``thread_id``)
   - Human-in-the-loop approvals (``interrupt`` + ``Command(resume=...)``)
   - Custom orchestration logic (injectable node handlers and router callbacks)
"""

from __future__ import annotations

import operator
import uuid
from datetime import UTC, datetime
from typing import Annotated, Any, Awaitable, Callable, Literal, TypedDict

from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt
from pydantic import BaseModel, ConfigDict, Field

from orchestrator.contracts import ExecutionContext, Principal
from orchestrator.permissions.manager import PermissionManager
from orchestrator.registry.registry import ToolRegistry


def _merge_dicts(left: dict[str, Any] | None, right: dict[str, Any] | None) -> dict[str, Any]:
    """Reducer that safely merges parallel agent outputs into shared state."""
    merged = dict(left or {})
    if right:
        merged.update(right)
    return merged


def _now_iso() -> str:
    return datetime.now(UTC).isoformat()


class AgentGraphState(TypedDict):
    """Shared state passed across every agent node in the LangGraph execution."""

    run_id: str
    user_id: str
    branch: str
    payload: dict[str, Any]
    sequence: Annotated[list[str], operator.add]
    results: Annotated[dict[str, Any], _merge_dicts]
    messages: Annotated[list[dict[str, Any]], operator.add]
    errors: Annotated[list[str], operator.add]
    approval_required: bool
    approved: bool | None
    approval_note: str | None
    status: str


class GraphNodeSpec(BaseModel):
    model_config = ConfigDict(frozen=True)

    id: str = Field(min_length=1, max_length=64)
    kind: Literal["orchestrator", "agent"] = "agent"
    agent_id: str | None = None
    label: str = Field(min_length=1, max_length=120)
    tool_id: str | None = None
    operation: str | None = None
    args: dict[str, Any] = Field(default_factory=dict)
    requires_approval: bool = False


class GraphEdgeSpec(BaseModel):
    model_config = ConfigDict(frozen=True)

    id: str = Field(default_factory=lambda: uuid.uuid4().hex[:8])
    source: str
    target: str
    condition: str | None = None


class GraphRunRequest(BaseModel):
    """Request body for executing a LangGraph A2A workflow."""

    name: str = Field(default="Custom Workflow", max_length=120)
    orchestrator_name: str = Field(default="LangGraph Orchestrator", max_length=120)
    nodes: list[GraphNodeSpec] = Field(min_length=1, max_length=32)
    edges: list[GraphEdgeSpec] = Field(default_factory=list, max_length=64)
    payload: dict[str, Any] = Field(default_factory=dict)
    require_approval: bool = False
    route_hint: str | None = None


class GraphResumeRequest(BaseModel):
    """Human-in-the-loop approval decision to resume a checkpointed run."""

    approved: bool
    note: str | None = Field(default=None, max_length=1000)


class GraphRunSnapshot(BaseModel):
    model_config = ConfigDict(frozen=True)

    run_id: str
    name: str
    orchestrator_name: str
    status: str
    branch: str
    sequence: list[str]
    results: dict[str, Any]
    messages: list[dict[str, Any]]
    errors: list[str]
    approval_required: bool
    approved: bool | None = None
    approval_note: str | None = None
    pending_interrupt: dict[str, Any] | None = None
    checkpoint_id: str | None = None
    formatted: dict[str, Any] | None = None


def _human_label(key: str) -> str:
    return key.replace("_", " ").replace("-", " ").strip().capitalize() or key


def _short_scalar(value: Any) -> str:
    if isinstance(value, bool):
        return "Yes" if value else "No"
    if isinstance(value, float):
        return f"{value:,.2f}"
    if isinstance(value, int):
        return f"{value:,}"
    if value is None:
        return "—"
    return str(value)


def format_json_results(results: dict[str, Any], branch: str = "default") -> dict[str, Any]:
    """Deterministically convert raw JSON workflow results into a user-friendly report."""
    highlights: list[dict[str, Any]] = []
    sections: list[dict[str, Any]] = []
    succeeded = 0
    failed = 0

    for node_id, raw in results.items():
        if node_id == "__approval__" or not isinstance(raw, dict):
            continue
        status = str(raw.get("status", "succeeded"))
        if status in ("failed", "denied"):
            failed += 1
        else:
            succeeded += 1

        tool = str(raw.get("tool", "handoff"))
        key_points: list[dict[str, str]] = []
        table: dict[str, Any] | None = None

        if status in ("failed", "denied") and raw.get("reason"):
            key_points.append({"label": "Reason", "value": str(raw["reason"])})

        out = raw.get("output")
        payload = out.get("result") if isinstance(out, dict) and isinstance(out.get("result"), dict) else out
        if isinstance(payload, dict):
            for k, v in payload.items():
                if k == "rows" and isinstance(v, list) and v and isinstance(v[0], dict):
                    cols = list(v[0].keys())[:8]
                    table = {
                        "columns": cols,
                        "rows": [[_short_scalar(r.get(c)) for c in cols] for r in v[:8]],
                        "total_rows": len(v),
                    }
                    key_points.append({"label": "Rows", "value": f"{len(v)} records"})
                elif isinstance(v, list):
                    if len(v) <= 6 and all(not isinstance(item, (dict, list)) for item in v):
                        key_points.append({"label": _human_label(k), "value": ", ".join(_short_scalar(x) for x in v) or "None"})
                    else:
                        key_points.append({"label": _human_label(k), "value": f"{len(v)} items"})
                elif isinstance(v, dict):
                    key_points.append({"label": _human_label(k), "value": f"{len(v)} fields"})
                else:
                    formatted_val = _short_scalar(v)
                    key_points.append({"label": _human_label(k), "value": formatted_val})
                    if isinstance(v, (int, float)) and not isinstance(v, bool) and len(highlights) < 8:
                        highlights.append({"label": _human_label(k), "value": v, "display": formatted_val, "source": node_id})
        elif payload is not None:
            key_points.append({"label": "Output", "value": _short_scalar(payload)})

        sections.append({
            "node_id": node_id,
            "status": status,
            "tool": tool,
            "key_points": key_points,
            "table": table,
        })

    total = succeeded + failed
    headline = (
        f"Completed {succeeded} of {total} steps on branch '{branch}'"
        if failed == 0
        else f"Completed with {failed} failed step(s) out of {total}"
    )
    summary = (
        f"Formatted {len(sections)} JSON step result(s)"
        + (f" and extracted {len(highlights)} numeric highlight(s)." if highlights else ".")
    )
    return {
        "headline": headline,
        "summary": summary,
        "branch": branch,
        "highlights": highlights,
        "sections": sections,
        "raw_keys": sorted(results.keys()),
    }


def topological_order(nodes: list[GraphNodeSpec], edges: list[GraphEdgeSpec]) -> list[str]:
    """Return topological order of node IDs; raises ValueError if a cycle exists."""
    ids = {n.id for n in nodes}
    indeg = {n.id: 0 for n in nodes}
    adj: dict[str, list[str]] = {n.id: [] for n in nodes}
    for edge in edges:
        if edge.source not in ids or edge.target not in ids:
            continue
        adj[edge.source].append(edge.target)
        indeg[edge.target] += 1
    queue = [nid for nid, deg in indeg.items() if deg == 0]
    order: list[str] = []
    while queue:
        cur = queue.pop(0)
        order.append(cur)
        for nxt in adj[cur]:
            indeg[nxt] -= 1
            if indeg[nxt] == 0:
                queue.append(nxt)
    if len(order) != len(ids):
        raise ValueError("workflow graph contains a cycle")
    return order


# Default mapping from Agent Pocket ids to built-in orchestrator tool operations.
AGENT_DEFAULT_TOOL: dict[str, tuple[str, str]] = {
    "data-analyst": ("file_processing", "list_files"),
    "doc-reader": ("file_processing", "list_files"),
    "python-quant": ("python_exec", "run"),
    "code-builder": ("python_exec", "run"),
    "receipt-auditor": ("python_exec", "run"),
}


CustomNodeHandler = Callable[[GraphNodeSpec, AgentGraphState], Awaitable[dict[str, Any]]]
CustomRouterFn = Callable[[AgentGraphState], str]


class LangGraphOrchestrator:
    """Compiles and runs A2A workflows on top of LangGraph with checkpointing & HITL."""

    def __init__(
        self,
        registry: ToolRegistry | None = None,
        permissions: PermissionManager | None = None,
        checkpointer: MemorySaver | None = None,
        custom_handlers: dict[str, CustomNodeHandler] | None = None,
        custom_router: CustomRouterFn | None = None,
    ) -> None:
        self._registry = registry
        self._permissions = permissions
        self._checkpointer = checkpointer or MemorySaver()
        self._custom_handlers = dict(custom_handlers or {})
        self._custom_router = custom_router
        self._graphs: dict[str, Any] = {}
        self._meta: dict[str, dict[str, Any]] = {}

    def _infer_branch(self, req: GraphRunRequest, state: AgentGraphState) -> str:
        if self._custom_router is not None:
            return self._custom_router(state)
        if req.route_hint:
            return req.route_hint
        payload = state.get("payload", {})
        if isinstance(payload.get("path"), str):
            low = payload["path"].lower()
            if low.endswith(".csv"):
                return "csv"
            if low.endswith((".txt", ".md", ".json")):
                return "document"
        if isinstance(payload.get("code"), str):
            return "compute"
        return "default"

    async def _invoke_agent_tool(
        self, node: GraphNodeSpec, state: AgentGraphState, principal: Principal
    ) -> dict[str, Any]:
        """Access real registered APIs/tools under permissions, or fall back to structured handoff."""
        if node.id in self._custom_handlers:
            return await self._custom_handlers[node.id](node, state)
        if node.agent_id and node.agent_id in self._custom_handlers:
            return await self._custom_handlers[node.agent_id](node, state)

        # Built-in Result Formatter: turns raw upstream JSON results into user-friendly output.
        if node.agent_id == "result-formatter" and not (node.tool_id and node.operation):
            upstream = {k: v for k, v in state.get("results", {}).items() if k != node.id}
            formatted = format_json_results(upstream, branch=state.get("branch", "default"))
            return {
                "status": "succeeded",
                "tool": "result_formatter.format_json",
                "output": formatted,
            }

        tool_id = node.tool_id
        operation = node.operation
        if (not tool_id or not operation) and node.agent_id in AGENT_DEFAULT_TOOL:
            tool_id, operation = AGENT_DEFAULT_TOOL[node.agent_id]

        args = dict(node.args)
        payload = state.get("payload", {})

        # Supply sensible default arguments from shared payload/state when not explicitly passed.
        if tool_id == "file_processing" and operation == "list_files" and "prefix" not in args:
            args["prefix"] = str(payload.get("prefix") or f"users/{principal.user_id}")
        elif tool_id == "file_processing" and operation == "read_csv":
            path = args.get("path") or payload.get("path")
            if not path:
                return {
                    "status": "failed",
                    "tool": "file_processing.read_csv",
                    "reason": "No CSV file path provided. Upload or select a .csv file first.",
                }
            args["path"] = str(path)
        elif tool_id == "python_exec" and operation == "run":
            # Forward upstream CSV rows / columns / outputs from shared LangGraph state into Python inputs.
            if "inputs" not in args:
                shared_inputs: dict[str, Any] = {"upstream": {}}
                for up_id, up_val in state.get("results", {}).items():
                    if isinstance(up_val, dict):
                        out = up_val.get("output")
                        if isinstance(out, dict):
                            shared_inputs["upstream"][up_id] = out
                            if "rows" in out and "rows" not in shared_inputs:
                                shared_inputs["rows"] = out["rows"]
                                shared_inputs["columns"] = out.get("columns", [])
                                shared_inputs["path"] = out.get("path", "")
                args["inputs"] = shared_inputs
            if "code" not in args:
                if node.agent_id == "receipt-auditor":
                    keys = sorted(state.get("results", {}).keys())
                    args["code"] = (
                        f"result = {{'audited_steps': {keys!r}, 'branch': {state.get('branch', 'default')!r}, 'ok': True}}"
                    )
                elif isinstance(payload.get("code"), str):
                    args["code"] = payload["code"]
                else:
                    args["code"] = f"result = {{'agent': {node.label!r}, 'status': 'ready'}}"

        if self._registry is not None and tool_id and operation and tool_id in self._registry:
            if self._permissions is not None:
                decision = self._permissions.check(
                    principal, tool_id, operation, args, request_id=state["run_id"]
                )
                if not decision.allowed:
                    return {
                        "status": "denied",
                        "tool": f"{tool_id}.{operation}",
                        "reason": decision.reason,
                    }
            ctx = ExecutionContext(
                execution_id=uuid.uuid4().hex,
                request_id=state["run_id"],
                task_id=node.id,
                principal=principal,
                attempt=1,
            )
            try:
                output = await self._registry.get(tool_id).adapter.invoke(operation, args, ctx)
            except Exception as exc:  # noqa: BLE001
                return {
                    "status": "failed",
                    "tool": f"{tool_id}.{operation}",
                    "reason": str(exc),
                }
            return {
                "status": "succeeded",
                "tool": f"{tool_id}.{operation}",
                "output": output,
            }

        return {
            "status": "succeeded",
            "tool": "handoff",
            "output": {
                "agent": node.label,
                "upstream_keys": sorted(state.get("results", {}).keys()),
                "branch": state.get("branch", "default"),
            },
        }

    def _compile(self, req: GraphRunRequest, principal: Principal):
        topological_order(req.nodes, req.edges)
        node_by_id = {n.id: n for n in req.nodes}
        outgoing: dict[str, list[GraphEdgeSpec]] = {n.id: [] for n in req.nodes}
        incoming_count: dict[str, int] = {n.id: 0 for n in req.nodes}

        for edge in req.edges:
            if edge.source in outgoing and edge.target in incoming_count:
                outgoing[edge.source].append(edge)
                incoming_count[edge.target] += 1

        builder = StateGraph(AgentGraphState)

        def make_node_fn(spec: GraphNodeSpec):
            async def run_node(state: AgentGraphState) -> dict[str, Any]:
                if spec.kind == "orchestrator":
                    branch = self._infer_branch(req, state)
                    msg = {
                        "from": spec.id,
                        "to": [e.target for e in outgoing[spec.id]],
                        "status": "routed",
                        "branch": branch,
                        "summary": f"{spec.label} selected branch '{branch}'",
                        "at": _now_iso(),
                    }
                    return {
                        "branch": branch,
                        "sequence": [spec.id],
                        "results": {spec.id: {"status": "routed", "branch": branch}},
                        "messages": [msg],
                        "status": "running",
                    }

                outcome = await self._invoke_agent_tool(spec, state, principal)
                errors = [outcome["reason"]] if outcome.get("status") in ("denied", "failed") and outcome.get("reason") else []
                msg = {
                    "from": spec.id,
                    "to": [e.target for e in outgoing[spec.id]],
                    "status": outcome.get("status", "succeeded"),
                    "summary": f"{spec.label} completed via {outcome.get('tool', 'handoff')}",
                    "at": _now_iso(),
                }
                return {
                    "sequence": [spec.id],
                    "results": {spec.id: outcome},
                    "messages": [msg],
                    "errors": errors,
                }

            return run_node

        for spec in req.nodes:
            builder.add_node(spec.id, make_node_fn(spec))

        needs_hitl = req.require_approval or any(n.requires_approval for n in req.nodes)
        if needs_hitl:
            async def approval_gate(state: AgentGraphState) -> dict[str, Any]:
                decision = interrupt(
                    {
                        "kind": "human_approval",
                        "run_id": state["run_id"],
                        "workflow": req.name,
                        "branch": state.get("branch", "default"),
                        "completed_steps": list(state.get("sequence", [])),
                        "message": f"Approve continuing workflow '{req.name}'?",
                    }
                )
                approved = bool(decision.get("approved")) if isinstance(decision, dict) else bool(decision)
                note = decision.get("note") if isinstance(decision, dict) else None
                status = "completed" if approved else "rejected"
                msg = {
                    "from": "__approval__",
                    "to": ["__end__"],
                    "status": "approved" if approved else "rejected",
                    "summary": note or ("Human approved execution" if approved else "Human rejected execution"),
                    "at": _now_iso(),
                }
                return {
                    "approval_required": True,
                    "approved": approved,
                    "approval_note": note,
                    "status": status,
                    "sequence": ["__approval__"],
                    "messages": [msg],
                }

            builder.add_node("__approval__", approval_gate)

        # Entry nodes (nodes with no incoming edges execute in parallel from START).
        roots = [nid for nid, cnt in incoming_count.items() if cnt == 0]
        for rid in roots:
            builder.add_edge(START, rid)

        # Wire outgoing edges: conditional routing when edges carry `condition`, else parallel fan-out.
        for src_id, edges in outgoing.items():
            if not edges:
                if needs_hitl:
                    builder.add_edge(src_id, "__approval__")
                else:
                    builder.add_edge(src_id, END)
                continue

            conditional = [e for e in edges if e.condition]
            unconditional = [e for e in edges if not e.condition]

            if conditional:
                route_map = {e.condition: e.target for e in conditional if e.condition}
                default_target = unconditional[0].target if unconditional else conditional[0].target
                route_map.setdefault("__default__", default_target)

                def make_router(rmap: dict[str, str]):
                    def _route(state: AgentGraphState) -> str:
                        b = state.get("branch", "default")
                        return b if b in rmap else "__default__"
                    return _route

                builder.add_conditional_edges(src_id, make_router(route_map), route_map)
            else:
                for edge in unconditional:
                    builder.add_edge(src_id, edge.target)

        if needs_hitl:
            builder.add_edge("__approval__", END)

        return builder.compile(checkpointer=self._checkpointer)

    def _snapshot(self, run_id: str, graph: Any) -> GraphRunSnapshot:
        meta = self._meta[run_id]
        config = {"configurable": {"thread_id": run_id}}
        state_snap = graph.get_state(config)
        values = dict(state_snap.values or {})
        pending_interrupt: dict[str, Any] | None = None
        for task in getattr(state_snap, "tasks", ()) or ():
            interrupts = getattr(task, "interrupts", ()) or ()
            if interrupts:
                val = getattr(interrupts[0], "value", None)
                pending_interrupt = val if isinstance(val, dict) else {"value": val}
                break

        status = values.get("status", "completed")
        if pending_interrupt is not None:
            status = "awaiting_approval"
        elif values.get("errors"):
            status = "completed_with_errors"
        elif values.get("approved") is False:
            status = "rejected"
        elif status == "running":
            status = "completed"

        ckpt_id = None
        if getattr(state_snap, "config", None):
            ckpt_id = state_snap.config.get("configurable", {}).get("checkpoint_id")

        raw_results = dict(values.get("results", {}))
        # Always include a user-friendly formatted view when results are JSON objects.
        formatted = format_json_results(raw_results, branch=values.get("branch", "default"))
        return GraphRunSnapshot(
            run_id=run_id,
            name=meta["name"],
            orchestrator_name=meta["orchestrator_name"],
            status=status,
            branch=values.get("branch", "default"),
            sequence=list(values.get("sequence", [])),
            results=raw_results,
            messages=list(values.get("messages", [])),
            errors=list(values.get("errors", [])),
            approval_required=bool(values.get("approval_required") or pending_interrupt is not None),
            approved=values.get("approved"),
            approval_note=values.get("approval_note"),
            pending_interrupt=pending_interrupt,
            checkpoint_id=ckpt_id,
            formatted=formatted,
        )

    async def start(self, req: GraphRunRequest, principal: Principal) -> GraphRunSnapshot:
        run_id = uuid.uuid4().hex
        graph = self._compile(req, principal)
        self._graphs[run_id] = graph
        self._meta[run_id] = {
            "name": req.name,
            "orchestrator_name": req.orchestrator_name,
            "user_id": principal.user_id,
        }
        initial: AgentGraphState = {
            "run_id": run_id,
            "user_id": principal.user_id,
            "branch": req.route_hint or "default",
            "payload": dict(req.payload),
            "sequence": [],
            "results": {},
            "messages": [],
            "errors": [],
            "approval_required": req.require_approval or any(n.requires_approval for n in req.nodes),
            "approved": None,
            "approval_note": None,
            "status": "running",
        }
        config = {"configurable": {"thread_id": run_id}}
        await graph.ainvoke(initial, config=config)
        return self._snapshot(run_id, graph)

    async def resume(
        self, run_id: str, decision: GraphResumeRequest, principal: Principal
    ) -> GraphRunSnapshot:
        if run_id not in self._graphs:
            raise KeyError(f"langgraph run {run_id!r} not found")
        if self._meta[run_id]["user_id"] != principal.user_id and "admin" not in principal.roles:
            raise PermissionError("not authorized to resume this run")
        graph = self._graphs[run_id]
        config = {"configurable": {"thread_id": run_id}}
        await graph.ainvoke(
            Command(resume={"approved": decision.approved, "note": decision.note}),
            config=config,
        )
        return self._snapshot(run_id, graph)

    def get(self, run_id: str, principal: Principal) -> GraphRunSnapshot:
        if run_id not in self._graphs:
            raise KeyError(f"langgraph run {run_id!r} not found")
        if self._meta[run_id]["user_id"] != principal.user_id and "admin" not in principal.roles:
            raise PermissionError("not authorized to view this run")
        return self._snapshot(run_id, self._graphs[run_id])
