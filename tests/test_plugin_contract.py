"""The plugin contract is frozen per major version.

``contract_surface()`` describes everything a plugin can rely on: the names in
``orchestrator.plugin_api``, the fields of the models it builds, the access levels, the
``ToolAdapter`` methods it may override, and the manifest format. If this test fails you changed
that surface. A compatible change (a new optional field, a new name) bumps the minor version; a
breaking one bumps the major, which makes the loader refuse plugins built for the old one.
Then regenerate the snapshot:

    python tests/test_plugin_contract.py --write
"""

from __future__ import annotations

import inspect
import json
import sys
from enum import Enum
from pathlib import Path

from pydantic import BaseModel

SNAPSHOT = Path(__file__).with_name("plugin_contract_snapshot.json")


def _model(cls: type[BaseModel]) -> dict:
    out = {}
    for name, field in cls.model_fields.items():
        out[name] = {"type": str(field.annotation).replace("typing.", ""), "required": field.is_required(),
                     "constraints": sorted(repr(c) for c in field.metadata)}
        if not field.is_required() and field.default_factory is None:
            default = field.default
            out[name]["default"] = default.value if isinstance(default, Enum) else (
                default if isinstance(default, (str, int, float, bool, type(None))) else repr(default))
    return out


def contract_surface() -> dict:
    import orchestrator.plugin_api as api
    from orchestrator.plugins import manifest as m

    adapter_methods = {
        name: str(inspect.signature(getattr(api.ToolAdapter, name)))
        for name in ("resource_for", "health_check", "aclose", "invoke", "handler", "missing_handlers", "out_of_scope")
    }
    return {
        "contract_version": api.CONTRACT_VERSION,
        "names": sorted(api.__all__),
        "access_levels": [a.value for a in api.AccessLevel],
        "models": {cls.__name__: _model(cls) for cls in (
            api.ToolSpec, api.OperationSpec, api.ExecutionConstraints, api.ExecutionContext,
            m.PluginManifest, m.ManifestOperation, m.ManifestPermissions, m.ManifestLimits)},
        "tool_adapter": adapter_methods,
        "handler_prefix": "op_",
        "errors": {cls.__name__: cls.code for cls in (api.ToolExecutionError, api.TransientToolError)},
    }


def test_plugin_contract_matches_its_snapshot():
    current = contract_surface()
    stored = json.loads(SNAPSHOT.read_text(encoding="utf-8"))
    assert current == stored, (
        "The plugin contract changed. Bump CONTRACT_VERSION in orchestrator/plugin_api.py (major for a "
        "breaking change), then run: python tests/test_plugin_contract.py --write")


def test_contract_version_and_major_agree():
    import orchestrator.plugin_api as api

    assert api.CONTRACT_MAJOR == api.CONTRACT_VERSION.split(".")[0]
    assert json.loads(SNAPSHOT.read_text(encoding="utf-8"))["contract_version"] == api.CONTRACT_VERSION


if __name__ == "__main__" and "--write" in sys.argv:
    SNAPSHOT.write_text(json.dumps(contract_surface(), indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"wrote {SNAPSHOT}")
