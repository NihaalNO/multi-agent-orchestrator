"""Policy simulation: what would a proposed policy have done to recent requests?

Every stored request is re-checked twice, under the current policy and under the proposed one,
with the same registry, the same users and roles, and the same planned steps. Only the policy
differs, so every difference in the report is caused by the policy change:

    This change would allow 14 more requests and block 2.

What is re-checked for each request:

- the steps that were routed (``record.plan`` with ``record.routing``): the tool and operation
  that ran or would have run, with their planned inputs;
- plans that routing or authorization refused (``record.proposed_plan``: the planner's plan, or
  an edited preview or a workflow's plan): a step bound to a tool is checked against it; an
  unbound step tries every available tool that provides its capability, as the router would,
  and the best outcome counts.

Inputs that refer to an upstream step's output have no known resource yet; resource-scoped
grants then match provisionally, as at planning time. The report marks such steps.

Not simulated, with the reason: requests with no plan (the planner never got as far, or the
tools it needed were hidden from it), users no longer in the principals file, and tools no
longer registered. A request whose planner could not see a tool cannot be replayed without
asking the planner again; the report says how many there are.

Pure and synchronous: no tool runs, no LLM is called, nothing is written.
"""

from __future__ import annotations

import json
from collections import Counter
from datetime import datetime
from typing import Any, Callable, Iterable, Literal

from pydantic import BaseModel, ConfigDict, Field

from orchestrator.contracts import (
    DenialExplanation,
    ExecutionPlan,
    PermissionGrant,
    Principal,
    TaskSpec,
)
from orchestrator.observability.audit import AuditLog
from orchestrator.permissions.manager import PermissionManager
from orchestrator.permissions.policy import GrantPolicy
from orchestrator.registry.registry import ToolRegistry

Outcome = Literal["allowed", "approval", "denied"]
Change = Literal["newly_allowed", "newly_blocked", "approval_added", "approval_removed", "unchanged"]
_RANK = {"denied": 0, "approval": 1, "allowed": 2}
TEXT_PREVIEW = 120


class StepCheck(BaseModel):
    model_config = ConfigDict(frozen=True)

    task_id: str
    capability: str
    tool_id: str | None = Field(description="The tool the outcome is for; None when no tool provides the step.")
    operation: str | None = None
    resource: str | None = None
    provisional: bool = False
    before: Outcome
    after: Outcome
    before_reason: str
    after_reason: str
    explanation: DenialExplanation | None = Field(default=None, description="Why it is denied after the change.")


class SimulatedRequest(BaseModel):
    model_config = ConfigDict(frozen=True)

    request_id: str
    user_id: str
    created_at: datetime
    state: str = Field(description="What actually happened to the request.")
    text: str
    before: Outcome
    after: Outcome
    change: Change
    steps: tuple[StepCheck, ...] = Field(description="Steps whose outcome changes (all steps with include_unchanged).")


class Skipped(BaseModel):
    model_config = ConfigDict(frozen=True)

    request_id: str
    user_id: str
    reason: str


class PolicyDiff(BaseModel):
    model_config = ConfigDict(frozen=True)

    added: tuple[PermissionGrant, ...] = ()
    removed: tuple[PermissionGrant, ...] = ()


class SimulationReport(BaseModel):
    model_config = ConfigDict(frozen=True)

    summary: str
    considered: int
    simulated: int
    counts: dict[str, int]
    diff: PolicyDiff
    requests: tuple[SimulatedRequest, ...]
    skipped: tuple[Skipped, ...]
    skipped_reasons: dict[str, int]


def policy_diff(current: Iterable[PermissionGrant], proposed: Iterable[PermissionGrant]) -> PolicyDiff:
    def key(g: PermissionGrant) -> str:
        return json.dumps(g.model_dump(mode="json"), sort_keys=True)

    cur = {key(g): g for g in current}
    new = {key(g): g for g in proposed}
    return PolicyDiff(added=tuple(new[k] for k in new if k not in cur),
                      removed=tuple(cur[k] for k in cur if k not in new))


def _change(before: Outcome, after: Outcome) -> Change:
    if before == after:
        return "unchanged"
    if before == "denied":
        return "newly_allowed"
    if after == "denied":
        return "newly_blocked"
    return "approval_added" if after == "approval" else "approval_removed"


def _outcome(decision) -> Outcome:
    if not decision.allowed:
        return "denied"
    return "approval" if decision.requires_approval else "allowed"


class _Checker:
    """Checks one step under one policy, the way routing and authorization would."""

    def __init__(self, manager: PermissionManager, registry: ToolRegistry) -> None:
        self._manager = manager
        self._registry = registry

    def bound(self, principal: Principal, tool_id: str, operation: str, inputs: dict[str, Any]):
        return self._manager.check(principal, tool_id, operation, inputs, audit=False)

    def best(self, principal: Principal, task: TaskSpec):
        """Best decision among available providers of the capability (the router takes the
        first permitted one), with the provider it is for. ``None`` when nothing provides it."""
        best = None
        for m in self._registry.find_by_capability(task.capability, available_only=True):
            d = self._manager.check(principal, m.tool_id, m.operation, task.inputs, audit=False)
            if best is None or _RANK[_outcome(d)] > _RANK[_outcome(best[0])]:
                best = (d, m.tool_id, m.operation)
        return best


