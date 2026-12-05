"""``python -m orchestrator plugin new <name>``: a working plugin folder to start from."""

from __future__ import annotations

import json
import re
from pathlib import Path

from orchestrator.contracts.tools import IDENTIFIER_PATTERN
from orchestrator.plugin_api import CONTRACT_MAJOR

_MODULE = '''"""{title}: a tool plugin. Edit the spec and handlers; keep plugin.json in step with the spec.

Check it:  python -m orchestrator plugin check {folder}
Run it:    python -m orchestrator plugin run {folder} {op} --input @{folder}/example_input.json
Test it:   python -m pytest {folder}
"""

from __future__ import annotations

from typing import Any

from orchestrator.plugin_api import (
    AccessLevel,
    ExecutionConstraints,
    ExecutionContext,
    OperationSpec,
    ToolAdapter,
    ToolExecutionError,
    ToolSpec,
)


class {cls}(ToolAdapter):
    spec = ToolSpec(
        tool_id="{name}",
        name="{title}",
        description="Describe what this tool does; the planner reads this.",
        version="0.1.0",
        constraints=ExecutionConstraints(timeout_s=10, max_retries=0, expected_latency_ms=200),
        operations=(
            OperationSpec(
                name="{op}",
                description="Count the words in a text. Replace with your operation.",
                capabilities=("{capability}",),
                input_schema={{
                    "type": "object",
                    "properties": {{"text": {{"type": "string", "minLength": 1, "maxLength": 10000}}}},
                    "required": ["text"],
                    "additionalProperties": False,
                }},
                output_schema={{
                    "type": "object",
                    "properties": {{"words": {{"type": "integer"}}}},
                    "required": ["words"],
                    "additionalProperties": False,
                }},
                access=AccessLevel.READ,
            ),
        ),
    )

    # Uncomment when an operation touches something nameable (a file, a URL, an account).
    # Every resource returned must match a pattern in plugin.json's permissions.resources.
    # def resource_for(self, operation: str, args: dict[str, Any]) -> str | None:
    #     return f"{name}:{{args['id']}}"

    async def op_{op}(self, args: dict[str, Any], ctx: ExecutionContext) -> dict[str, Any]:
        text = args["text"].strip()
        if not text:
            raise ToolExecutionError("the text is empty")
        return {{"words": len(text.split())}}
'''

_TEST = '''"""Tests for the {name} plugin, run through the orchestrator's real pipeline."""

import asyncio
from pathlib import Path

from orchestrator.plugins.testing import PluginHarness

HERE = Path(__file__).parent


def test_{op}_counts_words():
    async def go():
        async with PluginHarness(HERE) as h:
            record = await h.run("{op}", {{"text": "one two three"}})
            assert record.state.value == "completed", h.error(record)
            assert h.output(record) == {{"words": 3}}
            assert record.receipt.steps[0].tool_id == "{name}"

    asyncio.run(go())


def test_bad_input_is_refused_before_the_plugin_runs():
    async def go():
        async with PluginHarness(HERE) as h:
            record = await h.run("{op}", {{"text": 42}})
            assert record.state.value != "completed"

    asyncio.run(go())
'''


def _class_name(name: str) -> str:
    return "".join(part.capitalize() for part in name.split("_")) + "Tool"


def new_plugin(parent: Path, name: str, *, owner: str = "Your team") -> Path:
    """Create ``parent/name`` with plugin.json, the module, a test and an example input. Never overwrites."""
    if not re.fullmatch(IDENTIFIER_PATTERN, name):
        raise ValueError(f"plugin names are lower case letters, digits and _ and start with a letter: {name!r}")
    folder = parent / name
    if folder.exists():
        raise FileExistsError(f"{folder} already exists")
    op = "count_words"
    capability = f"{name}.text.count_words"
    cls = _class_name(name)
    title = name.replace("_", " ").title()
    manifest = {
        "manifest_version": 1,
        "name": name,
        "version": "0.1.0",
        "owner": owner,
        "description": "Describe what this plugin does for the operator who installs it.",
        "contract": CONTRACT_MAJOR,
        "entry": f"{name}:{cls}",
        "operations": {op: {"capabilities": [capability], "access": "read", "sensitive": False}},
        "permissions": {"resources": []},
        "limits": {"max_output_bytes": 65536},
        "requires": [],
    }
    folder.mkdir(parents=True)
    (folder / "plugin.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    shown = folder.as_posix()
    (folder / f"{name}.py").write_text(
        _MODULE.format(name=name, cls=cls, title=title, op=op, capability=capability, folder=shown), encoding="utf-8")
    (folder / f"test_{name}.py").write_text(_TEST.format(name=name, op=op), encoding="utf-8")
    (folder / "example_input.json").write_text(json.dumps({"text": "one two three"}) + "\n", encoding="utf-8")
    return folder
