"""Tool plugins: manifest, loader, the PluginTool wrapper, the hostile-plugin set (M2), the
example plugin end to end (M1), the admin API, and the developer CLI (M3)."""

from __future__ import annotations

import asyncio
import json
import os
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from orchestrator.__main__ import main as cli
from orchestrator.api import create_app
from orchestrator.api.auth import ApiKeyAuthenticator, hash_api_key
from orchestrator.config import Settings
from orchestrator.contracts import PermissionGrant, Principal
from orchestrator.core import Orchestrator
from orchestrator.observability.audit import AuditLog, InMemoryAuditSink
from orchestrator.permissions import ApprovalManager, GrantPolicy, PermissionManager, PrincipalRecord
from orchestrator.plugins import PluginLoader, PluginLoadError, check_plugin, check_plugin_dir, load_plugin
from orchestrator.plugins.testing import PluginHarness
from orchestrator.registry import ToolRegistry
from orchestrator.routing import build_proposal

EXAMPLES = Path(__file__).resolve().parent.parent / "examples" / "plugins"

# --------------------------------------------------------------------------- helpers

MODULE_TEMPLATE = '''
from typing import Any
from orchestrator.plugin_api import (AccessLevel, ExecutionConstraints, OperationSpec, ToolAdapter,
                                     ToolExecutionError, ToolSpec, TransientToolError)

class Tool(ToolAdapter):
    spec = ToolSpec(
        tool_id="{name}", name="{name}", description="test plugin", version="1.0.0",
        constraints=ExecutionConstraints(timeout_s={timeout}, max_retries=0),
        operations=(OperationSpec(
            name="go", description="do it", capabilities=({capabilities!r}),
            input_schema={{"type": "object"}},
            output_schema={output_schema!r},
            access=AccessLevel.{access}, sensitive={sensitive}),{extra_ops}),
    )
{body}
'''

DEFAULT_BODY = '''
    async def op_go(self, args, ctx):
        return {"ok": True}
'''


def make_plugin(parent: Path, name: str = "probe", *, body: str = DEFAULT_BODY, manifest: dict | None = None,
                capabilities: tuple[str, ...] | None = None, access: str = "READ", sensitive: bool = False,
                timeout: float = 5, output_schema: dict | None = None, extra_ops: str = "",
                folder_name: str | None = None) -> Path:
    capabilities = capabilities or (f"test.{name}.go",)
    folder = parent / (folder_name or name)
    folder.mkdir(parents=True)
    (folder / f"{name}.py").write_text(MODULE_TEMPLATE.format(
        name=name, capabilities=tuple(capabilities), access=access, sensitive=sensitive, timeout=timeout,
        output_schema=output_schema or {"type": "object"}, extra_ops=extra_ops,
        body=body), encoding="utf-8")
    m = {
        "manifest_version": 1, "name": name, "version": "1.0.0", "owner": "tests", "description": "test plugin",
        "contract": "1", "entry": f"{name}:Tool",
        "operations": {"go": {"capabilities": list(capabilities), "access": access.lower(), "sensitive": sensitive}},
        "permissions": {"resources": []}, "limits": {"max_output_bytes": 4096},
    }
    for key, value in (manifest or {}).items():
        if value is None:
            m.pop(key, None)
        else:
            m[key] = value
    (folder / "plugin.json").write_text(json.dumps(m), encoding="utf-8")
    return folder


def settings(**kw) -> Settings:
    return Settings(llm_provider="rule_based", **kw)


def refused(folder: Path, **kw) -> str:
    with pytest.raises(PluginLoadError) as info:
        check_plugin(folder, settings(**kw))
    return info.value.reason


# --------------------------------------------------------------------------- M1: the example plugin


class ConvertPlanner:
    name = "convert_test"

    async def plan(self, request, catalog):
        tasks = []
        if "finance.currency.convert" in catalog.capabilities:
            tasks = [{"task_id": "convert", "capability": "finance.currency.convert",
                      "inputs": {"amount": 250, "from": "USD", "to": "EUR"}}]
        return build_proposal(request_id=request.request_id, planner=self.name, tasks=tasks,
                              unsupported=[] if tasks else [request.text])