def simulate(
    records: Iterable[Any],
    *,
    registry: ToolRegistry,
    current: Iterable[PermissionGrant],
    proposed: Iterable[PermissionGrant],
    principal_for: Callable[[str], Principal | None],
    include_unchanged: bool = False,
) -> SimulationReport:
    current, proposed = tuple(current), tuple(proposed)
    quiet = AuditLog()  # simulated checks are not real decisions; keep them out of the audit trail
    before = _Checker(PermissionManager(GrantPolicy(current), registry, quiet), registry)
    after = _Checker(PermissionManager(GrantPolicy(proposed), registry, quiet), registry)

    results: list[SimulatedRequest] = []
    skipped: list[Skipped] = []
    counts: Counter[str] = Counter()
    considered = 0
    for record in records:
        considered += 1
        principal = principal_for(record.user_id)
        reason = None
        steps: list[StepCheck] = []
        if principal is None:
            reason = "the user is no longer in the principals file"
        else:
            steps, reason = _steps(record, principal, before, after, registry)
        if reason is not None:
            skipped.append(Skipped(request_id=record.request_id, user_id=record.user_id, reason=reason))
            continue
        b = min((s.before for s in steps), key=_RANK.__getitem__)
        a = min((s.after for s in steps), key=_RANK.__getitem__)
        change = _change(b, a)
        counts[change] += 1
        if change == "unchanged" and not include_unchanged:
            continue
        shown = steps if include_unchanged else [s for s in steps if s.before != s.after]
        results.append(SimulatedRequest(
            request_id=record.request_id, user_id=record.user_id, created_at=record.created_at,
            state=record.state.value, text=record.text[:TEXT_PREVIEW], before=b, after=a, change=change,
            steps=tuple(shown),
        ))

    simulated = sum(counts.values())
    full_counts = {k: counts.get(k, 0) for k in
                   ("newly_allowed", "newly_blocked", "approval_added", "approval_removed", "unchanged")}
    reasons = Counter(s.reason for s in skipped)
    order = {"newly_blocked": 0, "newly_allowed": 1, "approval_added": 2, "approval_removed": 3, "unchanged": 4}
    results.sort(key=lambda r: (order[r.change], -r.created_at.timestamp()))
    return SimulationReport(
        summary=_summary(full_counts, simulated, len(skipped)), considered=considered, simulated=simulated,
        counts=full_counts, diff=policy_diff(current, proposed), requests=tuple(results),
        skipped=tuple(skipped), skipped_reasons=dict(reasons),
    )


def _steps(record, principal: Principal, before: _Checker, after: _Checker,
           registry: ToolRegistry) -> tuple[list[StepCheck], str | None]:
    # A refused plan is the latest thing asked for (an edited preview keeps its original plan too).
    refused: ExecutionPlan | None = getattr(record, "proposed_plan", None)
    plan = refused or record.plan
    if plan is None or not plan.tasks:
        return [], "no plan to re-check (the planner did not produce one, or the tools were hidden from it)"
    bound = {d.task_id: d for d in record.routing} if refused is None else {}
    steps: list[StepCheck] = []
    for task in plan.tasks:
        decision = bound.get(task.task_id)
        tool_id = decision.tool_id if decision else task.tool_id
        operation = decision.operation if decision else task.operation
        if tool_id and operation:
            if tool_id not in registry or registry.get(tool_id).spec.operation(operation) is None:
                return [], f"tool {tool_id}.{operation} is no longer registered"
            db = before.bound(principal, tool_id, operation, task.inputs)
            da = after.bound(principal, tool_id, operation, task.inputs)
        else:
            pb, pa = before.best(principal, task), after.best(principal, task)
            if pb is None or pa is None:
                return [], f"no available tool provides {task.capability!r}"
            (db, tool_b, op_b), (da, tool_id, operation) = pb, pa
            if _outcome(da) == "denied" and _outcome(db) != "denied":
                tool_id, operation = tool_b, op_b  # name the tool that stops working
        resource, pending = before._manager.resource_for(tool_id, operation, task.inputs)
        steps.append(StepCheck(
            task_id=task.task_id, capability=task.capability, tool_id=tool_id, operation=operation,
            resource=resource, provisional=pending or db.provisional or da.provisional,
            before=_outcome(db), after=_outcome(da), before_reason=db.reason, after_reason=da.reason,
            explanation=da.explanation if not da.allowed else None,
        ))
    return steps, None


def _summary(counts: dict[str, int], simulated: int, skipped: int) -> str:
    if simulated == 0:
        text = "No request could be re-checked."
    else:
        parts = []
        allowed, blocked = counts["newly_allowed"], counts["newly_blocked"]
        if allowed:
            parts.append(f"allow {allowed} more request{'s' if allowed != 1 else ''}")
        if blocked:
            parts.append(f"block {blocked}" if allowed else f"block {_n(blocked)}")
        text = ("This change would " + " and ".join(parts) + "." if parts
                else f"This change would not change whether any of the {_n(simulated)} is allowed.")
        approvals = []
        if counts["approval_added"]:
            approvals.append(f"{_n(counts['approval_added'])} more would need approval")
        if counts["approval_removed"]:
            approvals.append(f"{_n(counts['approval_removed'])} would no longer need approval")
        if approvals:
            text += " " + "; ".join(approvals).capitalize() + "."
    if skipped:
        text += f" {_n(skipped)} could not be re-checked."
    return text


def _n(count: int) -> str:
    return f"{count} request{'s' if count != 1 else ''}"


__all__ = ["PolicyDiff", "SimulatedRequest", "SimulationReport", "Skipped", "StepCheck", "policy_diff", "simulate"]
