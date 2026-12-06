"""Phase 12: denial explanations and policy simulation."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from fakes import CalcTool, RecordsTool, WorkerTool
from orchestrator.__main__ import main as cli
from orchestrator.api import create_app
from orchestrator.api.auth import ApiKeyAuthenticator, hash_api_key
from orchestrator.config import Settings
from orchestrator.contracts import AccessLevel, PermissionGrant, Principal
from orchestrator.core import Orchestrator, RequestStore, build_summary
from orchestrator.observability.audit import AuditLog, InMemoryAuditSink
from orchestrator.permissions import ApprovalManager, GrantPolicy, PermissionManager, PrincipalRecord
from orchestrator.policy_sim import policy_diff, simulate
from orchestrator.registry import ToolRegistry
from orchestrator.routing import build_proposal

E, W, R = AccessLevel.EXECUTE, AccessLevel.WRITE, AccessLevel.READ
ANN = Principal(user_id="ann", roles=frozenset({"analyst"}))
BOB = Principal(user_id="bob", roles=frozenset({"intern"}))
USERS = {"ann": ANN, "bob": BOB}


def grant(subject="role:analyst", **kw) -> PermissionGrant:
    return PermissionGrant(subject=subject, **kw)


class FixedPlanner:
    """Plans whatever ``tasks`` holds at the time of the call."""

    name = "fixed"

    def __init__(self, tasks=None):
        self.tasks = tasks or []

    async def plan(self, request, catalog):
        return build_proposal(request_id=request.request_id, planner=self.name, tasks=self.tasks)


async def registry_with(*tools) -> ToolRegistry:
    registry = ToolRegistry()
    for t in tools:
        await registry.register(t)
    return registry


def check(registry, grants, principal, tool, op, args):
    return PermissionManager(GrantPolicy(grants), registry).check(principal, tool, op, args, audit=False)


# --------------------------------------------------------------------------- explanations


async def test_every_denial_kind_is_explained():
    reg = await registry_with(CalcTool(), RecordsTool())
    none = check(reg, [], ANN, "calc", "mean", {"values": [1]})
    assert none.explanation.kind == "no_grant" and "no grant for calc.mean" in none.explanation.message

    low = check(reg, [grant(tool_id="calc", max_access=R)], ANN, "calc", "mean", {"values": [1]})
    assert low.explanation.kind == "access_level"
    assert low.explanation.message == "calc.mean needs execute access; your grants for calc allow only read."

    scoped = [grant(tool_id="records", resources=("db:records/{user_id}-*", "db:records/1"))]
    res = check(reg, scoped, ANN, "records", "read", {"id": 2})
    assert res.explanation.kind == "resource"
    assert res.explanation.message == ("Your grants for records.read cover db:records/ann-*, db:records/1, "
                                       "not db:records/2.")
    assert res.explanation.suggested_grant.resources == ("db:records/2",)

    rules = [grant(tool_id="records", max_access=W),
             grant(tool_id="records", effect="deny", resources=("db:records/2",), description="payroll")]
    blocked = check(reg, rules, ANN, "records", "read", {"id": 2})
    assert blocked.explanation.kind == "deny_rule" and blocked.explanation.suggested_grant is None
    assert "payroll" in blocked.explanation.message and "on purpose" in blocked.explanation.how_to_request

    sens = check(reg, [grant(tool_id="records", max_access=W)], ANN, "records", "delete", {"id": 1})
    assert sens.explanation.kind == "sensitive" and sens.explanation.suggested_grant.allow_sensitive


async def test_allowed_decisions_have_no_explanation():
    reg = await registry_with(CalcTool())
    assert check(reg, [grant(tool_id="calc", max_access=E)], ANN, "calc", "mean", {"values": [1]}).explanation is None


@pytest.mark.parametrize("grants, tool, op, args", [
    ([], "calc", "mean", {"values": [1]}),
    ([grant(tool_id="calc")], "calc", "mean", {"values": [1]}),
    ([grant(tool_id="records", resources=("db:records/1",))], "records", "read", {"id": 2}),
    ([grant(tool_id="records", max_access=W)], "records", "delete", {"id": 1}),
    ([grant(tool_id="records", operation="read")], "records", "update", {"id": 1, "value": "x"}),
])
async def test_the_suggested_grant_really_allows_the_call(grants, tool, op, args):
    """The suggestion is not advice text: added to the policy, it allows exactly this call."""
    reg = await registry_with(CalcTool(), RecordsTool())
    denied = check(reg, grants, ANN, tool, op, args)
    assert not denied.allowed
    fixed = check(reg, [*grants, denied.explanation.suggested_grant], ANN, tool, op, args)
    assert fixed.allowed
    # ...and only for this user.
    assert not check(reg, [*grants, denied.explanation.suggested_grant], BOB, tool, op, args).allowed


async def test_plugin_scope_denials_are_explained_without_a_grant(tmp_path):
    from test_plugins import make_plugin

    from orchestrator.plugins import load_plugin

    body = "\n    async def op_go(self, args, ctx):\n        return {}\n    def resource_for(self, op, args):\n        return args['t']\n"
    tool = load_plugin(make_plugin(tmp_path, "scoped", body=body, manifest={"permissions": {"resources": ["ok:*"]}}),
                       Settings(llm_provider="rule_based"))
    reg = await registry_with(tool)
    d = check(reg, [grant(tool_id="scoped")], ANN, "scoped", "go", {"t": "secret:1"})
    assert d.explanation.kind == "tool_scope" and d.explanation.suggested_grant is None


async def orchestrator(registry, grants, tasks, audit=None):
    perms = PermissionManager(GrantPolicy(grants), registry, audit)
    planner = FixedPlanner(tasks)
    orch = Orchestrator.build(Settings(llm_provider="rule_based"), registry, perms, ApprovalManager(audit), audit,
                              planner=planner)
    return orch, planner


async def test_routing_denial_reaches_the_record_and_summary():
    reg = await registry_with(CalcTool())
    orch, _ = await orchestrator(reg, [grant(tool_id="calc")],
                                 [{"task_id": "avg", "capability": "data.compute", "inputs": {"values": [1, 2]}}])
    record = await orch.submit("average", ANN)
    assert record.state.value == "rejected" and record.error.code == "permission_denied"
    [why] = record.error.details["explanations"]
    assert why["task_id"] == "avg" and why["kind"] == "access_level"
    assert why["suggested_grant"]["max_access"] == "execute"
    assert "Why: calc.mean needs execute access" in record.summary
    assert record.proposed_plan is not None and record.proposed_plan.tasks[0].capability == "data.compute"


async def test_tools_the_user_is_not_told_about_stay_unexplained():
    """No grant of theirs names the tool and they can use it nowhere: the denial says nothing about it."""
    reg = await registry_with(CalcTool())
    orch, _ = await orchestrator(reg, [grant(subject="role:other", tool_id="calc", max_access=E)],
                                 [{"task_id": "avg", "capability": "data.compute", "inputs": {"values": [1]}}])
    record = await orch.submit("average", ANN)
    assert record.state.value == "rejected"
    assert "explanations" not in record.error.details
    assert "calc" not in record.summary


async def test_denial_at_execution_time_is_explained_on_the_step():
    """The resource is only known once the upstream step ran; the final check explains its denial."""
    reg = await registry_with(WorkerTool(), RecordsTool())
    grants = [grant(tool_id="worker"), grant(tool_id="records", resources=("db:records/1",))]
    orch, _ = await orchestrator(reg, grants, [
        {"task_id": "pick", "capability": "test.work", "inputs": {"echo": 2}},
        {"task_id": "read", "capability": "db.read", "inputs": {"id": {"$ref": "pick.echo"}}, "depends_on": ["pick"]},
    ])
    record = await orch.submit("read the picked record", ANN)
    step = {r.task_id: r for r in record.report.task_results}["read"]
    assert step.error.code == "permission_denied"
    why = step.error.details["explanation"]
    assert why["kind"] == "resource" and why["resource"] == "db:records/2"
    assert "Why: Your grants for records.read cover db:records/1, not db:records/2." in record.summary


# --------------------------------------------------------------------------- simulation


async def run_requests():
    """Ann (analyst) may compute; Bob (intern) may not; Ann also reads records 1 (allowed) and 2 (approval)."""
    reg = await registry_with(CalcTool(), RecordsTool())
    current = [grant(tool_id="calc", max_access=E), grant(subject="role:intern", tool_id="calc"),
               grant(tool_id="records", max_access=W, allow_sensitive=True)]
    orch, planner = await orchestrator(reg, current, [])
    compute = [{"task_id": "avg", "capability": "data.compute", "inputs": {"values": [1, 2]}}]
    planner.tasks = compute
    a1 = await orch.submit("ann average", ANN)
    b1 = await orch.submit("bob average", BOB)
    planner.tasks = [{"task_id": "rm", "capability": "db.delete", "inputs": {"id": 1}}]
    a2 = await orch.submit("ann delete", ANN)
    assert (a1.state.value, b1.state.value, a2.state.value) == ("completed", "rejected", "awaiting_approval")
    return reg, orch, current, (a1, b1, a2)


async def test_simulation_finds_newly_allowed_and_newly_blocked():
    reg, orch, current, (a1, b1, a2) = await run_requests()
    proposed = [grant(subject="role:intern", tool_id="calc", max_access=E),
                grant(tool_id="records", max_access=W, allow_sensitive=True)]  # analysts lose calc
    report = simulate(orch.store.recent(), registry=reg, current=current, proposed=proposed, principal_for=USERS.get)
    assert report.counts == {"newly_allowed": 1, "newly_blocked": 1, "approval_added": 0,
                             "approval_removed": 0, "unchanged": 1}
    assert report.summary == "This change would allow 1 more request and block 1."
    by_id = {r.request_id: r for r in report.requests}
    assert by_id[b1.request_id].change == "newly_allowed"  # from the rejected request's proposed plan
    blocked = by_id[a1.request_id]
    assert blocked.change == "newly_blocked" and blocked.steps[0].explanation.kind == "no_grant"
    assert a2.request_id not in by_id  # unchanged requests are left out by default
    assert [r.change for r in report.requests] == ["newly_blocked", "newly_allowed"]
    assert len(report.diff.added) == 1 and len(report.diff.removed) == 2


async def test_simulation_tracks_approvals():
    reg, orch, current, (a1, b1, a2) = await run_requests()
    no_sensitive = [g for g in current if g.tool_id != "records"] + [grant(tool_id="records", max_access=W)]
    report = simulate(orch.store.recent(), registry=reg, current=current, proposed=no_sensitive, principal_for=USERS.get)
    assert report.counts["newly_blocked"] == 1  # delete needs allow_sensitive to even ask for approval
    report = simulate(orch.store.recent(), registry=reg, current=no_sensitive, proposed=current, principal_for=USERS.get)
    assert report.counts["newly_allowed"] == 1 and report.requests[0].after == "approval"


async def test_unchanged_policy_changes_nothing_and_can_list_everything():
    reg, orch, current, _ = await run_requests()
    report = simulate(orch.store.recent(), registry=reg, current=current, proposed=current, principal_for=USERS.get,
                      include_unchanged=True)
    assert report.counts["unchanged"] == 3 and report.diff.added == () == report.diff.removed
    assert report.summary == "This change would not change whether any of the 3 requests is allowed."
    assert len(report.requests) == 3 and all(r.steps for r in report.requests)


async def test_simulation_skips_what_it_cannot_recheck():
    reg, orch, current, (a1, b1, a2) = await run_requests()
    report = simulate(orch.store.recent(), registry=reg, current=current, proposed=current,
                      principal_for={"ann": ANN}.get)
    assert [s.request_id for s in report.skipped] == [b1.request_id]
    assert report.skipped_reasons == {"the user is no longer in the principals file": 1}
    assert report.summary.endswith("1 request could not be re-checked.")

    await reg.unregister("records")
    report = simulate(orch.store.recent(), registry=reg, current=current, proposed=current, principal_for=USERS.get)
    assert report.skipped_reasons == {"tool records.delete is no longer registered": 1}

    orch2, planner = await orchestrator(reg, current, [])
    await orch2.submit("nothing plannable", ANN)  # the planner returns no tasks
    report = simulate(orch2.store.recent(), registry=reg, current=current, proposed=current, principal_for=USERS.get)
    assert report.simulated == 0 and report.summary.startswith("No request could be re-checked.")


async def test_an_edited_preview_that_was_refused_is_rechecked_as_edited():
    reg = await registry_with(RecordsTool())
    current = [grant(tool_id="records", resources=("db:records/1",))]
    orch, _ = await orchestrator(reg, current, [{"task_id": "get", "capability": "db.read", "inputs": {"id": 1}}])
    preview = await orch.submit("read record 1", ANN, preview=True)
    ran = await orch.run_previewed(preview.request_id, ANN, inputs={"get": {"id": 2}})
    assert ran.state.value == "rejected" and ran.proposed_plan.tasks[0].inputs == {"id": 2}
    assert ran.error.details["explanations"][0]["resource"] == "db:records/2"
    wider = [grant(tool_id="records", resources=("db:records/*",))]
    report = simulate(orch.store.recent(), registry=reg, current=current, proposed=wider, principal_for=USERS.get)
    assert report.counts["newly_allowed"] == 1
    assert report.requests[0].steps[0].resource == "db:records/2"


def test_policy_diff_ignores_order():
    a, b = grant(tool_id="x"), grant(tool_id="y")
    assert policy_diff([a, b], [b, a]).added == ()
    assert policy_diff([a], [a, b]).added == (b,)


def test_recent_orders_newest_first(tmp_path):
    from datetime import UTC, datetime, timedelta

    from orchestrator.core import RequestRecord, RequestState
    from orchestrator.state import open_state

    now = datetime.now(UTC)
    recs = [RequestRecord(request_id=f"r{i}", user_id="ann", text="t", state=RequestState.COMPLETED,
                          created_at=now, updated_at=now + timedelta(seconds=i)) for i in range(3)]
    state = open_state(tmp_path / "s.db")
    for store in (RequestStore(), state.requests):
        for r in recs:
            store.put(r)
        assert [r.request_id for r in store.recent(2)] == ["r2", "r1"]
    state.close()


def test_principals_merge_roles_across_keys():
    auth = ApiKeyAuthenticator([
        PrincipalRecord(user_id="ann", roles=["a"], api_key_sha256=hash_api_key("k1")),
        PrincipalRecord(user_id="ann", roles=["b"], api_key_sha256=hash_api_key("k2")),
    ])
    assert auth.principals()["ann"].roles == frozenset({"a", "b"})


# --------------------------------------------------------------------------- API and CLI

KEYS = {"ann": "ann-key", "root": "root-key"}


def test_admin_policy_endpoints():
    import asyncio

    reg, orch, current, (a1, b1, a2) = asyncio.run(run_requests())
    authn = ApiKeyAuthenticator([
        PrincipalRecord(user_id="ann", roles=["analyst"], api_key_sha256=hash_api_key("ann-key")),
        PrincipalRecord(user_id="bob", roles=["intern"], api_key_sha256=hash_api_key("bob-key")),
        PrincipalRecord(user_id="root", roles=["admin"], api_key_sha256=hash_api_key("root-key")),
    ])
    app = create_app(settings=Settings(llm_provider="rule_based"), registry=reg, authenticator=authn,
                     permissions=orch.permissions, orchestrator=orch)
    root, ann = {"Authorization": "Bearer root-key"}, {"Authorization": "Bearer ann-key"}
    with TestClient(app) as client:
        assert client.get("/admin/policy", headers=ann).status_code == 403
        policy = client.get("/admin/policy", headers=root).json()
        assert len(policy["grants"]) == 3 and policy["sha256"].startswith("sha256:")

        proposed = [g for g in policy["grants"] if g["subject"] != "role:analyst" or g["tool_id"] != "calc"]
        assert client.post("/admin/policy/simulate", json={"grants": proposed}, headers=ann).status_code == 403
        r = client.post("/admin/policy/simulate", json={"grants": proposed}, headers=root)
        assert r.status_code == 200
        body = r.json()
        assert body["summary"] == "This change would block 1 request."
        assert body["requests"][0]["request_id"] == a1.request_id
        assert client.post("/admin/policy/simulate", json={"grants": [{"subject": "nobody"}]},
                           headers=root).status_code == 422
        # Nothing was applied.
        assert len(client.get("/admin/policy", headers=root).json()["grants"]) == 3


def write_json(path: Path, data) -> Path:
    path.write_text(json.dumps(data), encoding="utf-8")
    return path


def test_cli_policy_simulate_and_explain(tmp_path, capsys, monkeypatch):
    import asyncio

    from orchestrator.state import open_state

    monkeypatch.setenv("ORCH_FILE_TOOL_ROOT", str(tmp_path / "files"))
    monkeypatch.setenv("ORCH_SEARCH_BACKEND", "none")
    monkeypatch.delenv("ORCH_PLUGIN_DIR", raising=False)
    (tmp_path / "files" / "users" / "ann").mkdir(parents=True)
    (tmp_path / "files" / "users" / "ann" / "q.csv").write_text("a\n1\n", encoding="utf-8")
    current = [grant(tool_id="file_processing", resources=("file:users/{user_id}/*",))]
    policy = write_json(tmp_path / "policy.json", {"grants": [g.model_dump(mode="json") for g in current]})
    principals = write_json(tmp_path / "principals.json", {"principals": [
        {"user_id": "ann", "roles": ["analyst"], "api_key_sha256": hash_api_key("a")},
    ]})

    # A real request in a real state file, made by the built-in file tool.
    from orchestrator.core import register_default_tools

    async def make_history():
        state = open_state(tmp_path / "state.db")
        reg = ToolRegistry()
        settings = Settings(llm_provider="rule_based", file_tool_root=tmp_path / "files")
        await register_default_tools(reg, settings)
        perms = PermissionManager(GrantPolicy(current), reg)
        orch = Orchestrator.build(settings, reg, perms, ApprovalManager(), planner=FixedPlanner(
            [{"task_id": "load", "capability": "file.read.csv", "inputs": {"path": "users/ann/q.csv"}}]),
            store=state.requests)
        assert (await orch.submit("load my file", ANN)).state.value == "completed"
        await reg.aclose()
        state.close()

    asyncio.run(make_history())

    proposed = write_json(tmp_path / "proposed.json", {"grants": []})
    args = ["policy", "simulate", str(proposed), "--policy", str(policy), "--principals", str(principals),
            "--state", str(tmp_path / "state.db")]
    assert cli(args) == 0
    out = capsys.readouterr().out
    assert out.startswith("This change would block 1 request.")
    assert "NEWLY BLOCKED" in out and "file_processing.read_csv on file:users/ann/q.csv" in out
    assert cli([*args, "--json"]) == 0
    assert json.loads(capsys.readouterr().out)["counts"]["newly_blocked"] == 1
    assert cli(["policy", "simulate", str(proposed), "--principals", str(principals),
                "--state", str(tmp_path / "missing.db")]) == 2

    base = ["--policy", str(policy), "--principals", str(principals)]
    assert cli(["policy", "explain", "ann", "file_processing", "read_csv", "--input",
                '{"path": "users/ann/q.csv"}', *base]) == 0
    assert "ALLOWED ann" in capsys.readouterr().out
    assert cli(["policy", "explain", "ann", "file_processing", "read_csv", "--resource",
                "file:shared/x.csv", *base]) == 1
    out = capsys.readouterr().out
    assert "why:    Your grants for file_processing.read_csv cover file:users/ann/*, not file:shared/x.csv." in out
    assert '"resources": ["file:shared/x.csv"]' in out
    assert cli(["policy", "explain", "nobody", "file_processing", "read_csv", *base]) == 2
    assert cli(["policy", "explain", "ann", "ghost", "op", *base]) == 2


def test_build_summary_without_explanations_is_unchanged():
    from datetime import UTC, datetime

    from orchestrator.contracts.results import ErrorInfo
    from orchestrator.core import RequestRecord, RequestState

    now = datetime.now(UTC)
    record = RequestRecord(request_id="r", user_id="u", text="t", state=RequestState.REJECTED, created_at=now,
                           updated_at=now, error=ErrorInfo(code="plan_error", message="no plan"))
    assert "Why:" not in build_summary(record)