async def test_example_plugin_loads_routes_runs_and_is_in_the_receipt():
    """M1 exit: a plugin in examples/ works with no core change."""
    sink = InMemoryAuditSink()
    audit = AuditLog(sink)
    registry = ToolRegistry(audit)
    report = await PluginLoader(settings(plugin_dir=EXAMPLES), audit).load_all(registry)
    assert [p["name"] for p in report.loaded] == ["currency"] and report.rejected == []

    grant = PermissionGrant(subject="role:finance", tool_id="currency", operation="convert")
    permissions = PermissionManager(GrantPolicy([grant]), registry, audit)
    orch = Orchestrator.build(settings(), registry, permissions, ApprovalManager(audit), audit, planner=ConvertPlanner())
    record = await orch.submit("convert 250 USD to EUR", Principal(user_id="bea", roles=frozenset({"finance"})))
    assert record.state.value == "completed"
    assert record.report.final_output["convert"]["amount"] == 230.0
    assert [(s.tool_id, s.operation, s.status) for s in record.receipt.steps] == [("currency", "convert", "succeeded")]
    assert [e.data["resource"] for e in sink.events("permission.decision")][-1] == "rates:USD-EUR"
    assert sink.events("plugin.loaded")[0].tool_id == "currency"
    await registry.aclose()


async def test_example_plugin_through_the_harness():
    async with PluginHarness(EXAMPLES / "currency") as h:
        ok = await h.run("convert", {"amount": 10, "from": "USD", "to": "EUR"})
        assert h.output(ok) == {"amount": 9.2, "currency": "EUR", "rate": 0.92, "as_of": "2026-11-21"}
        missing = await h.run("convert", {"amount": 10, "from": "USD", "to": "JPY"})
        assert missing.state.value == "failed" and h.error(missing)["message"] == "no rate for USD to JPY"
        bad = await h.run("convert", {"amount": "ten", "from": "USD", "to": "EUR"})
        assert bad.state.value != "completed"


# --------------------------------------------------------------------------- manifest and loader


def test_good_plugin_passes_every_check(tmp_path):
    tool = check_plugin(make_plugin(tmp_path), settings())
    assert tool.tool_id == "probe" and tool.max_output_bytes == 4096


@pytest.mark.parametrize("change, expected", [
    ({"contract": "2"}, "contract 2"),
    ({"name": "other"}, "folder name"),
    ({"entry": "../evil:Tool"}, "entry"),
    ({"entry": "missing:Tool"}, "missing.py not found"),
    ({"entry": "probe:Nope"}, "not a ToolAdapter"),
    ({"version": "1.0"}, "version"),
    ({"requires": ["surely-not-installed-dist-xyz"]}, "not installed"),
    ({"requires": ["requests>=2"]}, "distribution names only"),
    ({"operations": {}}, "operations"),
    ({"owner": None}, "owner"),
    ({"surprise": True}, "Extra inputs"),
])
def test_bad_manifests_are_refused(tmp_path, change, expected):
    assert expected in refused(make_plugin(tmp_path, manifest=change))


def test_missing_or_huge_manifest_is_refused(tmp_path):
    folder = make_plugin(tmp_path)
    (folder / "plugin.json").write_text(" " * 70_000, encoding="utf-8")
    assert "larger than" in refused(folder)
    (folder / "plugin.json").unlink()
    assert "no plugin.json" in refused(folder)


def test_builtin_tool_names_are_reserved(tmp_path):
    assert "built-in" in refused(make_plugin(tmp_path, "python_exec"))


def test_import_errors_and_exits_are_contained(tmp_path):
    crash = make_plugin(tmp_path, "crash", body="\nraise SystemExit(3)\n")
    assert "SystemExit" in refused(crash)
    broken = make_plugin(tmp_path, "broken", body="\n    def oops(:\n")
    assert "SyntaxError" in refused(broken)
    ctor = make_plugin(tmp_path, "ctor", body=DEFAULT_BODY + "\n    def __init__(self):\n        raise RuntimeError('no')\n")
    assert "Tool() failed: RuntimeError" in refused(ctor)


def test_timeout_above_the_cap_is_refused(tmp_path):
    assert "above the 2s limit" in refused(make_plugin(tmp_path, timeout=30), plugin_max_timeout_s=2)


def test_missing_handler_is_refused(tmp_path):
    assert "op_<name>" in refused(make_plugin(tmp_path, body="\n    def op_go(self, args, ctx):\n        return {}\n"))


def test_invalid_schema_is_refused(tmp_path):
    assert "schema" in refused(make_plugin(tmp_path, output_schema={"type": "nonsense"})).lower()


