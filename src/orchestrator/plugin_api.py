"""The plugin contract: everything a tool plugin may import from the orchestrator.

Plugins import from this module only. Names here are frozen for a contract major version: a
change that could break a plugin (a removed name, a renamed field, a new required field, a
tighter schema rule) bumps ``CONTRACT_VERSION``'s major number, and the loader refuses plugins
built for another major. ``tests/test_plugin_contract.py`` keeps a snapshot of this surface so a
breaking change cannot land by accident.

A plugin is a ``ToolAdapter`` subclass with a ``spec: ToolSpec`` and one ``async def op_<name>(self,
args, ctx)`` per operation. Raise ``TransientToolError`` for failures worth retrying and
``ToolExecutionError`` for the rest. Override ``resource_for`` when an operation touches an
identifiable resource (``"file:reports/q1.csv"``, ``"url:https://…"``); the manifest's
``permissions.resources`` patterns must cover every resource it returns.
"""

from __future__ import annotations

from orchestrator.contracts.context import ExecutionContext
from orchestrator.contracts.tools import (
    AccessLevel,
    ExecutionConstraints,
    OperationSpec,
    ToolSpec,
)
from orchestrator.errors import ToolExecutionError, TransientToolError
from orchestrator.tools.base import RESOURCE_PENDING, ToolAdapter

CONTRACT_VERSION = "1.0"
"""major.minor. A plugin's manifest names the major it was built for (``"contract": "1"``)."""

CONTRACT_MAJOR = CONTRACT_VERSION.split(".")[0]

__all__ = [
    "CONTRACT_MAJOR",
    "CONTRACT_VERSION",
    "RESOURCE_PENDING",
    "AccessLevel",
    "ExecutionConstraints",
    "ExecutionContext",
    "OperationSpec",
    "ToolAdapter",
    "ToolExecutionError",
    "ToolSpec",
    "TransientToolError",
]
