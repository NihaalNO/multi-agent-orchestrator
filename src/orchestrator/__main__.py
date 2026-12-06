"""Command line: ``python -m orchestrator <command>``.

  serve          run the HTTP API (uvicorn)
  hash-key       print the SHA-256 hash of an API key for principals.json
  check-config   load settings, policy and principals and report problems before deploying
  receipt-key    create the Ed25519 key that signs receipts
  verify-receipt check a receipt's signature, compare it with its request record, or check a chain
  plugin new     create a plugin folder to start from
  plugin check   run the server's checks on a plugin folder (or a folder of plugins)
  plugin run     run one plugin operation through the full pipeline and print its receipt
  policy simulate  re-check recent requests under a proposed policy: what it would allow and block
  policy explain   why a user may or may not use a tool operation, and the grant that would allow it
"""

from __future__ import annotations

import argparse
import getpass
import os
import secrets
import sys

from orchestrator.api.auth import hash_api_key
from orchestrator.config import Settings
from orchestrator.errors import ConfigurationError


def cmd_serve(args: argparse.Namespace) -> int:
    import uvicorn

    from orchestrator.observability.logging import configure_logging

    try:
        settings = Settings.from_env()
    except ConfigurationError as exc:
        print(f"ERROR settings: {exc.message}: {exc.details.get('errors')}", file=sys.stderr)
        return 1
    # Fail fast with a readable message (not a stack trace) when the config cannot be loaded.
    errors, warnings = check_config(settings)
    for w in warnings:
        print(f"WARNING {w}", file=sys.stderr)
    if errors:
        for e in errors:
            print(f"ERROR   {e}", file=sys.stderr)
        print("not starting: fix the errors above (see `python -m orchestrator check-config`)", file=sys.stderr)
        return 1
    configure_logging(settings.log_level)
    uvicorn.run(
        "orchestrator.api:create_app",
        factory=True,
        host=args.host,
        port=args.port,
        log_config=None,  # keep our JSON logging
        proxy_headers=args.proxy_headers,
    )
    return 0


def cmd_hash_key(args: argparse.Namespace) -> int:
    if args.generate:
        key = secrets.token_urlsafe(32)
        print(f"api key (give to the user, shown once): {key}")
        print(f"api_key_sha256 (put in principals.json): {hash_api_key(key)}")
        return 0
    key = sys.stdin.readline().rstrip("\r\n") if not sys.stdin.isatty() else getpass.getpass("API key: ")
    if not key:
        print("no key given", file=sys.stderr)
        return 1
    print(hash_api_key(key))
    return 0