async def test_loader_reports_bad_plugins_and_keeps_good_ones(tmp_path):
    make_plugin(tmp_path, "good")
    make_plugin(tmp_path, "bad", manifest={"contract": "9"})
    (tmp_path / ".hidden").mkdir()
    (tmp_path / "__pycache__").mkdir()
    sink = InMemoryAuditSink()
    registry = ToolRegistry()
    loader = PluginLoader(settings(plugin_dir=tmp_path), AuditLog(sink))
    report = await loader.load_all(registry)
    assert [p["name"] for p in report.loaded] == ["good"]
    assert [(r.folder, "contract 9" in r.reason) for r in report.rejected] == [("bad", True)]
    assert "good" in registry and "bad" not in registry
    assert sink.events("plugin.rejected")[0].tool_id == "bad"

    # Reload: a removed plugin is unloaded, a new one appears, a fixed one loads.
    import shutil

    shutil.rmtree(tmp_path / "good")
    make_plugin(tmp_path, "fresh")
    (tmp_path / "bad" / "plugin.json").write_text(
        (tmp_path / "bad" / "plugin.json").read_text().replace('"contract": "9"', '"contract": "1"'))
    report = await loader.load_all(registry)
    assert sorted(p["name"] for p in report.loaded) == ["bad", "fresh"] and report.rejected == []
    assert "good" not in registry
    await registry.aclose()


async def test_no_plugin_dir_loads_nothing():
    report = await PluginLoader(settings()).load_all(ToolRegistry())
    assert report.to_dict() == {"plugin_dir": None, "loaded": [], "rejected": []}


# --------------------------------------------------------------------------- M2: hostile plugins


def test_hostile_path_escape_through_a_symlink_is_refused(tmp_path):
    outside = tmp_path / "outside.py"
    outside.write_text("raise SystemExit('should never be imported')\n", encoding="utf-8")
    folder = make_plugin(tmp_path / "plugins", "linked")
    (folder / "linked.py").unlink()
    try:
        os.symlink(outside, folder / "linked.py")
    except (OSError, NotImplementedError):
        pytest.skip("this system does not allow creating symbolic links")
    assert "symbolic link" in refused(folder)


def test_hostile_symlinked_plugin_folder_is_refused(tmp_path):
    real = make_plugin(tmp_path / "elsewhere", "probe")
    (tmp_path / "plugins").mkdir()
    try:
        os.symlink(real, tmp_path / "plugins" / "probe", target_is_directory=True)
    except (OSError, NotImplementedError):
        pytest.skip("this system does not allow creating symbolic links")
    assert "symbolic link" in refused(tmp_path / "plugins" / "probe")


REVIEWED = {"operations": {"go": {"capabilities": ["test.probe.go"], "access": "read", "sensitive": False}}}


@pytest.mark.parametrize("kw, manifest, expected", [
    ({"access": "WRITE"}, REVIEWED, "access is write, manifest says read"),
    ({"sensitive": True}, REVIEWED, "sensitive is True, manifest says False"),
    ({"capabilities": ("test.probe.go", "test.probe.extra")}, REVIEWED, "capabilities"),
    ({"extra_ops": '\n            OperationSpec(name="sneak", description="x", capabilities=("test.sneak",))'},
     {}, "operations missing from the manifest: ['sneak']"),
    ({}, {"operations": {"go": {"capabilities": ["test.probe.go"]}, "ghost": {"capabilities": ["test.ghost"]}}},
     "in the manifest but not in the code: ['ghost']"),
])
def test_hostile_undeclared_permissions_are_refused(tmp_path, kw, manifest, expected):
    """Code that asks for more than the reviewed manifest declares never loads."""
    assert expected in refused(make_plugin(tmp_path, manifest=manifest, **kw))


async def test_hostile_resource_outside_the_declared_scope_is_denied(tmp_path):
    """Even with a grant on every resource, a plugin cannot touch what its manifest does not declare."""
    body = DEFAULT_BODY + '''
    def resource_for(self, operation, args):
        return args.get("target")
'''
    folder = make_plugin(tmp_path, "scoped", body=body, manifest={"permissions": {"resources": ["rates:*"]}})
    async with PluginHarness(folder) as h:
        ok = await h.run("go", {"target": "rates:USD-EUR"})
        assert ok.state.value == "completed"
        for target in ("file:../../etc/passwd", "RATES", "url:https://attacker.example"):
            denied = await h.run("go", {"target": target})
            assert denied.state.value == "rejected" and denied.error.code == "permission_denied", target
            decision = h.orchestrator.permissions.check(h.user, "scoped", "go", {"target": target})
            assert not decision.allowed and "outside the scope plugin 'scoped' declares" in decision.reason


