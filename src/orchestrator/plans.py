"""Plans people can see and control: a preview of what a plan will do before it runs, and the
edits a user may make to it.

A preview is computed by code from the routed, authorized plan — never by the LLM — so it states
exactly what will run: each step's tool and operation, the resource it touches (derived by the
tool's adapter from the real arguments, the same way permissions see it), whether it needs
approval, and an expected time and cost from the tools' declared constraints.

Edits are deliberately narrow: drop steps (their dependents go too) and replace literal input
values. The edited plan is routed and authorized again when it runs, under the policy in force
then, so an edit can never widen what the user may do.
"""

from __future__ import annotations

from typing import Any, Mapping

from pydantic import BaseModel, ConfigDict, Field

from orchestrator.contracts import ExecutionPlan, RoutedPlan, TaskSpec
from orchestrator.contracts.plan import find_refs
from orchestrator.contracts.tools import AccessLevel
from orchestrator.errors import PlanEditError
from orchestrator.permissions import PermissionManager, PlanAuthorization
from orchestrator.registry.registry import ToolRegistry

MAX_VALUE_CHARS = 20_000  # one edited input value; whole requests are capped at 20,000 characters too


class StepPreview(BaseModel):
    model_config = ConfigDict(frozen=True)

    task_id: str
    description: str = ""
    tool_id: str
    tool_name: str
    operation: str
    access: str
    resource: str | None = Field(default=None, description="e.g. file:users/alice/sales.csv")
    resource_pending: bool = Field(default=False, description="known only when an earlier step's output arrives")
    needs_approval: bool = False
    depends_on: tuple[str, ...] = ()
    expected_ms: int = 0
    cost: float = 0.0


class PlanPreview(BaseModel):
    """What a plan will do, for the user to check before it runs."""

    model_config = ConfigDict(frozen=True)

    steps: tuple[StepPreview, ...]
    reads: tuple[str, ...] = ()       # resources read (files)
    writes: tuple[str, ...] = ()      # resources written or changed
    approvals: tuple[str, ...] = ()   # steps that will wait for an approver
    expected_ms: int = 0              # along the slowest path: independent steps run in parallel
    cost: float = 0.0                 # relative cost units, as the tools declare them
    notes: tuple[str, ...] = ()       # parts of the request no tool will handle


class PlanEdits(BaseModel):
    """What the user changed before running a previewed plan (kept on the record)."""

    model_config = ConfigDict(frozen=True)

    removed: tuple[str, ...] = ()               # every step dropped, dependents included
    changed: dict[str, tuple[str, ...]] = Field(default_factory=dict)  # task id -> input names replaced


def build_preview(routed: RoutedPlan, authorization: PlanAuthorization | None, registry: ToolRegistry,
                  permissions: PermissionManager) -> PlanPreview:
    plan = routed.plan
    if plan is None:
        return PlanPreview(steps=())
    decisions = authorization.decisions if authorization else {}
    steps, reads, writes = [], [], []
    for task in plan.tasks:
        assert task.tool_id is not None and task.operation is not None
        spec = registry.get(task.tool_id).spec
        op = registry.operation(task.tool_id, task.operation)
        resource, pending = permissions.resource_for(task.tool_id, task.operation, task.inputs)
        decision = decisions.get(task.task_id)
        steps.append(StepPreview(
            task_id=task.task_id, description=task.description, tool_id=task.tool_id, tool_name=spec.name,
            operation=task.operation, access=op.access.value, resource=resource, resource_pending=pending,
            needs_approval=bool(decision and decision.requires_approval) or op.sensitive,
            depends_on=task.depends_on, expected_ms=spec.constraints.expected_latency_ms, cost=spec.constraints.cost,
        ))
        if resource:
            (reads if op.access == AccessLevel.READ else writes).append(resource)
    by_id = {s.task_id: s for s in steps}
    finish: dict[str, int] = {}
    for layer in plan.layers():  # earliest finish of each step, dependencies first
        for tid in layer:
            step = by_id[tid]
            finish[tid] = step.expected_ms + max((finish[d] for d in step.depends_on), default=0)
    notes = tuple([f"Not attempted: {u.task_id} ({u.reason})." for u in routed.unrouted]
                  + [f"Not supported by any available tool: {s}." for s in routed.unsupported])
    return PlanPreview(
        steps=tuple(steps), reads=tuple(dict.fromkeys(reads)), writes=tuple(dict.fromkeys(writes)),
        approvals=tuple(s.task_id for s in steps if s.needs_approval), expected_ms=max(finish.values(), default=0),
        cost=round(sum(s.cost for s in steps), 6), notes=notes,
    )


def _check_value(where: str, value: Any) -> None:
    if find_refs(value):
        raise PlanEditError(f"{where}: references to other steps cannot be added in an edit",
                            details={"input": where})
    if isinstance(value, str) and len(value) > MAX_VALUE_CHARS:
        raise PlanEditError(f"{where}: value is longer than {MAX_VALUE_CHARS} characters", details={"input": where})


def edit_plan(plan: ExecutionPlan, *, remove: set[str] | frozenset[str] = frozenset(),
              inputs: Mapping[str, Mapping[str, Any]] | None = None) -> tuple[ExecutionPlan, PlanEdits]:
    """Apply a user's edits: drop ``remove`` (and every step that depends on them), then replace
    top-level input values. Unknown steps, edits to dropped steps, references and empty results
    are errors: an edit is applied exactly as asked or not at all."""
    inputs = {k: dict(v) for k, v in (inputs or {}).items()}
    ids = {t.task_id for t in plan.tasks}
    unknown = sorted((set(remove) | set(inputs)) - ids)
    if unknown:
        raise PlanEditError(f"no such step(s) in this plan: {', '.join(unknown)}", details={"unknown": unknown})
    kept = plan.without(set(remove)) if remove else plan
    if kept is None:
        raise PlanEditError("every step was removed; cancel the request instead")
    removed = tuple(t.task_id for t in plan.tasks if t.task_id not in {k.task_id for k in kept.tasks})
    edited_removed = sorted(set(inputs) & set(removed))
    if edited_removed:
        raise PlanEditError(f"cannot change inputs of removed step(s): {', '.join(edited_removed)}",
                            details={"removed": edited_removed})
    changed: dict[str, tuple[str, ...]] = {}
    tasks = []
    for task in kept.tasks:
        override = inputs.get(task.task_id)
        if not override:
            tasks.append(task)
            continue
        for key, value in override.items():
            _check_value(f"{task.task_id}.{key}", value)
        data = task.model_dump()
        data["inputs"] = {**task.inputs, **override}
        tasks.append(TaskSpec.model_validate(data))
        changed[task.task_id] = tuple(sorted(override))
    if not removed and not changed:
        return plan, PlanEdits()
    new_plan = ExecutionPlan(request_id=plan.request_id, tasks=tuple(tasks), rationale=plan.rationale)
    return new_plan, PlanEdits(removed=removed, changed=changed)
