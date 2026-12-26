"""Planners: turn a request into a ``PlanProposal``.

A planner only *proposes*. Everything it returns is re-validated by ``ExecutionPlan`` (structure)
and ``CapabilityRouter`` (tools, capabilities, inputs) before anything runs.

All built-in LLM and rule-based planners have been removed; use explicit plans, saved workflows,
or inject a custom ``Planner`` implementation when calling ``Orchestrator`` directly.
"""

from __future__ import annotations

import json
import re
from typing import Any, Callable, Protocol, runtime_checkable

from pydantic import BaseModel, ConfigDict, ValidationError

from orchestrator.contracts import (
    ExecutionPlan,
    OperationSpec,
    PlanningRequest,
    PlanProposal,
    TaskSpec,
    ToolSpec,
)
from orchestrator.errors import PlanError
from orchestrator.registry.registry import ToolRegistry


@runtime_checkable
class Planner(Protocol):
    name: str

    async def plan(self, request: PlanningRequest, catalog: "ToolCatalog") -> PlanProposal: ...


# --- Catalog ----------------------------------------------------------------------------------


class CatalogEntry(BaseModel):
    model_config = ConfigDict(frozen=True)

    capability: str
    tool_id: str
    operation: str
    description: str
    input_schema: dict[str, Any]
    access: str
    sensitive: bool


class ToolCatalog(BaseModel):
    """What the planner is allowed to know about tools: capabilities, descriptions and input
    schemas of *available* operations. Deliberately excludes runtime state and endpoints."""

    model_config = ConfigDict(frozen=True)

    entries: tuple[CatalogEntry, ...]

    @classmethod
    def from_registry(
        cls,
        registry: ToolRegistry,
        include: Callable[[ToolSpec, OperationSpec], bool] | None = None,
    ) -> "ToolCatalog":
        """``include`` filters operations (e.g. to those the principal could ever use), so the
        planner does not design plans around tools it would be refused."""
        entries = []
        for d in registry.list_tools(include_unavailable=False):
            for op in d.spec.operations:
                if include is not None and not include(d.spec, op):
                    continue
                for cap in op.capabilities:
                    entries.append(
                        CatalogEntry(
                            capability=cap,
                            tool_id=d.spec.tool_id,
                            operation=op.name,
                            description=f"{d.spec.name}: {op.description}",
                            input_schema=op.input_schema,
                            access=op.access.value,
                            sensitive=op.sensitive,
                        )
                    )
        entries.sort(key=lambda e: (e.capability, e.tool_id, e.operation))
        return cls(entries=tuple(entries))

    @property
    def capabilities(self) -> set[str]:
        return {e.capability for e in self.entries}

    def to_prompt_json(self) -> str:
        """Stable (sorted) JSON so identical catalogs produce identical prompts."""
        return json.dumps([e.model_dump() for e in self.entries], sort_keys=True, indent=1)


def build_proposal(
    *,
    request_id: str,
    planner: str,
    tasks: list[dict[str, Any]],
    unsupported: list[str] | tuple[str, ...] = (),
    rationale: str = "",
) -> PlanProposal:
    """Validate raw task dicts into a ``PlanProposal``. Any structural problem (bad ids,
    unknown dependencies, cycles) becomes a ``PlanError`` — never a partially trusted plan."""
    plan = None
    if tasks:
        try:
            plan = ExecutionPlan(
                request_id=request_id,
                tasks=tuple(TaskSpec.model_validate(t) for t in tasks),
                rationale=rationale,
            )
        except ValidationError as exc:
            raise PlanError(
                f"planner {planner!r} produced an invalid plan",
                details={"errors": exc.errors(include_url=False, include_input=False)},
            ) from exc
        except PlanError as exc:
            exc.details.setdefault("planner", planner)
            raise
    return PlanProposal(
        request_id=request_id,
        plan=plan,
        unsupported=tuple(unsupported),
        rationale=rationale,
        planner=planner,
    )


# --- Rule-based planner ---------------------------------------------------------------------

MEAN_CODE = """\
rows = inputs["rows"]
wanted = inputs["column"].lower()
column = next((c for c in (rows[0].keys() if rows else []) if c.lower() == wanted), None)
if column is None:
    raise KeyError(f"column {inputs['column']!r} not found")
values = [float(r[column]) for r in rows if str(r.get(column, "")).strip() != ""]
if not values:
    raise ValueError(f"column {column!r} has no numeric values")
result = {"column": column, "mean": sum(values) / len(values), "count": len(values)}
"""

class NoPlanner:
    """Placeholder planner when no planner backend is configured."""

    name = "none"

    async def plan(self, request: PlanningRequest, catalog: ToolCatalog) -> PlanProposal:
        return build_proposal(
            request_id=request.request_id,
            planner=self.name,
            tasks=[],
            unsupported=[request.text],
            rationale="no planner configured; run explicit plans or saved workflows",
        )
