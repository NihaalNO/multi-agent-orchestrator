"""Phase 11: previews people can edit, approve or cancel, and saved workflows rerun without the planner."""

import pytest

from orchestrator.contracts import Principal
from orchestrator.core import RequestState
from orchestrator.errors import (
    InvalidRequestStateError,
    InvalidWorkflowStateError,
    PermissionDeniedError,
    PlanEditError,
    RequestNotFoundError,
    WorkflowNotFoundError,
)
from orchestrator.plans import edit_plan
from orchestrator.receipts import ReceiptIssuer, verify_against_record
from orchestrator.workflows import WorkflowParameter, WorkflowStatus

from test_orchestrator import (  # noqa: F401  (world is a fixture)
    ALICE, DELETE_FLOW, EVE, MVP, ROOT, ScriptedPlanner, World, client_for, grant, h, world,
)

AUDITOR = Principal(user_id="audra", roles=frozenset({"admin", "analyst"}))  # an admin who can also run tools


def orch(world, planner=None):
    o = world.orchestrator(planner)
    o.receipts = ReceiptIssuer(policy_grants=lambda: world.permissions.policy.grants)
    return o


# --- preview ------------------------------------------------------------------------------------


async def test_preview_shows_what_will_run_and_runs_nothing(world):
    o = orch(world)
    record = await o.submit(MVP, ALICE, preview=True)
    assert record.state == RequestState.PREVIEW and record.report is None and record.receipt is None
    assert not world.sink.events("execution.started")
    p = record.preview
    assert [s.task_id for s in p.steps] == ["load_file", "compute_mean", "web_search"]
    assert p.reads == ("file:sales.csv",) and p.writes == () and p.approvals == ()
    assert p.expected_ms == 15000                    # the slowest path: search runs beside load+compute
    assert {s.task_id: s.access for s in p.steps}["compute_mean"] == "execute"
    assert "Preview: 3 step(s)" in record.summary


async def test_preview_names_steps_that_need_approval(world):
    record = await orch(world, ScriptedPlanner(DELETE_FLOW)).submit("delete record 1", ALICE, preview=True)
    assert record.preview.approvals == ("delete",)
    assert world.records.reads == 0                  # nothing ran, not even the read


async def test_running_a_preview_uses_the_same_plan_without_planning_again(world):
    planner = ScriptedPlanner(DELETE_FLOW[:1])
    o = orch(world, planner)
    preview = await o.submit("read record 1", ALICE, preview=True)
    done = await o.run_previewed(preview.request_id, ALICE)
    assert done.state == RequestState.COMPLETED and planner.calls == 1
    assert done.plan.tasks == preview.plan.tasks and world.records.reads == 1
    assert done.receipt is not None and verify_against_record(done.receipt, done.public())
    with pytest.raises(InvalidRequestStateError):    # one run per preview
        await o.run_previewed(preview.request_id, ALICE)


async def test_edits_remove_steps_with_their_dependents_and_replace_inputs(world):
    o = orch(world)
    preview = await o.submit(MVP, ALICE, preview=True)
    done = await o.run_previewed(preview.request_id, ALICE, remove=["load_file"],
                                 inputs={"web_search": {"query": "saas churn benchmarks"}})
    assert done.state == RequestState.COMPLETED
    assert [t.task_id for t in done.plan.tasks] == ["web_search"]
    assert done.plan.task("web_search").inputs["query"] == "saas churn benchmarks"
    assert done.plan_edits.removed == ("load_file", "compute_mean")
    assert done.plan_edits.changed == {"web_search": ("query",)}
    assert "Edited before running: removed load_file, compute_mean; changed web_search.query." in done.summary
    assert world.sink.events("request.preview_run")[0].data["removed"] == ["load_file", "compute_mean"]


async def test_an_edit_cannot_get_past_the_policy(world):
    """Inputs are checked again at run time: pointing a read at a file outside the grant is denied."""
    w = World(world.registry, world.records, grants=[grant(tool_id="file_processing", resources=("file:sales.csv",)),
                                                      grant(tool_id="python_exec", max_access="execute")])
    o = orch(w)
    preview = await o.submit("average Revenue in sales.csv", ALICE, preview=True)
    done = await o.run_previewed(preview.request_id, ALICE, inputs={"load_file": {"path": "secrets.csv"}})
    assert done.state == RequestState.REJECTED and done.error.code == "permission_denied"
    assert not w.sink.events("execution.started")


