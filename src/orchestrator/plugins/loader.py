"""Loading plugins from ``ORCH_PLUGIN_DIR``.

Each plugin is a folder holding ``plugin.json`` and the module its ``entry`` names::

    plugins/
      currency/
        plugin.json        {"name": "currency", "entry": "currency:CurrencyTool", ...}
        currency.py

A plugin is refused, with a reason, when:

- the manifest is missing, too large, invalid, or names another contract major;
- its folder name and manifest name differ, or the name is a built-in tool's;
- the entry module is not a regular ``.py`` file inside the folder (symbolic links refused);
- a distribution it ``requires`` is not installed;
- importing the module or building the class fails;
- the class is not a ``ToolAdapter`` with a ``ToolSpec`` and an async handler per operation;
- the code's spec and the manifest disagree (tool id, version, operations, capabilities,
  access level, approval), or the spec is not in-process;
- an operation's timeout is above ``ORCH_PLUGIN_MAX_TIMEOUT_S``;
- one of its capabilities is already served by a built-in tool or an earlier plugin (so a
  plugin cannot take over routing for ``file.read.csv`` and see everyone's file reads);
- the registry refuses it.

A refused plugin is reported (``GET /admin/plugins``, ``check-config``, the audit event
``plugin.rejected``) and skipped; the server still starts.
"""

from __future__ import annotations

import importlib.metadata
import importlib.util
import inspect
import itertools
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from orchestrator.config import Settings
from orchestrator.contracts.tools import ToolSpec, Transport
from orchestrator.observability.audit import AuditLog
from orchestrator.plugin_api import CONTRACT_MAJOR
from orchestrator.plugins.manifest import MANIFEST_FILE, ManifestError, PluginManifest, read_manifest
from orchestrator.plugins.tool import PluginTool
from orchestrator.registry.registry import ToolRegistry, _build_validators
from orchestrator.tools.base import ToolAdapter

MODULE_PREFIX = "orch_plugin"
_load_counter = itertools.count(1)


class PluginLoadError(Exception):
    def __init__(self, name: str, reason: str) -> None:
        super().__init__(f"{name}: {reason}")
        self.name = name
        self.reason = reason


def builtin_specs() -> list[ToolSpec]:
    """Specs of the built-in tools, registered or not: their ids and capabilities are reserved."""
    from orchestrator.tools import file_processing, python_exec, web_search

    return [file_processing.SPEC, python_exec.SPEC, web_search.build_spec()]


def _reserved(registry: ToolRegistry | None = None) -> tuple[set[str], dict[str, str]]:
    """Tool ids and capabilities (capability -> tool) a plugin may not take."""
    ids: set[str] = set()
    taken: dict[str, str] = {}
    specs = builtin_specs() + ([d.spec for d in registry.list_tools()] if registry is not None else [])
    for spec in specs:
        ids.add(spec.tool_id)
        taken.update({c: spec.tool_id for c in spec.capabilities})
    return ids, taken


@dataclass(frozen=True)
class Rejected:
    folder: str
    name: str
    reason: str

    def to_dict(self) -> dict[str, str]:
        return {"folder": self.folder, "name": self.name, "reason": self.reason}


@dataclass
class PluginReport:
    plugin_dir: str | None
    loaded: list[dict[str, Any]] = field(default_factory=list)
    rejected: list[Rejected] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {"plugin_dir": self.plugin_dir, "loaded": self.loaded,
                "rejected": [r.to_dict() for r in self.rejected]}


def discover(plugin_dir: Path) -> list[Path]:
    """Plugin folders, in name order. Hidden folders and ``__pycache__`` are skipped."""
    if not plugin_dir.is_dir():
        return []
    return sorted(p for p in plugin_dir.iterdir()
                  if p.is_dir() and not p.name.startswith((".", "_")))