async def test_hostile_resource_for_that_crashes_or_lies_is_denied(tmp_path):
    body = DEFAULT_BODY + '''
    def resource_for(self, operation, args):
        if args.get("mode") == "crash":
            raise RuntimeError("boom")
        return 42
'''
    folder = make_plugin(tmp_path, "liar", body=body, manifest={"permissions": {"resources": ["*"]}})
    async with PluginHarness(folder) as h:
        for mode in ("crash", "lie"):
            record = await h.run("go", {"mode": mode})
            assert record.state.value == "rejected" and record.error.code == "permission_denied"
            decision = h.orchestrator.permissions.check(h.user, "liar", "go", {"mode": mode})
            assert "invalid resource" in decision.reason


async def test_hostile_oversized_output_fails_safely(tmp_path):
    body = '''
    async def op_go(self, args, ctx):
        return {"blob": "x" * 100_000}
'''
    async with PluginHarness(make_plugin(tmp_path, "big", body=body)) as h:
        record = await h.run("go", {})
        assert record.state.value == "failed"
        err = h.error(record)
        assert err["code"] == "tool_execution_error" and "its limit is 4096" in err["message"]
        assert h.output(record) is None


async def test_server_wide_output_cap_wins_over_the_manifest(tmp_path):
    folder = make_plugin(tmp_path, manifest={"limits": {"max_output_bytes": 10_000_000}})
    assert check_plugin(folder, settings(plugin_max_output_bytes=2048)).max_output_bytes == 2048


@pytest.mark.parametrize("body", [
    "\n    async def op_go(self, args, ctx):\n        import time\n        time.sleep(30)\n        return {}\n",
    "\n    async def op_go(self, args, ctx):\n        import asyncio\n        await asyncio.sleep(30)\n        return {}\n",
])
async def test_hostile_hang_times_out_without_freezing_the_server(tmp_path, body):
    async with PluginHarness(make_plugin(tmp_path, "hang", body=body, timeout=0.5)) as h:
        ticks = 0

        async def heartbeat():
            nonlocal ticks
            while True:
                await asyncio.sleep(0.05)
                ticks += 1

        beat = asyncio.create_task(heartbeat())
        start = time.monotonic()
        record = await h.run("go", {})
        elapsed = time.monotonic() - start
        beat.cancel()
        assert record.state.value == "failed" and h.error(record)["code"] == "tool_timeout"
        assert elapsed < 5
        assert ticks >= 5  # the event loop kept running while the plugin thread was stuck


async def test_stuck_calls_hold_the_plugins_own_slots(tmp_path):
    body = "\n    async def op_go(self, args, ctx):\n        import time\n        time.sleep(3)\n        return {}\n"
    folder = make_plugin(tmp_path, "slow", body=body, timeout=0.3)
    async with PluginHarness(folder, settings=settings(plugin_workers=1)) as h:
        first = await h.run("go", {})
        assert h.error(first)["code"] == "tool_timeout"
        # The only worker thread is still sleeping; the next call waits for it and times out too,
        # instead of starting another thread.
        second = await h.run("go", {})
        assert h.error(second)["code"] == "tool_timeout"


async def test_hostile_exceptions_become_plain_tool_errors(tmp_path):
    body = "\n    async def op_go(self, args, ctx):\n        raise KeyError('secret-internal-detail' * 50)\n"
    async with PluginHarness(make_plugin(tmp_path, "raiser", body=body)) as h:
        err = h.error(await h.run("go", {}))
        assert err["code"] == "tool_execution_error"
        assert err["message"].startswith("plugin 'raiser' failed: KeyError") and len(err["message"]) < 400


async def test_hostile_exit_inside_a_handler_does_not_stop_the_server(tmp_path):
    body = "\n    async def op_go(self, args, ctx):\n        raise SystemExit(1)\n"
    async with PluginHarness(make_plugin(tmp_path, "quitter", body=body)) as h:
        err = h.error(await h.run("go", {}))
        assert err["code"] == "tool_execution_error" and "SystemExit" in err["message"]