def check_config(settings: Settings, environ: dict[str, str] | None = None) -> tuple[list[str], list[str]]:
    """Return (errors, warnings) for a configuration. Pure, so it is testable."""
    from orchestrator.permissions import load_grants, load_principals

    env = dict(os.environ) if environ is None else environ
    errors: list[str] = []
    warnings: list[str] = []

    if settings.principals_path is None:
        warnings.append("ORCH_PRINCIPALS_PATH is not set: no API key will authenticate (every call gets 401).")
    else:
        try:
            principals = load_principals(settings.principals_path)
            if not principals:
                warnings.append(f"{settings.principals_path} defines no principals.")
            if not any(settings.admin_role in p.roles for p in principals):
                warnings.append(f"no principal has the {settings.admin_role!r} role: tools cannot be managed over the API.")
            if not any(settings.approver_role in p.roles for p in principals):
                warnings.append(f"no principal has the {settings.approver_role!r} role: sensitive operations can never be approved.")
            placeholder = {"0" * 64, "1" * 64}
            if any(p.api_key_sha256 in placeholder for p in principals):
                warnings.append("principals file still contains the example placeholder hashes.")
        except ConfigurationError as exc:
            errors.append(f"principals: {exc.message}")

    from orchestrator.tools.wasm_python import wasm_unavailable_reason

    if settings.python_sandbox != "subprocess":
        reason = wasm_unavailable_reason(settings.python_wasm_dir)
        if reason and settings.python_sandbox == "wasm":
            errors.append(f"ORCH_PYTHON_SANDBOX=wasm but the sandbox is unavailable: {reason}")
        elif reason:
            warnings.append(f"python_exec will run in a plain subprocess (not a security sandbox): {reason}")
    else:
        warnings.append("ORCH_PYTHON_SANDBOX=subprocess: python_exec is not sandboxed; grant it only to trusted users.")

    if settings.receipts != "off":
        if settings.receipt_key_path is None:
            warnings.append("ORCH_RECEIPT_KEY_PATH is not set: receipts are hash-chained but not signed; create a key "
                            "with `python -m orchestrator receipt-key --out <path>`.")
        else:
            from orchestrator.receipts import Signer

            try:
                Signer(settings.receipt_key_path)
            except ConfigurationError as exc:
                errors.append(f"receipts: {exc.message}")

    if settings.state_path is None:
        warnings.append("ORCH_STATE_PATH is not set: requests, approvals and duplicate protection are kept in "
                        "memory and lost on restart.")
    elif settings.state_path.is_dir():
        errors.append(f"ORCH_STATE_PATH {settings.state_path} is a directory; it must be a file path.")
    elif settings.state_path.exists():
        import sqlite3

        from orchestrator.state import SCHEMA_VERSION

        try:
            conn = sqlite3.connect(f"file:{settings.state_path.as_posix()}?mode=ro", uri=True)
            try:
                version = conn.execute("PRAGMA user_version").fetchone()[0]
            finally:
                conn.close()
            if version > SCHEMA_VERSION:
                errors.append(f"{settings.state_path} was written by a newer orchestrator "
                              f"(schema {version} > {SCHEMA_VERSION}).")
        except sqlite3.Error as exc:
            errors.append(f"state database {settings.state_path} cannot be read: {exc}")

    if settings.policy_path is None:
        warnings.append("ORCH_POLICY_PATH is not set: no grants, so every tool call will be denied.")
    else:
        try:
            if not load_grants(settings.policy_path):
                warnings.append(f"{settings.policy_path} defines no grants: everything is denied.")
        except ConfigurationError as exc:
            errors.append(f"policy: {exc.message}")

    def has_key(provider: str) -> bool:
        if settings.api_key_for(provider):
            return True
        if provider == "anthropic":
            return bool(env.get("ANTHROPIC_API_KEY") or env.get("ANTHROPIC_AUTH_TOKEN"))
        if provider == "gemini":
            return bool(env.get("GEMINI_API_KEY") or env.get("GOOGLE_API_KEY"))
        return True

    from urllib.parse import urlsplit

    planner = settings.llm_provider.lower()
    from orchestrator.routing.openai_compat_planner import PROVIDERS as COMPAT

    if planner not in ("anthropic", "gemini", "rule_based", *COMPAT):
        errors.append(f"unknown ORCH_LLM_PROVIDER {settings.llm_provider!r} "
                      f"(anthropic, gemini, {', '.join(COMPAT)} or rule_based)")
    if planner in COMPAT:
        profile = COMPAT[planner]
        try:
            import openai  # noqa: F401
        except ImportError:
            errors.append(f"planner is {planner!r} but the openai package is not installed: "
                          "pip install 'multi-tool-orchestrator[openai-compat]'")
        url = profile.resolve_base_url(settings.llm_base_url, env)
        if profile.key_needed(url) and not profile.api_key(settings.api_key_for(planner), env):
            errors.append(f"planner is {planner!r} but no key is set: set {' or '.join(profile.key_env)}")
        if not (settings.planner_model or profile.default_model):
            errors.append(f"planner is {planner!r} but no model is set: set ORCH_LLM_MODEL "
                          "(the model name your endpoint serves)")
        if planner == "openai" and urlsplit(url).path.strip("/") == "":
            warnings.append(f"planner is 'openai' at {url}: the base URL has no path; most OpenAI-compatible APIs "
                            f"live under /v1 (try {url.rstrip('/')}/v1).")
        if planner == "openai" and not profile.is_native(url) and settings.llm_json_mode == "auto":
            warnings.append(f"planner is 'openai' at {url}: plans use JSON mode with the schema in the instructions; "
                            "set ORCH_LLM_JSON_MODE=json_schema if this server enforces JSON Schemas.")
        if planner == "ollama":
            url = settings.llm_base_url or profile.base_url
            warnings.append(f"planner is 'ollama': make sure an Ollama server is reachable at {url} and the model "
                            f"is pulled (`ollama pull {settings.planner_model}`); this check does not contact it.")
    if planner == "anthropic" and not has_key("anthropic"):
        warnings.append("planner is 'anthropic' but no API key is set in the environment; the SDK may still find an "
                        "`ant auth login` profile, otherwise planning will fail (requests are rejected, not run).")
    if settings.search_backend == "anthropic" and not has_key("anthropic"):
        warnings.append("search backend is 'anthropic' but no API key is set in the environment; searches will fail "
                        "unless the SDK finds an `ant auth login` profile.")
    # Gemini has no sign-in fallback: without a key its client cannot even be created.
    gemini_uses = [use for use, on in (("planner", planner == "gemini"), ("search backend", settings.search_backend == "gemini")) if on]
    if gemini_uses:
        try:
            import google.genai  # noqa: F401
        except ImportError:
            errors.append(f"{' and '.join(gemini_uses)} use Gemini but google-genai is not installed: "
                          "pip install 'multi-tool-orchestrator[gemini]'")
        if not has_key("gemini"):
            errors.append(f"{' and '.join(gemini_uses)} use Gemini but no key is set: "
                          "set GEMINI_API_KEY (or GOOGLE_API_KEY)")
    if settings.search_backend == "tavily":
        from orchestrator.tools.tavily_search import KEY_ENV, tavily_key

        if not tavily_key(env):
            errors.append(f"search backend is 'tavily' but no key is set: set {KEY_ENV} (from https://app.tavily.com/)")
    if settings.search_backend == "none":
        warnings.append("ORCH_SEARCH_BACKEND is 'none': no web search tool is registered, so requests that need "
                        "web search are only partly answered (or rejected).")
    if settings.plugin_dir is not None:
        if not settings.plugin_dir.is_dir():
            errors.append(f"ORCH_PLUGIN_DIR {settings.plugin_dir} is not a folder")
        else:
            from orchestrator.plugins import check_plugin_dir

            # Warnings, not errors: the server skips a refused plugin and serves the rest.
            for r in check_plugin_dir(settings).rejected:
                warnings.append(f"plugin {r.folder} will be refused: {r.reason}")
    return errors, warnings


