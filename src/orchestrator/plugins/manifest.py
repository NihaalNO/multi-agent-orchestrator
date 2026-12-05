"""``plugin.json``: what a plugin declares, and what the operator reviews before installing it.

The manifest repeats what the code's ``ToolSpec`` says about each operation (capabilities,
access level, approval) so the operator can review a plugin without reading its code. The
loader refuses a plugin whose code and manifest disagree, which means a plugin cannot quietly
ask for more than the operator approved.
"""

from __future__ import annotations

from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from orchestrator.contracts.tools import CAPABILITY_PATTERN, IDENTIFIER_PATTERN, AccessLevel

MANIFEST_FILE = "plugin.json"
MANIFEST_MAX_BYTES = 64 * 1024
ENTRY_PATTERN = r"^[a-z_][a-z0-9_]*:[A-Za-z_][A-Za-z0-9_]*$"
VERSION_PATTERN = r"^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$"
REQUIREMENT_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9._-]*$"


class _Strict(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")


class ManifestOperation(_Strict):
    capabilities: tuple[str, ...] = Field(min_length=1)
    access: AccessLevel = AccessLevel.READ
    sensitive: bool = False

    @field_validator("capabilities")
    @classmethod
    def _names(cls, value: tuple[str, ...]) -> tuple[str, ...]:
        import re

        bad = [c for c in value if not re.fullmatch(CAPABILITY_PATTERN, c)]
        if bad:
            raise ValueError(f"invalid capability names: {bad}")
        return value


class ManifestPermissions(_Strict):
    resources: tuple[str, ...] = Field(
        default=(),
        description="Glob patterns (case-insensitive) covering every resource the plugin's "
                    "resource_for may return. Empty: its operations touch no resource.",
    )

    @field_validator("resources")
    @classmethod
    def _patterns(cls, value: tuple[str, ...]) -> tuple[str, ...]:
        for p in value:
            if not p or p.strip() != p or len(p) > 512:
                raise ValueError(f"invalid resource pattern {p!r}")
        return value


class ManifestLimits(_Strict):
    max_output_bytes: int = Field(default=256 * 1024, ge=1, le=64 * 1024 * 1024)


class PluginManifest(_Strict):
    manifest_version: Literal[1] = 1
    name: str = Field(pattern=IDENTIFIER_PATTERN, description="Also the tool_id; must match the folder name.")
    version: str = Field(pattern=VERSION_PATTERN)
    owner: str = Field(min_length=1, max_length=200)
    description: str = Field(min_length=1, max_length=2000)
    contract: str = Field(pattern=r"^\d+$", description="The plugin contract major it was built for.")
    entry: str = Field(pattern=ENTRY_PATTERN, description="module:Class, the module a .py file in the folder.")
    operations: dict[str, ManifestOperation] = Field(min_length=1)
    permissions: ManifestPermissions = ManifestPermissions()
    limits: ManifestLimits = ManifestLimits()
    requires: tuple[str, ...] = Field(default=(), description="Python distributions that must be installed.")

    @field_validator("operations")
    @classmethod
    def _op_names(cls, value: dict[str, ManifestOperation]) -> dict[str, ManifestOperation]:
        import re

        bad = [n for n in value if not re.fullmatch(IDENTIFIER_PATTERN, n)]
        if bad:
            raise ValueError(f"invalid operation names: {bad}")
        return value

    @field_validator("requires")
    @classmethod
    def _requirements(cls, value: tuple[str, ...]) -> tuple[str, ...]:
        import re

        bad = [r for r in value if not re.fullmatch(REQUIREMENT_PATTERN, r)]
        if bad:
            raise ValueError(f"requires lists distribution names only (no versions or URLs): {bad}")
        return value

    @property
    def module(self) -> str:
        return self.entry.split(":")[0]

    @property
    def class_name(self) -> str:
        return self.entry.split(":")[1]

    @property
    def capabilities(self) -> frozenset[str]:
        return frozenset(c for op in self.operations.values() for c in op.capabilities)


class ManifestError(ValueError):
    pass


def read_manifest(folder: Path) -> PluginManifest:
    path = folder / MANIFEST_FILE
    if path.is_symlink():
        raise ManifestError(f"{MANIFEST_FILE} is a symbolic link")
    if not path.is_file():
        raise ManifestError(f"no {MANIFEST_FILE}")
    if path.stat().st_size > MANIFEST_MAX_BYTES:
        raise ManifestError(f"{MANIFEST_FILE} is larger than {MANIFEST_MAX_BYTES} bytes")
    try:
        return PluginManifest.model_validate_json(path.read_bytes())
    except ValidationError as exc:
        problems = "; ".join(
            f"{'.'.join(str(p) for p in e['loc']) or 'manifest'}: {e['msg']}"
            for e in exc.errors(include_url=False, include_input=False)
        )
        raise ManifestError(f"invalid {MANIFEST_FILE}: {problems}") from None