@pytest.mark.parametrize("kw, message", [
    ({"remove": ["nope"]}, "no such step"),
    ({"remove": ["load_file", "web_search"]}, "every step was removed"),
    ({"remove": ["load_file"], "inputs": {"compute_mean": {"code": "1"}}}, "removed step"),
    ({"inputs": {"web_search": {"query": {"$ref": "load_file.rows"}}}}, "references"),
])
async def test_bad_edits_change_nothing(world, kw, message):
    o = orch(world)
    preview = await o.submit(MVP, ALICE, preview=True)
    with pytest.raises(PlanEditError, match=message):
        await o.run_previewed(preview.request_id, ALICE, **kw)
    assert o.store.get(preview.request_id).state == RequestState.PREVIEW   # still there to fix and run


async def test_cancel_and_ownership(world):
    o = orch(world)
    preview = await o.submit(MVP, ALICE, preview=True)
    with pytest.raises(RequestNotFoundError):
        await o.run_previewed(preview.request_id, EVE)
    with pytest.raises(RequestNotFoundError):
        await o.cancel(preview.request_id, ROOT)          # admins may look, not act
    cancelled = await o.cancel(preview.request_id, ALICE)
    assert cancelled.state == RequestState.CANCELLED and cancelled.receipt.state == "cancelled"
    with pytest.raises(InvalidRequestStateError):
        await o.run_previewed(preview.request_id, ALICE)


def test_edit_plan_without_changes_keeps_the_plan():
    from orchestrator.contracts import ExecutionPlan, TaskSpec

    plan = ExecutionPlan(request_id="r", tasks=(TaskSpec(task_id="a", capability="x.y", inputs={"q": 1}),))
    same, edits = edit_plan(plan)
    assert same is plan and edits.removed == () and edits.changed == {}


# --- saved workflows ----------------------------------------------------------------------------


async def saved(o, world, **kw):
    record = await o.submit(MVP, ALICE)
    assert record.report.status.value == "succeeded"
    return record, o.save_workflow(record.request_id, ALICE, name="Revenue check", **kw)


async def test_workflow_lifecycle_runs_without_the_planner(world):
    planner = ScriptedPlanner()  # would fail if called: no tasks
    o = orch(world)
    source, wf = await saved(o, world)
    assert wf.status == WorkflowStatus.PENDING_REVIEW and wf.source_request_id == source.request_id

    with pytest.raises(InvalidWorkflowStateError):                # not reviewed yet
        await o.run_workflow(wf.workflow_id, ALICE)
    with pytest.raises(WorkflowNotFoundError):                    # others don't see it before approval
        o.get_workflow(wf.workflow_id, EVE)
    assert [w.workflow_id for w in o.list_workflows(ROOT)] == [wf.workflow_id]   # the reviewer does

    approved = o.review_workflow(wf.workflow_id, ROOT, approve=True, note="looks right")
    assert approved.status == WorkflowStatus.APPROVED and approved.reviewed_by == "root"
    assert approved.sha256 == wf.sha256                           # review changes no steps

    class NoLLM:
        name = "must-not-be-called"

        async def compose(self, *a, **kw):
            raise AssertionError("a workflow run must not call the LLM")

    o.routing._planner = planner
    o.composer = NoLLM()
    run = await o.run_workflow(wf.workflow_id, EVE)               # anyone can run an approved one
    assert run.state == RequestState.COMPLETED and planner.calls == 0
    assert run.answer is None and run.answer_note == ""          # no LLM call, not even for the answer
    assert run.user_id == "eve" and run.planner == "workflow" and run.workflow.workflow_sha256 == wf.sha256
    assert run.report.final_output["compute_mean"]["result"]["mean"] == 200.0
    assert run.receipt.workflow_id == wf.workflow_id and run.receipt.workflow_sha256 == wf.sha256
    assert verify_against_record(run.receipt, run.public())
    assert o.get_workflow(wf.workflow_id, ALICE).runs == 1