def cmd_check_config(args: argparse.Namespace) -> int:
    try:
        settings = Settings.from_env()
    except ConfigurationError as exc:
        print(f"ERROR settings: {exc.message}: {exc.details.get('errors')}")
        return 1
    errors, warnings = check_config(settings)
    print(f"environment={settings.environment} planner={settings.llm_provider} model={settings.planner_model} "
          f"search={settings.search_backend}{'/' + settings.effective_search_model if settings.effective_search_model else ''} "
          f"uploads={settings.file_tool_root}")
    for e in errors:
        print(f"ERROR   {e}")
    for w in warnings:
        print(f"WARNING {w}")
    if not errors and not warnings:
        print("OK")
    return 1 if errors else 0


def cmd_receipt_key(args: argparse.Namespace) -> int:
    from orchestrator.receipts import generate_key, key_id

    try:
        public = generate_key(args.out)
    except ConfigurationError as exc:
        print(f"ERROR {exc.message}", file=sys.stderr)
        return 1
    print(f"private key written to {args.out} (keep it secret; set ORCH_RECEIPT_KEY_PATH to this path)")
    print(f"key id: {key_id(public)}")
    print(public, end="")
    return 0


def cmd_verify_receipt(args: argparse.Namespace) -> int:
    import json

    from orchestrator.receipts import Receipt, verify_against_record, verify_chain, verify_signature

    def load(path):
        return json.loads(open(path, encoding="utf-8").read())

    findings = []
    public = open(args.public_key, encoding="utf-8").read() if args.public_key else None
    if args.chain:
        data = load(args.chain)
        receipts = [Receipt.model_validate(r) for r in (data["receipts"] if isinstance(data, dict) else data)]
        findings += verify_chain(receipts)
        if public:
            findings += [verify_signature(r, public) for r in receipts]
    if args.receipt:
        receipt = Receipt.model_validate(load(args.receipt))
        findings.append(verify_signature(receipt, public) if public else
                        verify_signature(receipt, "") if not receipt.signature else None)
        if args.record:
            findings += verify_against_record(receipt, load(args.record))
    findings = [f for f in findings if f is not None]
    if not findings:
        print("nothing to check: give a receipt (with --public-key and/or --record) or --chain")
        return 2
    for f in findings:
        print(f"{f.level.upper():7} {f.message}")
    return 1 if any(f.level == "error" for f in findings) else 0


def cmd_plugin_new(args: argparse.Namespace) -> int:
    from pathlib import Path

    from orchestrator.plugins.scaffold import new_plugin

    try:
        folder = new_plugin(Path(args.dir), args.name, owner=args.owner)
    except (ValueError, FileExistsError) as exc:
        print(f"ERROR {exc}", file=sys.stderr)
        return 1
    print(f"created {folder}")
    for f in sorted(folder.iterdir()):
        print(f"  {f.name}")
    print(f"next: python -m orchestrator plugin check {folder.as_posix()}")
    print(f"      python -m orchestrator plugin run {folder.as_posix()} count_words --input @{folder.as_posix()}/example_input.json")
    return 0


