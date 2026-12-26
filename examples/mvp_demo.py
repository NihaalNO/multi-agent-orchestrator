"""Explicit-plan MVP demonstration, run in-process with no LLM and no web search.

    python examples/mvp_demo.py

Reads examples/data/sales.csv and averages the Revenue column with the Python tool.
"""

from __future__ import annotations

import asyncio
import json
import shutil
import sys
import tempfile
from pathlib import Path

from orchestrator.config import Settings
from orchestrator.contracts import AccessLevel, PermissionGrant, PlanningRequest, PlanProposal, Principal
from orchestrator.core import Orchestrator
from orchestrator.observability import AuditLog, MetricsSink
from orchestrator.permissions import ApprovalManager, GrantPolicy, PermissionManager
from orchestrator.registry import ToolRegistry
from orchestrator.routing import ToolCatalog, build_proposal
from orchestrator.tools import FileProcessingTool, PythonExecTool

DATA = Path(__file__).resolve().parent / "data"
REQUEST = "Read the uploaded CSV file sales.csv and calculate its average revenue using Python."

MEAN_CODE = """
col = inputs["column"]
values = [float(r[col]) for r in inputs["rows"] if r.get(col) not in (None, "")]
result = {"column": col, "mean": round(sum(values) / len(values), 2), "count": len(values)}
"""

GRANTS = [
    PermissionGrant(subject="role:analyst", tool_id="file_processing", resources=("file:*",)),
    PermissionGrant(subject="role:analyst", tool_id="python_exec", operation="run", max_access=AccessLevel.EXECUTE),
]


class ExplicitDemoPlanner:
    name = "explicit_demo"

    async def plan(self, request: PlanningRequest, catalog: ToolCatalog) -> PlanProposal:
        return build_proposal(
            request_id=request.request_id,
            planner=self.name,
            tasks=[
                {
                    "task_id": "load_file",
                    "description": "Load sales.csv",
                    "capability": "data.tabular.load",
                    "inputs": {"path": "sales.csv"},
                },
                {
                    "task_id": "compute_mean",
                    "description": "Average of column 'Revenue'",
                    "capability": "data.compute",
                    "inputs": {
                        "code": MEAN_CODE,
                        "inputs": {"rows": {"$ref": "load_file.rows"}, "column": "Revenue"},
                    },
                },
            ],
            rationale="explicit demo plan (no LLM, no web search)",
        )


async def run() -> int:
    uploads = Path(tempfile.mkdtemp(prefix="orch_demo_"))
    try:
        shutil.copy(DATA / "sales.csv", uploads / "sales.csv")
        metrics = MetricsSink()
        audit = AuditLog(metrics)
        registry = ToolRegistry(audit)
        await registry.register(FileProcessingTool(uploads))
        await registry.register(PythonExecTool())

        settings = Settings(llm_provider="none")
        permissions = PermissionManager(GrantPolicy(GRANTS), registry, audit)
        orch = Orchestrator(
            registry, ExplicitDemoPlanner(), permissions, ApprovalManager(audit), audit, settings=settings
        )

        alice = Principal(user_id="alice", roles=frozenset({"analyst"}))
        record = await orch.submit(REQUEST, alice, files=("sales.csv",))

        print(record.summary)
        if record.report is not None:
            print("\nAverage revenue:", json.dumps(record.report.final_output.get("compute_mean", {}).get("result")))
        print("\nStage timings (ms):", {s.stage: s.duration_ms for s in record.stages})
        tools = metrics.snapshot()["tools"]
        print("Tool success rates:", {t: m["success_rate"] for t, m in tools.items()})
        return 0 if record.state.value == "completed" else 1
    finally:
        await asyncio.sleep(0)
        shutil.rmtree(uploads, ignore_errors=True)


def main(argv: list[str] | None = None) -> int:
    del argv
    return asyncio.run(run())


if __name__ == "__main__":
    sys.exit(main())