async def test_a_workflow_never_grants_more_than_the_runner_has(world):
    o = orch(world)
    _, wf = await saved(o, world)
    o.review_workflow(wf.workflow_id, ROOT, approve=True)
    stranger = Principal(user_id="sam", roles=frozenset({"guest"}))   # no grants at all
    run = await o.run_workflow(wf.workflow_id, stranger)
    assert run.state == RequestState.REJECTED and run.report is None


async def test_parameters_change_one_input_and_keep_their_type(world, tmp_path):
    (tmp_path / "q2.csv").write_text("month,Revenue\napr,10\nmay,30\n", encoding="utf-8")
    o = orch(world)
    _, wf = await saved(o, world, parameters=[WorkflowParameter(name="file", task_id="load_file", input="path")])
    assert wf.parameters[0].default == "sales.csv"
    o.review_workflow(wf.workflow_id, ROOT, approve=True)
    run = await o.run_workflow(wf.workflow_id, ALICE, values={"file": "q2.csv"})
    assert run.report.final_output["compute_mean"]["result"]["mean"] == 20.0
    assert run.workflow.values == {"file": "q2.csv"}
    with pytest.raises(PlanEditError, match="must be text"):
        await o.run_workflow(wf.workflow_id, ALICE, values={"file": 3})
    with pytest.raises(PlanEditError, match="no such parameter"):
        await o.run_workflow(wf.workflow_id, ALICE, values={"other": "x"})


async def test_workflow_run_can_be_previewed_first(world):
    o = orch(world)
    _, wf = await saved(o, world)
    o.review_workflow(wf.workflow_id, ROOT, approve=True)
    preview = await o.run_workflow(wf.workflow_id, ALICE, preview=True)
    assert preview.state == RequestState.PREVIEW and len(preview.preview.steps) == 3
    done = await o.run_previewed(preview.request_id, ALICE, remove=["web_search"])
    assert done.state == RequestState.COMPLETED and done.workflow.workflow_id == wf.workflow_id


@pytest.mark.parametrize("params, message", [
    ([WorkflowParameter(name="p", task_id="nope", input="path")], "no step"),
    ([WorkflowParameter(name="p", task_id="load_file", input="nope")], "has no input"),
    ([WorkflowParameter(name="p", task_id="compute_mean", input="inputs")], "only a plain"),
    ([WorkflowParameter(name="p", task_id="load_file", input="path"),
      WorkflowParameter(name="p", task_id="web_search", input="query")], "unique"),
])
async def test_bad_parameters_are_refused(world, params, message):
    o = orch(world)
    record = await o.submit(MVP, ALICE)
    with pytest.raises(PlanEditError, match=message):
        o.save_workflow(record.request_id, ALICE, name="x", parameters=params)


async def test_what_can_be_saved_and_who_reviews(world):
    o = orch(world)
    rejected = await o.submit("book me a flight to Tokyo", ALICE)
    with pytest.raises(InvalidRequestStateError):
        o.save_workflow(rejected.request_id, ALICE, name="x")
    first = await o.submit(MVP, ALICE)
    follow_up = await o.submit("Now double it using Python", ALICE, context=[first.request_id])
    if follow_up.state == RequestState.COMPLETED:
        with pytest.raises(PlanEditError, match="earlier requests"):
            o.save_workflow(follow_up.request_id, ALICE, name="x")
    with pytest.raises(RequestNotFoundError):
        o.save_workflow(first.request_id, EVE, name="x")              # only your own requests

    own = await o.submit(MVP, AUDITOR)
    wf = o.save_workflow(own.request_id, AUDITOR, name="mine")
    with pytest.raises(PermissionDeniedError, match="other than its author"):
        o.review_workflow(wf.workflow_id, AUDITOR, approve=True)
    with pytest.raises(PermissionDeniedError):
        o.review_workflow(wf.workflow_id, ALICE, approve=True)       # not an admin
    o.review_workflow(wf.workflow_id, ROOT, approve=False, note="too broad")
    with pytest.raises(InvalidWorkflowStateError):
        o.review_workflow(wf.workflow_id, ROOT, approve=True)        # decided once
    assert o.get_workflow(wf.workflow_id, AUDITOR).status == WorkflowStatus.REJECTED

    retired = o.retire_workflow(wf.workflow_id, AUDITOR)
    assert retired.status == WorkflowStatus.RETIRED
    assert wf.workflow_id not in [w.workflow_id for w in o.list_workflows(AUDITOR)]
    assert wf.workflow_id in [w.workflow_id for w in o.list_workflows(AUDITOR, include_retired=True)]