def cmd_plugin_check(args: argparse.Namespace) -> int:
    from pathlib import Path

    from orchestrator.plugins import MANIFEST_FILE, PluginLoadError, check_plugin, check_plugin_dir

    path = Path(args.path)
    settings = Settings.from_env()
    if (path / MANIFEST_FILE).exists():
        try:
            tool = check_plugin(path, settings)
        except PluginLoadError as exc:
            print(f"REFUSED {exc.name}: {exc.reason}")
            return 1
        loaded, rejected = [tool.info()], []
    elif path.is_dir():
        report = check_plugin_dir(settings.model_copy(update={"plugin_dir": path}))
        loaded, rejected = report.loaded, report.rejected
    else:
        print(f"ERROR {path} is not a plugin folder or a folder of plugins", file=sys.stderr)
        return 2
    for info in loaded:
        ops = ", ".join(f"{name} ({o['access']}{', needs approval' if o['sensitive'] else ''}: "
                        f"{', '.join(o['capabilities'])})" for name, o in info["operations"].items())
        print(f"OK      {info['name']} {info['version']} by {info['owner']}: {ops}")
        print(f"        resources: {', '.join(info['resources']) or 'none'}; output limit {info['max_output_bytes']} bytes")
    for r in rejected:
        print(f"REFUSED {r.folder}: {r.reason}")
    if not loaded and not rejected:
        print("no plugins found")
    return 1 if rejected else 0


def cmd_plugin_run(args: argparse.Namespace) -> int:
    import asyncio
    import json
    from pathlib import Path

    from orchestrator.plugins import PluginLoadError
    from orchestrator.plugins.testing import PluginHarness

    raw = args.input
    try:
        if raw.startswith("@"):
            raw = Path(raw[1:]).read_text(encoding="utf-8")
        inputs = json.loads(raw)
    except (OSError, ValueError) as exc:
        print(f"ERROR --input is not JSON (or a readable @file): {exc}", file=sys.stderr)
        return 2
    if not isinstance(inputs, dict):
        print("ERROR --input must be a JSON object", file=sys.stderr)
        return 2
    key = Path(args.receipt_key) if args.receipt_key else None

    async def go() -> int:
        try:
            harness = PluginHarness(args.path, settings=Settings.from_env(), receipt_key_path=key)
            await harness.start()
        except PluginLoadError as exc:
            print(f"REFUSED {exc.name}: {exc.reason}")
            return 1
        try:
            try:
                record = await harness.run(args.operation, inputs, approve=not args.no_approve)
            except ValueError as exc:
                print(f"ERROR {exc}", file=sys.stderr)
                return 2
            out = {"state": record.state.value, "output": harness.output(record), "error": harness.error(record),
                   "receipt": record.receipt.model_dump(mode="json") if record.receipt else None}
            if args.json:
                print(json.dumps(out, indent=2))
            else:
                print(f"state:   {out['state']}")
                if out["error"]:
                    print(f"error:   {out['error'].get('code')}: {out['error'].get('message')}")
                print("output:  " + json.dumps(out["output"], indent=2).replace("\n", "\n         "))
                print("receipt: " + json.dumps(out["receipt"], indent=2).replace("\n", "\n         "))
            return 0 if record.state.value == "completed" else 1
        finally:
            await harness.close()

    return asyncio.run(go())


def _policy_registry(settings: Settings):
    """The tools the server would register, without contacting any provider: search is
    registered with an offline stand-in (same spec), plugins from ORCH_PLUGIN_DIR."""
    import asyncio

    from orchestrator.core import register_default_tools
    from orchestrator.plugins import PluginLoader
    from orchestrator.registry import ToolRegistry
    from orchestrator.tools import StaticSearchBackend

    async def build() -> ToolRegistry:
        registry = ToolRegistry()
        stand_in = StaticSearchBackend([]) if settings.search_backend != "none" else None
        await register_default_tools(registry, settings, search_backend=stand_in)
        if settings.plugin_dir is not None:
            await PluginLoader(settings).load_all(registry)
        return registry

    return asyncio.run(build())


