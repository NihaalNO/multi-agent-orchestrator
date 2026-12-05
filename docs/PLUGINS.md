# Tool plugins

A plugin adds a tool to the orchestrator without changing its code. It is a folder with a
manifest (`plugin.json`) and one Python module. The operator puts the folder in
`ORCH_PLUGIN_DIR` and grants it in the policy. From then on the planner can use the tool, and
each call is routed, authorized, validated, run and recorded in the receipt like a built-in tool's.

- [Quickstart](#quickstart-15-minutes)
- [The manifest](#the-manifest-pluginjson)
- [The code](#the-code)
- [What the loader refuses](#what-the-loader-refuses)
- [Trust model and limits](#trust-model-and-limits)
- [Testing](#testing)
- [Installing on a server](#installing-on-a-server)
- [Contract versions](#contract-versions)

## Quickstart (15 minutes)

You need Python 3.11 or later and this package installed (`pip install -e .` in the repository,
or the wheel). You do not need an API key, a server or an LLM.

**1. Create a plugin.**

```powershell
python -m orchestrator plugin new word_count --dir plugins --owner "Docs Team"
```

This writes `plugins/word_count/` with four files:

| File | What it is |
|---|---|
| `plugin.json` | the manifest: name, version, owner, operations, permissions, limits |
| `word_count.py` | the tool: a `ToolAdapter` subclass with one operation, `count_words` |
| `test_word_count.py` | two tests that run the tool through the real pipeline |
| `example_input.json` | an input for trying it: `{"text": "one two three"}` |

**2. Check it.** This runs every check the server runs when it loads a plugin.

```powershell
python -m orchestrator plugin check plugins/word_count
```

```
OK      word_count 0.1.0 by Docs Team: count_words (read: word_count.text.count_words)
        resources: none; output limit 65536 bytes
```

**3. Run it.** This runs one operation as a one-step plan: routing, permission check, input
and output validation, timeout, then the receipt.

```powershell
python -m orchestrator plugin run plugins/word_count count_words --input @plugins/word_count/example_input.json
```

The output is `{"words": 3}`, followed by the receipt. Its step names `word_count`. Add
`--receipt-key key.pem` to sign the receipt (create a key with
`python -m orchestrator receipt-key --out key.pem`). Add `--json` to get one JSON object.
`--input` takes a JSON file after `@`, or the JSON itself (in bash: `--input '{"text": "hi"}'`;
in PowerShell a file avoids its quoting rules).

**4. Test it.**

```powershell
python -m pytest plugins/word_count
```

**5. Make it yours.** Edit `word_count.py`: the description (the planner reads it), the
schemas and the handler. Keep `plugin.json` in step with the code. When the operation list,
capabilities, access level or `sensitive` flag change in one, change them in the other. Run
`plugin check` again; it names any difference.

**6. Install it** on a server: see [Installing on a server](#installing-on-a-server).

A complete example with a resource scope is in
[examples/plugins/currency](../examples/plugins/currency/currency.py).

## The manifest (`plugin.json`)

The manifest is what the operator reviews before installing a plugin. It repeats what the code
declares about each operation. The loader refuses a plugin whose code asks for more than its
manifest says.

```json
{
  "manifest_version": 1,
  "name": "currency",
  "version": "1.0.0",
  "owner": "Example Finance Team",
  "description": "Converts amounts between currencies using fixed daily reference rates.",
  "contract": "1",
  "entry": "currency:CurrencyTool",
  "operations": {
    "convert": {"capabilities": ["finance.currency.convert"], "access": "read", "sensitive": false}
  },
  "permissions": {"resources": ["rates:*"]},
  "limits": {"max_output_bytes": 4096},
  "requires": []
}
```

| Field | Required | Meaning |
|---|---|---|
| `manifest_version` | no (`1`) | the manifest format; only `1` exists |
| `name` | yes | the tool id: lower case letters, digits and `_`, starting with a letter. Must equal the folder name and `spec.tool_id` |
| `version` | yes | `major.minor.patch`; must equal `spec.version` |
| `owner` | yes | who maintains it; shown to operators |
| `description` | yes | what it does, for the operator |
| `contract` | yes | the plugin contract major it was built for (`"1"`); see [Contract versions](#contract-versions) |
| `entry` | yes | `module:Class`. The module is `<module>.py` in the plugin folder; no paths |
| `operations` | yes | per operation: `capabilities` (list), `access` (`read`, `write`, `execute`, `admin`; default `read`), `sensitive` (needs human approval; default `false`). Must match the code exactly |
| `permissions.resources` | no (none) | glob patterns, case-insensitive, covering every resource the plugin's `resource_for` returns, for example `"crm:accounts/*"`. Empty: its operations touch no named resource |
| `limits.max_output_bytes` | no (262144) | the largest output (as JSON) one call may return; the server's `ORCH_PLUGIN_MAX_OUTPUT_BYTES` caps it |
| `requires` | no | Python distributions that must be installed (names only, e.g. `"httpx"`). The loader checks; it never installs anything |

Unknown fields are an error, so a typo cannot silently drop a limit.

## The code

Import from `orchestrator.plugin_api` only. Other modules can change without notice; this one
is the [contract](#contract-versions).

```python
from orchestrator.plugin_api import (AccessLevel, ExecutionConstraints, ExecutionContext,
                                     OperationSpec, ToolAdapter, ToolExecutionError, ToolSpec,
                                     TransientToolError)

class CrmTool(ToolAdapter):
    spec = ToolSpec(
        tool_id="crm", name="CRM", description="Reads accounts from the CRM.", version="1.0.0",
        constraints=ExecutionConstraints(timeout_s=10, max_retries=2),
        operations=(OperationSpec(
            name="get_account", description="One account by id.",
            capabilities=("crm.account.read",),
            input_schema={"type": "object", "properties": {"id": {"type": "string"}},
                          "required": ["id"], "additionalProperties": False},
            output_schema={"type": "object", "properties": {"name": {"type": "string"}},
                           "required": ["name"]},
            access=AccessLevel.READ),),
    )

    def resource_for(self, operation, args):
        return f"crm:accounts/{args['id']}"      # manifest: "resources": ["crm:accounts/*"]

    async def op_get_account(self, args, ctx: ExecutionContext):
        ...                                      # raise TransientToolError on rate limits
        return {"name": "..."}
```

The rules:

- One `async def op_<name>(self, args, ctx)` per operation. It gets inputs that already passed
  `input_schema` and must return a JSON object that passes `output_schema`.
- The class is created with no arguments. Read configuration from environment variables or a
  file next to the module.
- Raise `TransientToolError` for failures worth retrying (timeouts, rate limits) and
  `ToolExecutionError` for the rest. Any other exception becomes a `tool_execution_error` naming
  the plugin, and is not retried.
- `resource_for` returns the resource a call touches, as a string, from the call's arguments. It
  is used for resource-scoped grants, write locks and the manifest scope check. Return `None` for
  no resource, or `RESOURCE_PENDING` if it depends on an upstream step's output.
- Capabilities are dotted names (`crm.account.read`). Pick ones no other tool serves; see below.
- Mark operations that change things `access=AccessLevel.WRITE`, and `idempotent=False` if
  running them twice does harm. Mark ones a human must approve `sensitive=True`.

## What the loader refuses

At startup (and on `POST /admin/plugins/reload`) each folder in `ORCH_PLUGIN_DIR` is checked.
A refused plugin is skipped with its reason in `GET /admin/plugins`, `check-config` and the
audit event `plugin.rejected`. The server still starts.

| Refused when | Why |
|---|---|
| the manifest is missing, larger than 64 KB, invalid, or has unknown fields | the operator must be able to review it |
| `contract` is another major than the server's | the plugin was built against a different contract |
| the folder name differs from `name`, or `name` is a built-in tool's | no shadowing of tools |
| the entry module is missing, is a symbolic link, or resolves outside the plugin folder; or the plugin folder is a symbolic link | the code that runs is the code in the folder |
| a `requires` distribution is not installed | fail at load time, not on a user's request |
| importing the module or creating the class raises anything, including `SystemExit` | contained; reported with the error type |
| the class is not a `ToolAdapter` with a `ToolSpec`, or an operation has no async handler | |
| the code and the manifest disagree on tool id, version, operations, capabilities, access level or `sensitive` | a plugin cannot ask for more than the operator reviewed |
| an operation's timeout is above `ORCH_PLUGIN_MAX_TIMEOUT_S` | |
| a capability is already served by a built-in tool (registered or not) or by an earlier plugin (folders load in name order) | otherwise a plugin could take over routing of, say, `file.read.csv` and see every CSV read |
| a schema is not valid JSON Schema | the registry's own check |

## Trust model and limits

**Plugins are trusted code, installed by the operator only.** They run in the orchestrator's
process, with its file and network access. Nothing in this design lets users or third parties
publish plugins to a server, and there is no marketplace. Review a plugin's code before
installing it, as you would any dependency.

What the platform enforces around a loaded plugin:

| Guarantee | How |
|---|---|
| No one can use it until the operator grants it | default deny: loading a plugin grants nothing; only the policy file does |
| It cannot ask for more than its manifest | load-time comparison of code and manifest (above) |
| It cannot touch resources outside its declared scope | every resource its `resource_for` returns is checked against `permissions.resources`, whatever the grants say; a `resource_for` that raises or returns a non-string is denied |
| Bad input never reaches it; bad output never reaches users | the same input and output schema validation as built-in tools |
| Oversized output is refused | measured as JSON against the plugin's limit; non-JSON output (`NaN`, arbitrary objects) is refused |
| A hang does not freeze the server | each call runs in its own thread with its own event loop; the engine's timeout ends the request |
| A hang cannot exhaust threads | at most `ORCH_PLUGIN_WORKERS` calls per plugin at once; a stuck call keeps its slot until it really returns, so further calls wait and time out |
| Crashes are contained | exceptions (including `SystemExit`) become a `tool_execution_error` naming the plugin; at load time they become a refusal |
| Everything is on record | `plugin.loaded` / `plugin.rejected` / `plugin.unloaded` audit events; every call's permission decision, and receipts naming the tool |

What it does **not** guarantee:

- **No sandbox.** Plugin code can read any file and reach any host the server process can, and
  can import anything installed. The scope check limits what the orchestrator *authorizes*, not
  what Python code is able to do. For untrusted code, the WebAssembly sandbox
  (`python_exec`) is the only isolated runtime, and it runs the standard library only.
- **A stuck thread cannot be killed.** Python has no safe way to stop a thread. After a timeout
  the request fails at once, but the plugin's thread runs until its code returns and holds one of
  the plugin's worker slots meanwhile. Threads are daemon threads, so they do not block shutdown.
  Restart the server to clear a plugin that hangs for good.
- **Shared memory.** A plugin can, in principle, change the orchestrator's objects in memory.
  This is why plugins are operator-installed only.
- **CPU-bound loops** in a plugin share the interpreter lock with the server and slow it down
  while they run.

Running plugins in a subprocess or container per plugin, which would remove the first three
limits, is the step needed before anyone other than the operator could install plugins.

## Testing

`orchestrator.plugins.testing.PluginHarness` loads a plugin folder with the server's checks and
runs operations through the real pipeline, with no server, LLM or key:

```python
from orchestrator.plugins.testing import PluginHarness

async def test_get_account():          # pytest-asyncio, or wrap in asyncio.run
    async with PluginHarness("plugins/crm") as h:
        record = await h.run("get_account", {"id": "A-17"})
        assert record.state.value == "completed", h.error(record)
        assert h.output(record)["name"] == "Acme"
        assert record.receipt.steps[0].tool_id == "crm"
```

| Member | Use |
|---|---|
| `await h.run(op, inputs, approve=True)` | run one operation; sensitive ones are approved by a separate reviewer unless `approve=False` |
| `h.output(record)` / `h.error(record)` | the step's output, or its error (`code`, `message`) |
| `h.audit_events(kind)` | audit events, e.g. `"permission.decision"` |
| `h.orchestrator.permissions.check(h.user, tool, op, args)` | a permission decision with its reason, e.g. to test the resource scope |

The harness grants its test user every operation of the plugin on every resource, so a test
checks the plugin, not a policy. The manifest's resource scope still applies.

## Installing on a server

1. Copy the plugin folder into the plugins folder, e.g. `/srv/orchestrator/plugins/crm/`, and
   install anything it `requires`.
2. Set `ORCH_PLUGIN_DIR=/srv/orchestrator/plugins` and run
   `python -m orchestrator check-config`; refused plugins are listed as warnings with the reason
   (the server skips them and serves the rest). A missing plugin folder is an error.
3. Grant it in the policy file, as narrowly as you can:
   ```json
   {"subject": "role:sales", "tool_id": "crm", "operation": "get_account", "resources": ["crm:accounts/*"]}
   ```
4. Restart the server, or call `POST /admin/plugins/reload` as an admin.
   `GET /admin/plugins` lists loaded plugins with their manifests and refused ones with reasons.

Reloading unregisters every plugin and loads the folder again. Requests already running finish
with the plugin instance they started with.

| Setting | Default | Meaning |
|---|---|---|
| `ORCH_PLUGIN_DIR` | unset | folder of plugin folders; unset loads none |
| `ORCH_PLUGIN_MAX_TIMEOUT_S` | `60` | the longest timeout a plugin operation may declare |
| `ORCH_PLUGIN_MAX_OUTPUT_BYTES` | `1048576` | ceiling over every plugin's `max_output_bytes` |
| `ORCH_PLUGIN_WORKERS` | `4` | calls one plugin may run at once |

## Contract versions

The contract is everything in `orchestrator.plugin_api`, the fields and rules of the models a
plugin builds (`ToolSpec`, `OperationSpec`, `ExecutionConstraints`, `ExecutionContext`), the
`ToolAdapter` methods, and the manifest format. Its version is `CONTRACT_VERSION` (now `1.0`).

- A compatible change (a new optional field, a new name) raises the minor version. Plugins keep
  loading.
- A breaking change (a removed or renamed name or field, a new required field, a tighter
  validation rule) raises the major version. The loader then refuses plugins whose manifest names
  the old major, with a reason that says so.

`tests/test_plugin_contract.py` compares the contract with a stored snapshot, so a change cannot
land without a deliberate version decision.
