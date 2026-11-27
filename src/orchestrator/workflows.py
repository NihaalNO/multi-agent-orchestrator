"""Saved workflows: a plan that worked, saved, reviewed by an admin, and rerun without the LLM.

Saving keeps the exact plan of a successful request (its tools, operations and inputs). Running an
approved workflow skips the planner entirely: the stored plan is routed and authorized again under
the runner's own permissions and the current policy, then executed like any other plan, with its
own record and receipt. That makes reruns deterministic and cheaper, and it means a workflow never
lets anyone do more than they could do themselves.

Review is a second pair of eyes: an admin other than the author approves or rejects it, the way
approvals work for sensitive steps. Only approved workflows run; only their author and admins see
them before that.

Parameters let one input of one step change between runs (another file, another number). A value
must have the type of the saved one and may not reference other steps; everything else stays as
reviewed. The receipt of each run carries the workflow's hash, so it can be tied to what was
reviewed.
"""

from __future__ import annotations

import threading
import uuid
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any, Mapping

from pydantic import BaseModel, ConfigDict, Field

from orchestrator.contracts import ExecutionPlan, TaskSpec
from orchestrator.contracts.plan import IDENTIFIER_PATTERN, find_refs
from orchestrator.errors import PlanEditError
from orchestrator.plans import MAX_VALUE_CHARS
from orchestrator.receipts import digest

MAX_PARAMETERS = 10


class WorkflowStatus(StrEnum):
    PENDING_REVIEW = "pending_review"
    APPROVED = "approved"
    REJECTED = "rejected"
    RETIRED = "retired"


class WorkflowParameter(BaseModel):
    """One input of one step that a run may change. ``default`` is the saved value."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str = Field(pattern=IDENTIFIER_PATTERN, max_length=64)
    task_id: str
    input: str = Field(min_length=1, max_length=128)
    description: str = Field(default="", max_length=300)
    default: str | int | float | bool = ""


class Workflow(BaseModel):
    model_config = ConfigDict(frozen=True)

    workflow_id: str = Field(default_factory=lambda: uuid.uuid4().hex)
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=1000)
    created_by: str
    created_at: datetime
    source_request_id: str
    question: str = ""                  # the request it was saved from, for people reading the list
    tasks: tuple[TaskSpec, ...]
    rationale: str = ""
    parameters: tuple[WorkflowParameter, ...] = ()
    status: WorkflowStatus = WorkflowStatus.PENDING_REVIEW
    reviewed_by: str | None = None
    reviewed_at: datetime | None = None
    review_note: str | None = None
    runs: int = 0

    @property
    def sha256(self) -> str:
        """What was reviewed: the steps and the parameters. Name, status and counters excluded."""
        return digest({"tasks": [t.model_dump(mode="json") for t in self.tasks],
                       "parameters": [p.model_dump(mode="json") for p in self.parameters]})

    def public(self) -> dict[str, Any]:
        return {**self.model_dump(mode="json"), "workflow_sha256": self.sha256}

    def plan(self, request_id: str, values: Mapping[str, Any] | None = None) -> ExecutionPlan:
        """A fresh plan for one run, with parameter ``values`` applied."""
        values = dict(values or {})
        known = {p.name: p for p in self.parameters}
        unknown = sorted(set(values) - set(known))
        if unknown:
            raise PlanEditError(f"no such parameter(s): {', '.join(unknown)}", details={"unknown": unknown})
        changes: dict[str, dict[str, Any]] = {}
        for name, value in values.items():
            p = known[name]
            check_value(name, value, p.default)
            changes.setdefault(p.task_id, {})[p.input] = value
        tasks = []
        for task in self.tasks:
            if task.task_id in changes:
                data = task.model_dump()
                data["inputs"] = {**task.inputs, **changes[task.task_id]}
                task = TaskSpec.model_validate(data)
            tasks.append(task)
        return ExecutionPlan(request_id=request_id, tasks=tuple(tasks), rationale=self.rationale)


def _kind(value: Any) -> str:
    if isinstance(value, bool):
        return "true/false"
    if isinstance(value, (int, float)):
        return "number"
    if isinstance(value, str):
        return "text"
    return type(value).__name__


def check_value(name: str, value: Any, default: Any) -> None:
    if _kind(value) != _kind(default):
        raise PlanEditError(f"parameter {name!r} must be {_kind(default)}, not {_kind(value)}",
                            details={"parameter": name, "expected": _kind(default)})
    if isinstance(value, str) and len(value) > MAX_VALUE_CHARS:
        raise PlanEditError(f"parameter {name!r} is longer than {MAX_VALUE_CHARS} characters",
                            details={"parameter": name})


def check_saveable(plan: ExecutionPlan, parameters: list[WorkflowParameter]) -> tuple[WorkflowParameter, ...]:
    """A plan that uses results of earlier requests cannot stand alone; parameters must name a
    top-level literal input of a step (filled in with its saved value as the default)."""
    for task in plan.tasks:
        if any(r.context is not None for r in find_refs(task.inputs)):
            raise PlanEditError("this plan uses results of earlier requests in the conversation, so it cannot be "
                                "saved on its own; ask the full question in one message and save that",
                                details={"task_id": task.task_id})
    if len(parameters) > MAX_PARAMETERS:
        raise PlanEditError(f"at most {MAX_PARAMETERS} parameters")
    names = [p.name for p in parameters]
    if len(set(names)) != len(names):
        raise PlanEditError("parameter names must be unique")
    targets = [(p.task_id, p.input) for p in parameters]
    if len(set(targets)) != len(targets):
        raise PlanEditError("two parameters change the same input")
    out = []
    by_id = {t.task_id: t for t in plan.tasks}
    for p in parameters:
        task = by_id.get(p.task_id)
        if task is None:
            raise PlanEditError(f"parameter {p.name!r}: no step {p.task_id!r} in this plan", details={"parameter": p.name})
        if p.input not in task.inputs:
            raise PlanEditError(f"parameter {p.name!r}: step {p.task_id!r} has no input {p.input!r}",
                                details={"parameter": p.name})
        saved = task.inputs[p.input]
        if find_refs(saved) or not isinstance(saved, (str, int, float, bool)):
            raise PlanEditError(f"parameter {p.name!r}: only a plain text, number or true/false input can be a parameter",
                                details={"parameter": p.name})
        out.append(p.model_copy(update={"default": saved}))
    return tuple(out)


class WorkflowStore:
    """In-memory workflows (see ``state.SqliteWorkflowStore`` for the durable one)."""

    def __init__(self) -> None:
        self._items: dict[str, Workflow] = {}
        self.lock = threading.Lock()

    def get(self, workflow_id: str) -> Workflow | None:
        return self._items.get(workflow_id)

    def put(self, workflow: Workflow) -> None:
        self._items[workflow.workflow_id] = workflow

    def all(self) -> list[Workflow]:
        return sorted(self._items.values(), key=lambda w: w.created_at)


def now() -> datetime:
    return datetime.now(UTC)