def _policy_inputs(args: argparse.Namespace):
    from pathlib import Path

    from orchestrator.permissions import load_grants, load_principals

    settings = Settings.from_env()
    policy = Path(args.policy) if args.policy else settings.policy_path
    principals = Path(args.principals) if args.principals else settings.principals_path
    if principals is None:
        raise ConfigurationError("no principals file: set ORCH_PRINCIPALS_PATH or pass --principals")
    current = load_grants(policy) if policy else []
    from orchestrator.contracts import Principal

    users: dict[str, Principal] = {}
    for r in load_principals(principals):
        known = users.get(r.user_id)
        roles = frozenset(r.roles) | (known.roles if known else frozenset())
        users[r.user_id] = Principal(user_id=r.user_id, roles=roles)
    return settings, current, users


def cmd_policy_simulate(args: argparse.Namespace) -> int:
    import json
    from pathlib import Path

    from orchestrator.permissions import load_grants
    from orchestrator.policy_sim import simulate
    from orchestrator.state import SqliteRequestStore, StateDB

    try:
        settings, current, users = _policy_inputs(args)
        proposed = load_grants(Path(args.proposed))
        state = Path(args.state) if args.state else settings.state_path
        if state is None or not state.is_file():
            raise ConfigurationError("no state file with past requests: set ORCH_STATE_PATH or pass --state")
    except ConfigurationError as exc:
        print(f"ERROR {exc.message}", file=sys.stderr)
        return 2
    # Read the request store directly: open_state() would mark a running server's requests failed.
    records = SqliteRequestStore(StateDB(state)).recent(args.limit)
    report = simulate(records, registry=_policy_registry(settings), current=current, proposed=proposed,
                      principal_for=users.get, include_unchanged=args.include_unchanged)
    if args.json:
        print(json.dumps(report.model_dump(mode="json"), indent=2))
        return 0
    print(report.summary)
    print(f"grants: {len(report.diff.added)} added, {len(report.diff.removed)} removed; "
          f"{report.simulated} of {report.considered} recent requests re-checked")
    for r in report.requests:
        print(f"\n{r.change.replace('_', ' ').upper():17} {r.request_id} {r.user_id} {r.created_at:%Y-%m-%d %H:%M} "
              f"({r.before} -> {r.after})  {r.text!r}")
        for st in r.steps:
            where = f"{st.tool_id}.{st.operation}" if st.tool_id else st.capability
            on = f" on {st.resource}" if st.resource else ""
            print(f"    {st.task_id} [{where}{on}]: {st.before} -> {st.after}: {st.after_reason}")
    for reason, n in sorted(report.skipped_reasons.items(), key=lambda kv: -kv[1]):
        print(f"\nnot re-checked ({n}): {reason}")
    return 0