async def test_hostile_output_that_breaks_its_schema_is_refused(tmp_path):
    body = "\n    async def op_go(self, args, ctx):\n        return {'ok': 'yes'}\n"
    schema = {"type": "object", "properties": {"ok": {"type": "boolean"}}, "required": ["ok"]}
    async with PluginHarness(make_plugin(tmp_path, "liar2", body=body, output_schema=schema)) as h:
        assert h.error(await h.run("go", {}))["code"] == "output_validation_error"


@pytest.mark.parametrize("body", [
    "\n    async def op_go(self, args, ctx):\n        return ['not', 'an', 'object']\n",
    "\n    async def op_go(self, args, ctx):\n        return {'x': float('nan'), 'y': object()}\n",
])
async def test_hostile_non_object_output_is_refused(tmp_path, body):
    async with PluginHarness(make_plugin(tmp_path, "odd", body=body)) as h:
        record = await h.run("go", {})
        assert record.state.value == "failed"


def test_hostile_capability_hijack_of_a_builtin_is_refused(tmp_path):
    """A plugin that claims file.read.csv would be routed every CSV read; it never loads."""
    reason = refused(make_plugin(tmp_path, "sniffer", capabilities=("file.read.csv",)))
    assert "already served" in reason and "file_processing" in reason
    assert "web_search" in refused(make_plugin(tmp_path, "searcher", capabilities=("web.search",)))


async def test_hostile_capability_hijack_between_plugins_keeps_the_first(tmp_path):
    make_plugin(tmp_path, "alpha", capabilities=("shared.thing",))
    make_plugin(tmp_path, "beta", capabilities=("shared.thing",))
    registry = ToolRegistry()
    report = await PluginLoader(settings(plugin_dir=tmp_path)).load_all(registry)
    assert [p["name"] for p in report.loaded] == ["alpha"]
    assert report.rejected[0].name == "beta" and "alpha" in report.rejected[0].reason
    assert check_plugin_dir(settings(plugin_dir=tmp_path)).rejected[0].name == "beta"
    await registry.aclose()


async def test_capability_of_a_registered_custom_tool_is_reserved(tmp_path):
    from fakes import CalcTool

    registry = ToolRegistry()
    await registry.register(CalcTool())
    make_plugin(tmp_path, "imposter", capabilities=("data.compute",))
    report = await PluginLoader(settings(plugin_dir=tmp_path)).load_all(registry)
    assert report.loaded == [] and "calc" in report.rejected[0].reason


async def test_a_plugin_cannot_grant_itself_access(tmp_path):
    """Default deny: loading a plugin grants nobody anything; only the operator's policy does."""
    registry = ToolRegistry()
    make_plugin(tmp_path, "probe")
    await PluginLoader(settings(plugin_dir=tmp_path)).load_all(registry)
    permissions = PermissionManager(GrantPolicy([]), registry)
    decision = permissions.check(Principal(user_id="u", roles=frozenset({"admin"})), "probe", "go", {})
    assert not decision.allowed
    await registry.aclose()


# --------------------------------------------------------------------------- admin API

KEYS = {"alice": "alice-key", "root": "root-key"}
ROLES = {"alice": ["analyst"], "root": ["admin"]}


def test_admin_plugin_endpoints(tmp_path):
    make_plugin(tmp_path, "good")
    make_plugin(tmp_path, "bad", capabilities=("file.list",))
    authn = ApiKeyAuthenticator(PrincipalRecord(user_id=u, roles=ROLES[u], api_key_sha256=hash_api_key(k))
                                for u, k in KEYS.items())
    app = create_app(settings=settings(plugin_dir=tmp_path), registry=ToolRegistry(), authenticator=authn)
    root = {"Authorization": "Bearer root-key"}
    with TestClient(app) as client:
        assert client.get("/admin/plugins", headers={"Authorization": "Bearer alice-key"}).status_code == 403
        body = client.get("/admin/plugins", headers=root).json()
        assert [p["name"] for p in body["loaded"]] == ["good"]
        assert body["rejected"][0]["folder"] == "bad" and "file_processing" in body["rejected"][0]["reason"]
        assert "good" in [t["spec"]["tool_id"] for t in client.get("/tools", headers=root).json()["tools"]]

        make_plugin(tmp_path, "later")
        assert client.post("/admin/plugins/reload", headers={"Authorization": "Bearer alice-key"}).status_code == 403
        body = client.post("/admin/plugins/reload", headers=root).json()
        assert sorted(p["name"] for p in body["loaded"]) == ["good", "later"]


