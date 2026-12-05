"""Tool plugins: operator-installed tool folders loaded from ``ORCH_PLUGIN_DIR``.

Plugin authors import from ``orchestrator.plugin_api`` only. See docs/PLUGINS.md.
"""

from orchestrator.plugins.loader import (
    PluginLoader,
    PluginLoadError,
    PluginReport,
    check_plugin,
    check_plugin_dir,
    discover,
    load_plugin,
)
from orchestrator.plugins.manifest import MANIFEST_FILE, ManifestError, PluginManifest, read_manifest
from orchestrator.plugins.tool import PluginTool

__all__ = [
    "MANIFEST_FILE",
    "ManifestError",
    "PluginLoadError",
    "PluginLoader",
    "PluginManifest",
    "PluginReport",
    "PluginTool",
    "check_plugin",
    "check_plugin_dir",
    "discover",
    "load_plugin",
    "read_manifest",
]