def cmd_policy_explain(args: argparse.Namespace) -> int:
    import json

    from orchestrator.permissions import GrantPolicy, PermissionManager

    try:
        settings, current, users = _policy_inputs(args)
    except ConfigurationError as exc:
        print(f"ERROR {exc.message}", file=sys.stderr)
        return 2
    principal = users.get(args.user)
    if principal is None:
        print(f"ERROR no user {args.user!r} in the principals file", file=sys.stderr)
        return 2
    registry = _policy_registry(settings)
    if args.tool not in registry or registry.get(args.tool).spec.operation(args.operation) is None:
        print(f"ERROR {args.tool}.{args.operation} is not a registered tool operation", file=sys.stderr)
        return 2
    try:
        inputs = json.loads(args.input)
    except ValueError as exc:
        print(f"ERROR --input is not JSON: {exc}", file=sys.stderr)
        return 2
    manager = PermissionManager(GrantPolicy(current), registry)
    if args.resource is not None:
        spec = registry.get(args.tool).spec
        decision = manager.policy.check(principal, spec, spec.operation(args.operation), args.resource)
        resource = args.resource
    else:
        decision = manager.check(principal, args.tool, args.operation, inputs, audit=False)
        resource, _ = manager.resource_for(args.tool, args.operation, inputs)
    target = f"{args.tool}.{args.operation}" + (f" on {resource}" if resource else "")
    roles = ", ".join(sorted(principal.roles)) or "none"
    if decision.allowed:
        print(f"ALLOWED {args.user} (roles: {roles}) may use {target}: {decision.reason}")
        return 0
    print(f"DENIED  {args.user} (roles: {roles}) may not use {target}: {decision.reason}")
    e = decision.explanation
    if e is not None:
        print(f"why:    {e.message}")
        print(f"fix:    {e.how_to_request}")
        if e.suggested_grant is not None:
            print("grant:  " + json.dumps(e.suggested_grant.model_dump(mode="json", exclude_defaults=True)))
    return 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m orchestrator", description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)

    serve = sub.add_parser("serve", help="run the HTTP API")
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=8000)
    serve.add_argument("--proxy-headers", action="store_true",
                       help="trust X-Forwarded-* headers (only behind a reverse proxy you control)")
    serve.set_defaults(func=cmd_serve)

    hk = sub.add_parser("hash-key", help="hash an API key (prompted, or read from stdin)")
    hk.add_argument("--generate", action="store_true", help="generate a new random key and print it with its hash")
    hk.set_defaults(func=cmd_hash_key)

    cc = sub.add_parser("check-config", help="validate configuration from ORCH_* environment variables")
    cc.set_defaults(func=cmd_check_config)

    rk = sub.add_parser("receipt-key", help="create the Ed25519 key that signs receipts")
    rk.add_argument("--out", required=True, help="where to write the private key (PEM); never overwritten")
    rk.set_defaults(func=cmd_receipt_key)

    vr = sub.add_parser("verify-receipt", help="check receipts offline")
    vr.add_argument("receipt", nargs="?", help="a receipt JSON file (GET /requests/{id}/receipt)")
    vr.add_argument("--public-key", help="PEM file from GET /receipts/public-key")
    vr.add_argument("--record", help="the request record JSON (GET /requests/{id}) to compare hashes with")
    vr.add_argument("--chain", help="JSON from GET /admin/receipts: check sequence and links")
    vr.set_defaults(func=cmd_verify_receipt)

    pl = sub.add_parser("plugin", help="create, check and run tool plugins (docs/PLUGINS.md)")
    plsub = pl.add_subparsers(dest="plugin_command", required=True)
    pn = plsub.add_parser("new", help="create a plugin folder with a manifest, module, test and example input")
    pn.add_argument("name", help="the plugin's name and tool id, e.g. word_count")
    pn.add_argument("--dir", default="plugins", help="where to create it (default: plugins)")
    pn.add_argument("--owner", default="Your team", help="owner named in plugin.json")
    pn.set_defaults(func=cmd_plugin_new)
    pc = plsub.add_parser("check", help="run the server's load checks on a plugin folder or a folder of plugins")
    pc.add_argument("path")
    pc.set_defaults(func=cmd_plugin_check)
    pr = plsub.add_parser("run", help="run one operation through the full pipeline; prints output and receipt")
    pr.add_argument("path", help="the plugin folder")
    pr.add_argument("operation")
    pr.add_argument("--input", default="{}", help="JSON object, or @file.json")
    pr.add_argument("--receipt-key", help="sign the receipt with this Ed25519 key (python -m orchestrator receipt-key)")
    pr.add_argument("--no-approve", action="store_true", help="leave sensitive operations waiting for approval")
    pr.add_argument("--json", action="store_true", help="print one JSON object")
    pr.set_defaults(func=cmd_plugin_run)

    po = sub.add_parser("policy", help="test the permission policy (docs/DEPLOYMENT.md#testing-a-policy-change)")
    posub = po.add_subparsers(dest="policy_command", required=True)
    ps = posub.add_parser("simulate", help="re-check recent requests under a proposed policy file")
    ps.add_argument("proposed", help="the proposed policy file (same format as ORCH_POLICY_PATH)")
    ps.add_argument("--policy", help="the current policy (default: ORCH_POLICY_PATH)")
    ps.add_argument("--principals", help="users and roles (default: ORCH_PRINCIPALS_PATH)")
    ps.add_argument("--state", help="the state file with past requests (default: ORCH_STATE_PATH)")
    ps.add_argument("--limit", type=int, default=500, help="how many recent requests (default 500)")
    ps.add_argument("--include-unchanged", action="store_true", help="also list requests the change does not affect")
    ps.add_argument("--json", action="store_true", help="print the full report as JSON")
    ps.set_defaults(func=cmd_policy_simulate)
    pe = posub.add_parser("explain", help="why a user may or may not use a tool operation")
    pe.add_argument("user")
    pe.add_argument("tool")
    pe.add_argument("operation")
    pe.add_argument("--resource", help="the resource string, e.g. file:shared/q1.csv")
    pe.add_argument("--input", default="{}", help="the call's inputs as JSON; the tool derives the resource from them")
    pe.add_argument("--policy", help="the policy to check (default: ORCH_POLICY_PATH)")
    pe.add_argument("--principals", help="users and roles (default: ORCH_PRINCIPALS_PATH)")
    pe.set_defaults(func=cmd_policy_explain)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
