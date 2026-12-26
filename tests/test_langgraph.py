"""Tests for the LangGraph agent-to-agent (A2A) orchestrator."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from orchestrator.api import create_app
from orchestrator.api.auth import ApiKeyAuthenticator, hash_api_key
from orchestrator.config import Settings
from orchestrator.contracts import Principal
from orchestrator.langgraph_orchestrator import (
    GraphEdgeSpec,
    GraphNodeSpec,
    GraphResumeRequest,
    GraphRunRequest,
    LangGraphOrchestrator,
)
from orchestrator.permissions.loader import PrincipalRecord


def _principal() -> Principal:
    return Principal(user_id="alice", roles=frozenset({"analyst"}))


@pytest.mark.asyncio
async def test_parallel_branching_and_shared_state():
    orch = LangGraphOrchestrator()
    req = GraphRunRequest(
        name="Parallel Test",
        nodes=[
            GraphNodeSpec(id="orch", kind="orchestrator", label="Router"),
            GraphNodeSpec(id="a", agent_id="data-analyst", label="CSV Analyst"),
            GraphNodeSpec(id="b", agent_id="doc-reader", label="Doc Reader"),
            GraphNodeSpec(id="agg", agent_id="receipt-auditor", label="Auditor"),
        ],
        edges=[
            GraphEdgeSpec(source="orch", target="a"),
            GraphEdgeSpec(source="orch", target="b"),
            GraphEdgeSpec(source="a", target="agg"),
            GraphEdgeSpec(source="b", target="agg"),
        ],
    )
    snap = await orch.start(req, _principal())
    assert snap.status == "completed"
    assert snap.checkpoint_id
    assert set(snap.results.keys()) == {"orch", "a", "b", "agg"}
    # Fan-in node sees upstream parallel outputs in shared state.
    assert sorted(snap.results["agg"]["output"]["upstream_keys"]) == ["a", "b", "orch"]
    assert len(snap.messages) == 4


@pytest.mark.asyncio
async def test_conditional_routing_and_custom_logic():
    async def custom_csv(node, state):
        return {"status": "succeeded", "tool": "custom", "output": {"rows": 42}}

    orch = LangGraphOrchestrator(
        custom_handlers={"data-analyst": custom_csv},
        custom_router=lambda state: "csv",
    )
    req = GraphRunRequest(
        name="Conditional Test",
        nodes=[
            GraphNodeSpec(id="orch", kind="orchestrator", label="Router"),
            GraphNodeSpec(id="csv_node", agent_id="data-analyst", label="CSV"),
            GraphNodeSpec(id="doc_node", agent_id="doc-reader", label="Doc"),
        ],
        edges=[
            GraphEdgeSpec(source="orch", target="csv_node", condition="csv"),
            GraphEdgeSpec(source="orch", target="doc_node", condition="document"),
        ],
    )
    snap = await orch.start(req, _principal())
    assert snap.branch == "csv"
    assert "csv_node" in snap.results
    assert "doc_node" not in snap.results
    assert snap.results["csv_node"]["output"] == {"rows": 42}


@pytest.mark.asyncio
async def test_human_in_the_loop_checkpoint_and_resume():
    orch = LangGraphOrchestrator()
    req = GraphRunRequest(
        name="HITL Test",
        nodes=[
            GraphNodeSpec(id="orch", kind="orchestrator", label="Router"),
            GraphNodeSpec(id="step1", agent_id="python-quant", label="Quant"),
        ],
        edges=[GraphEdgeSpec(source="orch", target="step1")],
        require_approval=True,
    )
    paused = await orch.start(req, _principal())
    assert paused.status == "awaiting_approval"
    assert paused.pending_interrupt is not None
    assert paused.checkpoint_id

    fetched = orch.get(paused.run_id, _principal())
    assert fetched.status == "awaiting_approval"

    resumed = await orch.resume(
        paused.run_id, GraphResumeRequest(approved=True, note="looks good"), _principal()
    )
    assert resumed.status == "completed"
    assert resumed.approved is True
    assert resumed.approval_note == "looks good"


@pytest.mark.asyncio
async def test_cycle_is_rejected():
    orch = LangGraphOrchestrator()
    req = GraphRunRequest(
        name="Cycle",
        nodes=[
            GraphNodeSpec(id="a", label="A"),
            GraphNodeSpec(id="b", label="B"),
        ],
        edges=[
            GraphEdgeSpec(source="a", target="b"),
            GraphEdgeSpec(source="b", target="a"),
        ],
    )
    with pytest.raises(ValueError, match="cycle"):
        await orch.start(req, _principal())


def test_langgraph_http_api_lifecycle():
    key = "test-key-123"
    auth = ApiKeyAuthenticator(
        [PrincipalRecord(user_id="dev", roles=["analyst"], api_key_sha256=hash_api_key(key))]
    )
    app = create_app(settings=Settings(llm_provider="none"), authenticator=auth, register_defaults=False)
    headers = {"Authorization": f"Bearer {key}"}

    with TestClient(app) as client:
        res = client.post(
            "/langgraph/runs",
            headers=headers,
            json={
                "name": "API Graph",
                "nodes": [
                    {"id": "orch", "kind": "orchestrator", "label": "Orch"},
                    {"id": "a", "agent_id": "data-analyst", "label": "CSV Analyst"},
                ],
                "edges": [{"source": "orch", "target": "a"}],
                "require_approval": True,
            },
        )
        assert res.status_code == 202
        body = res.json()
        run_id = body["run_id"]
        assert body["status"] == "awaiting_approval"

        get_res = client.get(f"/langgraph/runs/{run_id}", headers=headers)
        assert get_res.status_code == 200
        assert get_res.json()["checkpoint_id"]

        resume_res = client.post(
            f"/langgraph/runs/{run_id}/resume",
            headers=headers,
            json={"approved": True, "note": "Ship it"},
        )
        assert resume_res.status_code == 200
        assert resume_res.json()["status"] == "completed"


@pytest.mark.asyncio
async def test_csv_revenue_pipeline_computes_real_metrics(tmp_path):
    from orchestrator.contracts import AccessLevel, PermissionGrant
    from orchestrator.observability import AuditLog
    from orchestrator.permissions import GrantPolicy, PermissionManager
    from orchestrator.registry import ToolRegistry
    from orchestrator.tools import FileProcessingTool, PythonExecTool

    user_dir = tmp_path / "users" / "alice"
    user_dir.mkdir(parents=True)
    (user_dir / "sales.csv").write_text(
        "Month,Revenue\nJan,100\nFeb,200\nMar,300\n", encoding="utf-8"
    )

    audit = AuditLog()
    registry = ToolRegistry(audit)
    await registry.register(FileProcessingTool(tmp_path))
    await registry.register(PythonExecTool())
    grants = [
        PermissionGrant(subject="role:analyst", tool_id="file_processing", resources=("file:*",)),
        PermissionGrant(subject="role:analyst", tool_id="python_exec", operation="run", max_access=AccessLevel.EXECUTE),
    ]
    perms = PermissionManager(GrantPolicy(grants), registry, audit)
    orch = LangGraphOrchestrator(registry=registry, permissions=perms)

    code = (
        "rows = inputs['rows']\n"
        "vals = [float(r['Revenue']) for r in rows]\n"
        "result = {'count': len(vals), 'total_revenue': sum(vals), 'average_revenue': sum(vals)/len(vals)}\n"
    )
    req = GraphRunRequest(
        name="CSV Revenue Pipeline",
        route_hint="csv",
        payload={"path": "users/alice/sales.csv"},
        nodes=[
            GraphNodeSpec(id="orch", kind="orchestrator", label="Tabular Orchestrator"),
            GraphNodeSpec(
                id="n-csv", agent_id="data-analyst", label="CSV Data Analyst",
                tool_id="file_processing", operation="read_csv", args={"path": "users/alice/sales.csv"},
            ),
            GraphNodeSpec(
                id="n-py", agent_id="python-quant", label="Python Quant",
                tool_id="python_exec", operation="run", args={"code": code},
            ),
        ],
        edges=[
            GraphEdgeSpec(source="orch", target="n-csv"),
            GraphEdgeSpec(source="n-csv", target="n-py"),
        ],
    )
    snap = await orch.start(req, _principal())
    assert snap.status == "completed"
    assert snap.results["n-csv"]["output"]["row_count"] == 3
    assert snap.results["n-py"]["output"]["result"] == {
        "count": 3,
        "total_revenue": 600.0,
        "average_revenue": 200.0,
    }


@pytest.mark.asyncio
async def test_read_csv_without_path_fails_honestly():
    from orchestrator.observability import AuditLog
    from orchestrator.registry import ToolRegistry
    from orchestrator.tools import FileProcessingTool

    audit = AuditLog()
    registry = ToolRegistry(audit)
    await registry.register(FileProcessingTool("."))
    orch = LangGraphOrchestrator(registry=registry)
    req = GraphRunRequest(
        name="Missing CSV",
        nodes=[
            GraphNodeSpec(
                id="n-csv", agent_id="data-analyst", label="CSV Data Analyst",
                tool_id="file_processing", operation="read_csv", args={},
            )
        ],
    )
    snap = await orch.start(req, _principal())
    assert snap.results["n-csv"]["status"] == "failed"
    assert snap.errors
    assert snap.formatted is not None
    assert "failed" in snap.formatted["headline"]


@pytest.mark.asyncio
async def test_result_formatter_agent_formats_any_json_workflow():
    async def custom_json_node(node, state):
        return {
            "status": "succeeded",
            "tool": "custom_api.fetch",
            "output": {
                "total_revenue": 12500.5,
                "active_deals": 14,
                "rows": [
                    {"Account": "Acme", "Revenue": 7500},
                    {"Account": "Beta", "Revenue": 5000.5},
                ],
            },
        }

    orch = LangGraphOrchestrator(custom_handlers={"custom-api": custom_json_node})
    req = GraphRunRequest(
        name="Format JSON Workflow",
        nodes=[
            GraphNodeSpec(id="orch", kind="orchestrator", label="Router"),
            GraphNodeSpec(id="api", agent_id="custom-api", label="Custom API"),
            GraphNodeSpec(id="fmt", agent_id="result-formatter", label="Result Formatter"),
        ],
        edges=[
            GraphEdgeSpec(source="orch", target="api"),
            GraphEdgeSpec(source="api", target="fmt"),
        ],
    )
    snap = await orch.start(req, _principal())
    assert snap.status == "completed"
    fmt_out = snap.results["fmt"]["output"]
    assert fmt_out["highlights"]
    assert any(sec["table"] and sec["table"]["total_rows"] == 2 for sec in fmt_out["sections"])
    assert snap.formatted is not None
    assert snap.formatted["summary"]