async def test_workflows_survive_a_restart(world, tmp_path):
    from orchestrator.state import open_state

    state = open_state(tmp_path / "state.db")
    o = orch(world)
    o.workflows = state.workflows
    _, wf = await saved(o, world)
    o.review_workflow(wf.workflow_id, ROOT, approve=True)
    state.close()
    again = open_state(tmp_path / "state.db")
    stored = again.workflows.get(wf.workflow_id)
    assert stored.status == WorkflowStatus.APPROVED and stored.sha256 == wf.sha256
    assert [w.workflow_id for w in again.workflows.all()] == [wf.workflow_id]
    again.close()


# --- HTTP ----------------------------------------------------------------------------------------


async def test_api_preview_run_and_workflows(world):
    with client_for(world) as c:
        r = c.post("/requests", json={"text": MVP, "preview": True}, headers=h("alice"))
        assert r.status_code == 200 and r.json()["state"] == "previewed" and r.json()["preview"]["steps"]
        rid = r.json()["request_id"]
        assert c.post(f"/requests/{rid}/run", json={"remove": ["nope"]}, headers=h("alice")).status_code == 422
        assert c.post(f"/requests/{rid}/run", headers=h("eve")).status_code == 404
        done = c.post(f"/requests/{rid}/run", json={"remove": ["web_search"]}, headers=h("alice"))
        assert done.status_code == 200 and done.json()["state"] == "completed"
        assert c.post(f"/requests/{rid}/cancel", headers=h("alice")).status_code == 409

        r2 = c.post("/requests", json={"text": MVP, "preview": True}, headers=h("alice")).json()["request_id"]
        assert c.post(f"/requests/{r2}/cancel", headers=h("alice")).json()["state"] == "cancelled"

        full = c.post("/requests", json={"text": MVP}, headers=h("alice")).json()["request_id"]
        saved_wf = c.post("/workflows", json={"request_id": full, "name": "Revenue check",
                                              "parameters": [{"name": "file", "task_id": "load_file", "input": "path"}]},
                          headers=h("alice"))
        assert saved_wf.status_code == 201, saved_wf.text
        wid = saved_wf.json()["workflow_id"]
        assert saved_wf.json()["workflow_sha256"].startswith("sha256:")
        assert c.get("/workflows", headers=h("eve")).json()["workflows"] == []
        assert c.post(f"/workflows/{wid}/review", json={"decision": "approve"}, headers=h("alice")).status_code == 403
        assert c.post(f"/workflows/{wid}/run", headers=h("alice")).status_code == 409
        ok = c.post(f"/workflows/{wid}/review", json={"decision": "approve"}, headers=h("root"))
        assert ok.status_code == 200 and ok.json()["status"] == "approved"
        assert [w["workflow_id"] for w in c.get("/workflows", headers=h("eve")).json()["workflows"]] == [wid]
        run = c.post(f"/workflows/{wid}/run", json={"values": {"file": "sales.csv"}}, headers=h("eve"))
        assert run.status_code == 200 and run.json()["workflow"]["workflow_id"] == wid
        assert c.post(f"/workflows/{wid}/run", json={"values": {"file": 1}}, headers=h("eve")).status_code == 422
        assert c.delete(f"/workflows/{wid}", headers=h("eve")).status_code == 403
        assert c.delete(f"/workflows/{wid}", headers=h("alice")).json()["status"] == "retired"
        assert c.get(f"/workflows/{wid}", headers=h("eve")).status_code == 404


async def test_api_streams_a_preview_run(world):
    with client_for(world) as c:
        rid = c.post("/requests", json={"text": MVP, "preview": True}, headers=h("alice")).json()["request_id"]
        with c.stream("POST", f"/requests/{rid}/run/stream", json={}, headers=h("alice")) as s:
            body = "".join(s.iter_text())
        assert "event: accepted" in body and "event: progress" in body and '"state": "completed"' in body
        assert c.post("/requests/nope/run/stream", headers=h("alice")).status_code == 404