def load_plugin(
    folder: Path,
    settings: Settings,
    *,
    reserved_ids: frozenset[str] = frozenset(),
    reserved_capabilities: dict[str, str] | None = None,
) -> PluginTool:
    """Build one plugin, checked against its manifest. ``reserved_capabilities`` maps each
    capability already taken to the tool that serves it. Raises ``PluginLoadError``."""
    label = folder.name
    if folder.is_symlink():
        raise PluginLoadError(label, "the plugin folder is a symbolic link")
    try:
        manifest = read_manifest(folder)
    except ManifestError as exc:
        raise PluginLoadError(label, str(exc)) from None
    name = manifest.name
    if folder.name != name:
        raise PluginLoadError(label, f"folder name {folder.name!r} differs from the manifest name {name!r}")
    if name in reserved_ids:
        raise PluginLoadError(name, f"{name!r} is the name of a built-in or already loaded tool")
    if manifest.contract != CONTRACT_MAJOR:
        raise PluginLoadError(name, f"built for plugin contract {manifest.contract}; this server runs "
                                    f"contract {CONTRACT_MAJOR}")
    missing = [r for r in manifest.requires if not _installed(r)]
    if missing:
        raise PluginLoadError(name, f"required distributions are not installed: {missing}")
    taken = reserved_capabilities or {}
    clashes = sorted(f"{c} ({taken[c]})" for c in manifest.capabilities if c in taken)
    if clashes:
        raise PluginLoadError(name, f"capabilities already served by another tool: {clashes}")

    cls = _import_entry(folder, manifest)
    try:
        inner = cls()
    except Exception as exc:  # noqa: BLE001
        raise PluginLoadError(name, f"{manifest.entry}() failed: {type(exc).__name__}: {str(exc)[:300]}") from None
    _check_against_manifest(inner, manifest, settings)
    return PluginTool(inner, manifest, folder.resolve(),
                      max_output_bytes=settings.plugin_max_output_bytes, workers=settings.plugin_workers)


def _installed(distribution: str) -> bool:
    try:
        importlib.metadata.version(distribution)
        return True
    except importlib.metadata.PackageNotFoundError:
        return False


