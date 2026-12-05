"""``PluginTool``: the wrapper every loaded plugin runs behind.

It is a ``ToolAdapter`` like any built-in tool, so the registry, router, permission manager and
execution engine treat it the same way (input and output schemas, grants, approvals, timeouts,
retries, receipts). On top of that it:

- runs each call on its own daemon thread with a fresh event loop, at most ``workers`` at once, so a handler
  that blocks (``time.sleep``, a sync HTTP call, an endless loop) cannot freeze the server; the
  engine's timeout still ends the *request*, but the stuck thread runs on until it returns
  (Python cannot kill a thread), and it holds one of the plugin's worker slots meanwhile;
- refuses any resource outside the manifest's ``permissions.resources`` scope, whatever the
  policy grants (``out_of_scope``);
- refuses outputs larger than the plugin's byte limit;
- turns unexpected exceptions into a plain ``ToolExecutionError`` naming the plugin.

This is not a sandbox: plugin code runs in the server's process with its rights. Only the
operator installs plugins. See docs/PLUGINS.md, "Trust model".
"""

from __future__ import annotations

import asyncio
import json
import threading
from fnmatch import fnmatchcase
from pathlib import Path
from typing import Any

from orchestrator.contracts.context import ExecutionContext
from orchestrator.contracts.tools import ToolSpec
from orchestrator.errors import OrchestratorError, ToolExecutionError
from orchestrator.plugins.manifest import PluginManifest
from orchestrator.tools.base import RESOURCE_PENDING, OperationHandler, ToolAdapter

_INVALID_RESOURCE = "\x00invalid-resource"


class PluginTool(ToolAdapter):
    def __init__(self, inner: ToolAdapter, manifest: PluginManifest, folder: Path, *,
                 max_output_bytes: int, workers: int = 4) -> None:
        self.inner = inner
        self.manifest = manifest
        self.folder = folder
        self.spec: ToolSpec = inner.spec  # type: ignore[misc]  # per-instance, mirrors the plugin's
        self.max_output_bytes = min(max_output_bytes, manifest.limits.max_output_bytes)
        self._scope = tuple(p.casefold() for p in manifest.permissions.resources)
        self.workers = workers
        # A slot is held until the handler's thread really ends, so stuck calls use the plugin's
        # own slots up and later calls wait (and time out) instead of piling up more threads.
        self._slots = asyncio.Semaphore(workers)

    # -- the contract the engine uses ------------------------------------------------------

    def missing_handlers(self) -> list[str]:
        return self.inner.missing_handlers()

    def handler(self, operation: str) -> OperationHandler:
        self.inner.handler(operation)  # raises OperationNotFoundError for unknown operations

        async def run(args: dict[str, Any], ctx: ExecutionContext) -> dict[str, Any]:
            return await self.invoke(operation, args, ctx)

        return run

    async def invoke(self, operation: str, args: dict[str, Any], ctx: ExecutionContext) -> dict[str, Any]:
        handler = self.inner.handler(operation)
        try:
            result = await self._in_thread(handler, args, ctx)
        except OrchestratorError:
            raise
        except Exception as exc:  # noqa: BLE001 - a plugin bug must not look like an engine bug
            raise ToolExecutionError(
                f"plugin {self.manifest.name!r} failed: {type(exc).__name__}: {str(exc)[:300]}",
                details={"plugin": self.manifest.name, "version": self.manifest.version},
            ) from exc
        if not isinstance(result, dict):
            raise ToolExecutionError(
                f"plugin {self.manifest.name!r} returned {type(result).__name__}, not an object",
                details={"plugin": self.manifest.name},
            )
        try:
            size = len(json.dumps(result, ensure_ascii=False, allow_nan=False).encode("utf-8"))
        except (TypeError, ValueError) as exc:
            raise ToolExecutionError(f"plugin {self.manifest.name!r} returned output that is not JSON: {exc}",
                                     details={"plugin": self.manifest.name}) from exc
        if size > self.max_output_bytes:
            raise ToolExecutionError(
                f"plugin {self.manifest.name!r} returned {size} bytes; its limit is {self.max_output_bytes}",
                details={"plugin": self.manifest.name, "bytes": size, "limit": self.max_output_bytes},
            )
        return result

    def resource_for(self, operation: str, args: dict[str, Any]) -> str | None | object:
        try:
            res = self.inner.resource_for(operation, args)
        except Exception:  # noqa: BLE001 - treated as an unknown resource, which is refused
            return _INVALID_RESOURCE
        if res is None or res is RESOURCE_PENDING or isinstance(res, str):
            return res
        return _INVALID_RESOURCE

    def out_of_scope(self, operation: str, resource: str | None) -> str | None:
        if resource is None:
            return None
        name = self.manifest.name
        if resource == _INVALID_RESOURCE:
            return f"plugin {name!r} reported an invalid resource for {operation!r}"
        folded = resource.casefold()
        if not any(fnmatchcase(folded, p) for p in self._scope):
            return f"resource {resource!r} is outside the scope plugin {name!r} declares"
        return None

    async def health_check(self) -> bool:
        try:
            return bool(await asyncio.wait_for(self.inner.health_check(), timeout=5))
        except Exception:  # noqa: BLE001
            return False

    async def aclose(self) -> None:
        try:
            await asyncio.wait_for(self.inner.aclose(), timeout=5)
        except Exception:  # noqa: BLE001
            pass

    async def _in_thread(self, handler: OperationHandler, args: dict[str, Any], ctx: ExecutionContext) -> Any:
        loop = asyncio.get_running_loop()
        await self._slots.acquire()
        future: asyncio.Future[Any] = loop.create_future()

        def settle(result: Any, error: BaseException | None) -> None:
            self._slots.release()
            if future.done():  # the engine gave up (timeout, cancel): drop the late result
                return
            if error is not None:
                future.set_exception(error)
            else:
                future.set_result(result)

        def target() -> None:
            result, error = None, None
            try:
                result = asyncio.run(handler(args, ctx))
            except Exception as exc:  # noqa: BLE001
                error = exc
            except BaseException as exc:  # noqa: BLE001 - SystemExit etc. must not reach the server
                error = ToolExecutionError(f"plugin {self.manifest.name!r} raised {type(exc).__name__}")
            try:
                loop.call_soon_threadsafe(settle, result, error)
            except RuntimeError:  # the server's loop is gone
                pass

        # Daemon: a thread that never returns must not keep the process alive at shutdown.
        threading.Thread(target=target, name=f"plugin-{self.manifest.name}", daemon=True).start()
        return await future

    def info(self) -> dict[str, Any]:
        m = self.manifest
        return {"name": m.name, "version": m.version, "owner": m.owner, "description": m.description,
                "contract": m.contract, "folder": str(self.folder),
                "operations": {k: v.model_dump(mode="json") for k, v in m.operations.items()},
                "resources": list(m.permissions.resources), "max_output_bytes": self.max_output_bytes,
                "requires": list(m.requires)}
