"""A test harness for plugin authors: load one plugin folder and run its operations through the
real pipeline (manifest checks, registry, routing, permissions, approvals, execution engine,
output validation, receipts) without a server, an LLM or an API key.

    import asyncio
    from orchestrator.plugins.testing import PluginHarness

    async def test_convert():
        async with PluginHarness("plugins/currency") as h:
            record = await h.run("convert", {"amount": 10, "from": "USD", "to": "EUR"})
            assert record.state.value == "completed"
            assert h.output(record)["currency"] == "EUR"
            assert record.receipt.steps[0].tool_id == "currency"

The harness grants its test user every operation of the plugin on any resource, so what it
tests is the plugin, not a policy; the manifest's resource scope still applies. Sensitive
operations are approved by a separate reviewer when ``approve=True`` (the default).
"""

from __future__ import annotations

import uuid
from pathlib import Path
from typing import Any

from orchestrator.config import Settings
from orchestrator.contracts import AccessLevel, PermissionGrant, Principal
from orchestrator.core import Orchestrator, RequestRecord, RequestState
from orchestrator.observability.audit import AuditLog, InMemoryAuditSink
from orchestrator.permissions import ApprovalManager, GrantPolicy, PermissionManager
from orchestrator.plugins.loader import _reserved, load_plugin
from orchestrator.plugins.tool import PluginTool
from orchestrator.registry import ToolRegistry
from orchestrator.routing import build_proposal

HARNESS_USER = "plugin-dev"
HARNESS_REVIEWER = "plugin-reviewer"


class _OneStepPlanner:
    """Plans exactly one task: the operation under test, with the given inputs."""

    name = "plugin_harness"

    def __init__(self) -> None:
        self.capability = ""
        self.inputs: dict[str, Any] = {}
        self.task_id = "step"

    async def plan(self, request, catalog):  # noqa: ANN001 - Planner protocol
        tasks = [{"task_id": self.task_id, "capability": self.capability, "inputs": self.inputs}]
        return build_proposal(request_id=request.request_id, planner=self.name, tasks=tasks)


class PluginHarness:
    def __init__(self, folder: str | Path, *, settings: Settings | None = None,
                 receipt_key_path: Path | None = None) -> None:
        self.folder = Path(folder)
        base = settings or Settings(llm_provider="rule_based")
        if receipt_key_path is not None:
            base = base.model_copy(update={"receipt_key_path": receipt_key_path})
        self.settings = base
        self.events = InMemoryAuditSink()
        self.audit = AuditLog(self.events)
        self.registry = ToolRegistry(self.audit)
        self.approvals = ApprovalManager(self.audit, approver_role=self.settings.approver_role)
        self.user = Principal(user_id=HARNESS_USER, roles=frozenset({"plugin_dev"}))
        self.reviewer = Principal(user_id=HARNESS_REVIEWER, roles=frozenset({self.settings.approver_role}))
        self._planner = _OneStepPlanner()
        self.tool: PluginTool | None = None
        self.orchestrator: Orchestrator | None = None

    async def __aenter__(self) -> "PluginHarness":
        await self.start()
        return self

    async def __aexit__(self, *exc: object) -> None:
        await self.close()

    async def start(self) -> PluginTool:
        """Load the plugin with the server's checks. Raises ``PluginLoadError`` if it is refused."""
        ids, taken = _reserved()
        tool = load_plugin(self.folder, self.settings, reserved_ids=frozenset(ids), reserved_capabilities=taken)
        await self.registry.register(tool)
        self.tool = tool
        grant = PermissionGrant(subject=f"user:{HARNESS_USER}", tool_id=tool.tool_id, operation="*",
                                max_access=AccessLevel.ADMIN, allow_sensitive=True,
                                description="plugin harness: the plugin under test")
        permissions = PermissionManager(GrantPolicy([grant]), self.registry, self.audit)
        self.orchestrator = Orchestrator.build(self.settings, self.registry, permissions, self.approvals,
                                               self.audit, planner=self._planner)
        return tool

    async def close(self) -> None:
        await self.registry.aclose()

    def capability_for(self, operation: str) -> str:
        """A capability that routes to this operation alone."""
        assert self.tool is not None, "call start() first"
        op = self.tool.spec.operation(operation)
        if op is None:
            raise ValueError(f"plugin {self.tool.tool_id!r} has no operation {operation!r}")
        others = {c for o in self.tool.spec.operations if o.name != operation for c in o.capabilities}
        own = [c for c in op.capabilities if c not in others]
        if not own:
            raise ValueError(f"every capability of {operation!r} is shared with another operation, "
                             "so a plan cannot pick it out; give it one of its own")
        return own[0]

    async def run(self, operation: str, inputs: dict[str, Any], *, approve: bool = True) -> RequestRecord:
        """Run one operation as a one-step plan and return the finished request record."""
        assert self.orchestrator is not None, "call start() first"
        self._planner.capability = self.capability_for(operation)
        self._planner.inputs = inputs
        self._planner.task_id = operation
        record = await self.orchestrator.submit(f"run {self.tool.tool_id}.{operation}", self.user,
                                                idempotency_key=uuid.uuid4().hex)
        if record.state == RequestState.AWAITING_APPROVAL and approve:
            for approval_id in record.pending_approvals.values():
                await self.approvals.decide(approval_id, approver=self.reviewer, approve=True,
                                            note="plugin harness")
            record = await self.orchestrator.resume(record.request_id, self.user)
        return record

    @staticmethod
    def output(record: RequestRecord) -> Any:
        """The operation's output, or ``None`` if it did not succeed."""
        if record.report is None or not record.report.task_results:
            return None
        return record.report.task_results[0].output

    @staticmethod
    def error(record: RequestRecord) -> dict[str, Any] | None:
        """The step's error (code, message), else the request's, else ``None``."""
        if record.report is not None and record.report.task_results:
            err = record.report.task_results[0].error
            if err is not None:
                return err.model_dump(mode="json") if hasattr(err, "model_dump") else dict(err)
        if record.error is not None:
            return record.error.model_dump(mode="json") if hasattr(record.error, "model_dump") else dict(record.error)
        return None

    def audit_events(self, kind: str | None = None) -> list[dict[str, Any]]:
        """Audit events recorded so far (``kind`` e.g. ``"permission.decision"``)."""
        return [e.model_dump(mode="json") for e in self.events.events(kind)]
