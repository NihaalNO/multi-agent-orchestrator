"""Example plugin: currency conversion with fixed reference rates.

Install it by pointing the server at the folder that holds it:

    ORCH_PLUGIN_DIR=examples/plugins python -m orchestrator serve

then grant it to a role in the policy file, for example
``{"subject": "role:analyst", "tool_id": "currency", "operation": "convert"}``.
See docs/PLUGINS.md.
"""

from __future__ import annotations

from typing import Any

from orchestrator.plugin_api import (
    AccessLevel,
    ExecutionConstraints,
    ExecutionContext,
    OperationSpec,
    ToolAdapter,
    ToolExecutionError,
    ToolSpec,
)

# Fixed demo rates. A real plugin would call a rates API and raise TransientToolError on
# timeouts and rate limits so the engine retries.
RATES = {("USD", "EUR"): 0.92, ("EUR", "USD"): 1.087, ("USD", "INR"): 84.1, ("INR", "USD"): 0.0119}
AS_OF = "2026-11-21"


class CurrencyTool(ToolAdapter):
    spec = ToolSpec(
        tool_id="currency",
        name="Currency Converter",
        description="Converts amounts between currencies using daily reference rates.",
        version="1.0.0",
        reliability=0.8,
        constraints=ExecutionConstraints(timeout_s=5, max_retries=2, expected_latency_ms=100),
        operations=(
            OperationSpec(
                name="convert",
                description="Convert an amount from one currency to another.",
                capabilities=("finance.currency.convert",),
                input_schema={
                    "type": "object",
                    "properties": {
                        "amount": {"type": "number"},
                        "from": {"type": "string", "pattern": "^[A-Z]{3}$"},
                        "to": {"type": "string", "pattern": "^[A-Z]{3}$"},
                    },
                    "required": ["amount", "from", "to"],
                    "additionalProperties": False,
                },
                output_schema={
                    "type": "object",
                    "properties": {"amount": {"type": "number"}, "currency": {"type": "string"},
                                   "rate": {"type": "number"}, "as_of": {"type": "string"}},
                    "required": ["amount", "currency", "rate", "as_of"],
                    "additionalProperties": False,
                },
                access=AccessLevel.READ,
            ),
        ),
    )

    def resource_for(self, operation: str, args: dict[str, Any]) -> str | None:
        # The rate table this call reads. The manifest's "rates:*" scope must cover it.
        return f"rates:{args.get('from', '?')}-{args.get('to', '?')}"

    async def op_convert(self, args: dict[str, Any], ctx: ExecutionContext) -> dict[str, Any]:
        rate = RATES.get((args["from"], args["to"]))
        if rate is None:
            raise ToolExecutionError(f"no rate for {args['from']} to {args['to']}")  # not retried
        return {"amount": round(args["amount"] * rate, 2), "currency": args["to"], "rate": rate, "as_of": AS_OF}