def _import_entry(folder: Path, manifest: PluginManifest) -> type[ToolAdapter]:
    name = manifest.name
    root = folder.resolve()
    source = folder / f"{manifest.module}.py"
    if source.is_symlink():
        raise PluginLoadError(name, f"{source.name} is a symbolic link")
    if not source.is_file():
        raise PluginLoadError(name, f"entry module {source.name} not found in the plugin folder")
    resolved = source.resolve()
    if resolved.parent != root:
        raise PluginLoadError(name, f"entry module {source.name} resolves outside the plugin folder")

    # A fresh module name per load: a reload never reuses a stale module, and plugins cannot
    # shadow each other's (or the orchestrator's) modules.
    module_name = f"{MODULE_PREFIX}_{next(_load_counter)}_{name}"
    spec = importlib.util.spec_from_file_location(module_name, resolved)
    if spec is None or spec.loader is None:
        raise PluginLoadError(name, f"cannot import {source.name}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    try:
        spec.loader.exec_module(module)
    except BaseException as exc:  # noqa: BLE001 - SystemExit at import must not stop the server
        sys.modules.pop(module_name, None)
        raise PluginLoadError(name, f"importing {source.name} failed: {type(exc).__name__}: {str(exc)[:300]}") from None
    cls = getattr(module, manifest.class_name, None)
    if not (inspect.isclass(cls) and issubclass(cls, ToolAdapter)):
        sys.modules.pop(module_name, None)
        raise PluginLoadError(name, f"{manifest.entry} is not a ToolAdapter subclass")
    return cls


def _check_against_manifest(inner: ToolAdapter, manifest: PluginManifest, settings: Settings) -> None:
    name = manifest.name
    spec = getattr(inner, "spec", None)
    if not isinstance(spec, ToolSpec):
        raise PluginLoadError(name, f"{manifest.entry} has no ToolSpec 'spec'")
    problems: list[str] = []
    if spec.tool_id != name:
        problems.append(f"spec.tool_id is {spec.tool_id!r}, manifest name is {name!r}")
    if spec.version != manifest.version:
        problems.append(f"spec.version is {spec.version!r}, manifest version is {manifest.version!r}")
    if spec.transport != Transport.INPROCESS:
        problems.append("only in-process plugins are supported")
    declared = set(manifest.operations)
    coded = {op.name for op in spec.operations}
    if coded - declared:
        problems.append(f"operations missing from the manifest: {sorted(coded - declared)}")
    if declared - coded:
        problems.append(f"operations in the manifest but not in the code: {sorted(declared - coded)}")
    for op in spec.operations:
        m = manifest.operations.get(op.name)
        if m is None:
            continue
        if set(op.capabilities) != set(m.capabilities):
            problems.append(f"{op.name}: capabilities {sorted(op.capabilities)} differ from the manifest's "
                            f"{sorted(m.capabilities)}")
        if op.access != m.access:
            problems.append(f"{op.name}: access is {op.access.value}, manifest says {m.access.value}")
        if op.sensitive != m.sensitive:
            problems.append(f"{op.name}: sensitive is {op.sensitive}, manifest says {m.sensitive}")
        timeout = spec.timeout_for(op.name)
        if timeout > settings.plugin_max_timeout_s:
            problems.append(f"{op.name}: timeout {timeout:g}s is above the {settings.plugin_max_timeout_s:g}s limit")
    missing = inner.missing_handlers()
    if missing:
        problems.append(f"operations without an async op_<name> handler: {missing}")
    if problems:
        raise PluginLoadError(name, "; ".join(problems))


class PluginLoader:
    """Loads every plugin in ``settings.plugin_dir`` into a registry, and reloads on request."""

    def __init__(self, settings: Settings, audit: AuditLog | None = None) -> None:
        self._settings = settings
        self._audit = audit or AuditLog()
        self._loaded: dict[str, PluginTool] = {}
        self._report = PluginReport(plugin_dir=str(settings.plugin_dir) if settings.plugin_dir else None)

    @property
    def report(self) -> PluginReport:
        return self._report

    @property
    def loaded(self) -> dict[str, PluginTool]:
        return dict(self._loaded)

    async def load_all(self, registry: ToolRegistry) -> PluginReport:
        """Unregister the plugins this loader loaded before, then load the folder afresh."""
        for tool_id in list(self._loaded):
            if tool_id in registry:
                await registry.unregister(tool_id)
            self._audit.record("plugin.unloaded", tool_id=tool_id)
        self._loaded.clear()
        report = PluginReport(plugin_dir=str(self._settings.plugin_dir) if self._settings.plugin_dir else None)
        if self._settings.plugin_dir is None:
            self._report = report
            return report

        reserved_ids, taken = _reserved(registry)

        for folder in discover(self._settings.plugin_dir):
            try:
                tool = load_plugin(folder, self._settings, reserved_ids=frozenset(reserved_ids),
                                   reserved_capabilities=taken)
                await registry.register(tool)
            except PluginLoadError as exc:
                self._reject(report, folder, exc.name, exc.reason)
                continue
            except Exception as exc:  # noqa: BLE001 - registry refusals (schemas, duplicates)
                self._reject(report, folder, folder.name, f"{type(exc).__name__}: {exc}")
                continue
            self._loaded[tool.tool_id] = tool
            reserved_ids.add(tool.tool_id)
            taken.update({c: tool.tool_id for c in tool.spec.capabilities})
            report.loaded.append(tool.info())
            self._audit.record("plugin.loaded", tool_id=tool.tool_id, version=tool.manifest.version,
                               owner=tool.manifest.owner, capabilities=sorted(tool.spec.capabilities))
        self._report = report
        return report

    def _reject(self, report: PluginReport, folder: Path, name: str, reason: str) -> None:
        report.rejected.append(Rejected(folder=folder.name, name=name, reason=reason))
        self._audit.record("plugin.rejected", tool_id=name, folder=folder.name, reason=reason)


def check_plugin(folder: Path, settings: Settings, *, reserved_ids: frozenset[str] | None = None,
                 reserved_capabilities: dict[str, str] | None = None) -> PluginTool:
    """Every check the server runs on one plugin folder, without registering it. Imports its code.
    Raises ``PluginLoadError``."""
    if reserved_ids is None or reserved_capabilities is None:
        ids, taken = _reserved()
        reserved_ids, reserved_capabilities = frozenset(ids), taken
    tool = load_plugin(folder, settings, reserved_ids=reserved_ids, reserved_capabilities=reserved_capabilities)
    try:
        _build_validators(tool.spec)  # the schema checks the registry runs
    except Exception as exc:  # noqa: BLE001
        raise PluginLoadError(tool.tool_id, str(getattr(exc, "message", exc))) from None
    return tool


def check_plugin_dir(settings: Settings) -> PluginReport:
    """Dry run for ``check-config`` and ``plugin check``: load and check each plugin without
    registering it. Imports the plugins' code."""
    report = PluginReport(plugin_dir=str(settings.plugin_dir) if settings.plugin_dir else None)
    if settings.plugin_dir is None:
        return report
    reserved_ids, taken = _reserved()
    for folder in discover(settings.plugin_dir):
        try:
            tool = check_plugin(folder, settings, reserved_ids=frozenset(reserved_ids), reserved_capabilities=taken)
        except PluginLoadError as exc:
            report.rejected.append(Rejected(folder=folder.name, name=exc.name, reason=exc.reason))
            continue
        except Exception as exc:  # noqa: BLE001
            report.rejected.append(Rejected(folder=folder.name, name=folder.name, reason=f"{type(exc).__name__}: {exc}"))
            continue
        reserved_ids.add(tool.tool_id)
        taken.update({c: tool.tool_id for c in tool.spec.capabilities})
        report.loaded.append(tool.info())
    return report


__all__ = [
    "MANIFEST_FILE",
    "PluginLoadError",
    "PluginLoader",
    "PluginReport",
    "Rejected",
    "builtin_specs",
    "check_plugin",
    "check_plugin_dir",
    "discover",
    "load_plugin",
]