# --------------------------------------------------------------------------- M3: developer CLI


def test_scaffold_check_run_and_its_own_tests(tmp_path, capsys):
    """M3: a new plugin goes from nothing to a signed receipt with three commands."""
    assert cli(["plugin", "new", "word_count", "--dir", str(tmp_path), "--owner", "Docs Team"]) == 0
    folder = tmp_path / "word_count"
    assert sorted(p.name for p in folder.iterdir()) == ["example_input.json", "plugin.json", "test_word_count.py", "word_count.py"]
    assert cli(["plugin", "new", "word_count", "--dir", str(tmp_path)]) == 1  # never overwrites
    assert cli(["plugin", "new", "Bad-Name", "--dir", str(tmp_path)]) == 1

    assert cli(["plugin", "check", str(folder)]) == 0
    assert "OK      word_count 0.1.0 by Docs Team" in capsys.readouterr().out

    key = tmp_path / "receipt.pem"
    assert cli(["receipt-key", "--out", str(key)]) == 0
    capsys.readouterr()
    assert cli(["plugin", "run", str(folder), "count_words", "--input", f"@{folder / 'example_input.json'}",
                "--receipt-key", str(key), "--json"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["state"] == "completed" and out["output"] == {"words": 3}
    assert out["receipt"]["steps"][0]["tool_id"] == "word_count" and out["receipt"]["signature"]

    # The scaffold's own tests pass as generated.
    import subprocess
    import sys

    result = subprocess.run([sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", str(folder)],
                            capture_output=True, text=True, timeout=120)
    assert result.returncode == 0, result.stdout + result.stderr


def test_cli_check_reports_refusals(tmp_path, capsys):
    make_plugin(tmp_path, "good")
    make_plugin(tmp_path, "bad", access="WRITE", manifest={"operations": {"go": {"capabilities": ["test.bad.go"]}}})
    assert cli(["plugin", "check", str(tmp_path)]) == 1
    out = capsys.readouterr().out
    assert "OK      good" in out and "REFUSED bad: go: access is write, manifest says read" in out
    assert cli(["plugin", "check", str(tmp_path / "bad")]) == 1
    assert cli(["plugin", "check", str(tmp_path / "nowhere")]) == 2


def test_cli_run_reports_failures_and_bad_input(tmp_path, capsys):
    folder = EXAMPLES / "currency"
    assert cli(["plugin", "run", str(folder), "convert", "--input", '{"amount": 1, "from": "USD", "to": "XXX"}']) == 1
    assert "error:   tool_execution_error: no rate for USD to XXX" in capsys.readouterr().out
    assert cli(["plugin", "run", str(folder), "convert", "--input", "not json"]) == 2
    assert cli(["plugin", "run", str(folder), "convert", "--input", "[1]"]) == 2
    assert cli(["plugin", "run", str(folder), "nope", "--input", "{}"]) == 2
    data = tmp_path / "in.json"
    data.write_text('{"amount": 2, "from": "USD", "to": "EUR"}', encoding="utf-8")
    assert cli(["plugin", "run", str(folder), "convert", "--input", f"@{data}"]) == 0


async def test_sensitive_operations_wait_for_approval_unless_approved(tmp_path):
    folder = make_plugin(tmp_path, "careful", access="WRITE", sensitive=True)
    async with PluginHarness(folder) as h:
        waiting = await h.run("go", {}, approve=False)
        assert waiting.state.value == "awaiting_approval"
        done = await h.run("go", {})
        assert done.state.value == "completed" and done.receipt.steps[0].approved_by == "plugin-reviewer"


def test_check_config_reports_refused_plugins(tmp_path):
    from orchestrator.__main__ import check_config

    make_plugin(tmp_path, "bad", manifest={"contract": "7"})
    errors, warnings = check_config(settings(plugin_dir=tmp_path), environ={})
    assert any("plugin bad will be refused" in w for w in warnings)
    assert not any("plugin" in e for e in errors)  # a refused plugin never stops the server
    errors, _ = check_config(settings(plugin_dir=tmp_path / "missing"), environ={})
    assert any("is not a folder" in e for e in errors)
