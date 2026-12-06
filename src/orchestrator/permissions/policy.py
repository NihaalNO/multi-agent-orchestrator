"""Default-deny, grant-based permission policy (RBAC + operation + resource scoping).

Evaluation for (principal, tool, operation, resource):

1. Collect grants whose subject is one of the principal's subjects (``user:<id>``,
   ``role:<r>``) and whose ``tool_id`` / ``operation`` match (exact or ``*``).
2. Any matching **deny** grant wins → denied.
3. Allow grants must also cover the operation's *registered* access level and the resource.
4. **Sensitive** operations additionally need ``allow_sensitive`` on the grant, and are then
   allowed only *with human approval* (``requires_approval=True``).
5. Nothing matched → denied (default deny).

``{user_id}`` in a resource pattern stands for the caller's own user id, so one grant such as
``file:users/{user_id}/*`` gives every user a private folder.

Resource matching is case-insensitive (``fnmatch`` over case-folded strings) so a deny rule
for ``file:secret/*`` cannot be bypassed with ``SECRET/x`` on a case-insensitive filesystem.
When the resource is still pending (it depends on an upstream output), resource-scoped rules
match *provisionally*; the decision is marked ``provisional`` and must be re-checked with the
real resource before execution.

This module is pure and synchronous: no I/O, no LLM, no plan-supplied inputs.
"""

from __future__ import annotations

from fnmatch import fnmatchcase
from typing import Iterable, Literal

from orchestrator.contracts.permissions import DenialKind

from orchestrator.contracts import (
    AccessLevel,
    DenialExplanation,
    OperationSpec,
    PermissionDecision,
    PermissionGrant,
    Principal,
    ToolSpec,
)

_Match = Literal["yes", "no", "provisional"]
USER_PLACEHOLDER = "{user_id}"
ASK_ADMIN = "Ask an admin to add this grant to the policy."


def explain_denial(
    kind: DenialKind,
    principal: Principal,
    tool: ToolSpec,
    operation: OperationSpec,
    resource: str | None,
    message: str,
    *,
    suggest: bool = True,
    how_to_request: str = ASK_ADMIN,
) -> DenialExplanation:
    """A denial in plain words, with the narrowest grant that would allow exactly this call:
    this user, this tool and operation, the operation's access level, this resource."""
    grant = None
    if suggest:
        grant = PermissionGrant(
            subject=f"user:{principal.user_id}", tool_id=tool.tool_id, operation=operation.name,
            max_access=operation.access, resources=(resource,) if resource else (),
            allow_sensitive=operation.sensitive,
        )
    return DenialExplanation(
        kind=kind, tool_id=tool.tool_id, operation=operation.name, resource=resource,
        required_access=operation.access, message=message, suggested_grant=grant,
        how_to_request=how_to_request if suggest or how_to_request != ASK_ADMIN else
        "No grant can allow this.",
    )


def _own_patterns(grants: Iterable[PermissionGrant], user_id: str) -> list[str]:
    seen: list[str] = []
    for g in grants:
        for p in g.resources:
            p = p.replace(USER_PLACEHOLDER, user_id)
            if p not in seen:
                seen.append(p)
    return seen


def _name_matches(pattern: str, value: str) -> bool:
    return pattern == "*" or pattern == value


def _resource_match(grant: PermissionGrant, resource: str | None, pending: bool, user_id: str) -> _Match:
    if not grant.resources:
        return "yes"
    if pending:
        return "provisional"
    if resource is None:
        return "no"
    folded = resource.casefold()
    # "{user_id}" in a pattern means the caller's own id, e.g. "file:users/{user_id}/*". User ids
    # are restricted to [A-Za-z0-9_.@-], so the substitution cannot inject glob characters.
    patterns = (p.replace(USER_PLACEHOLDER, user_id).casefold() for p in grant.resources)
    return "yes" if any(fnmatchcase(folded, p) for p in patterns) else "no"


class GrantPolicy:
    def __init__(self, grants: Iterable[PermissionGrant] = ()) -> None:
        self._grants: tuple[PermissionGrant, ...] = tuple(grants)

    @property
    def grants(self) -> tuple[PermissionGrant, ...]:
        return self._grants

    def check(
        self,
        principal: Principal,
        tool: ToolSpec,
        operation: OperationSpec,
        resource: str | None = None,
        *,
        resource_pending: bool = False,
    ) -> PermissionDecision:
        subjects = principal.subjects
        applicable = [
            g
            for g in self._grants
            if g.subject in subjects
            and _name_matches(g.tool_id, tool.tool_id)
            and _name_matches(g.operation, operation.name)
        ]
        target = f"{tool.tool_id}.{operation.name}" + (f" on {resource}" if resource else "")
        label = f"{tool.tool_id}.{operation.name}"

        def deny(reason: str, kind: DenialKind, message: str, **kw) -> PermissionDecision:
            known = None if resource_pending else resource
            return PermissionDecision(
                allowed=False, reason=reason, matched_grant=kw.pop("matched_grant", None),
                explanation=explain_denial(kind, principal, tool, operation, known, message, **kw),
            )

        # 1. Deny rules override everything they (possibly) match.
        provisional = False
        for g in applicable:
            if g.effect != "deny":
                continue
            m = _resource_match(g, resource, resource_pending, principal.user_id)
            if m == "yes":
                why = f": {g.description}" if g.description else ""
                return deny(
                    f"denied by rule for {g.subject}: {target}", "deny_rule",
                    f"A rule for {g.subject} blocks {target}{why}.", matched_grant=g, suggest=False,
                    how_to_request="This is blocked on purpose. Ask an admin if you need an exception.",
                )
            if m == "provisional":
                provisional = True  # may still be denied once the resource is known

        # 2. Allow rules: access level + resource.
        allows: list[tuple[PermissionGrant, _Match]] = []
        insufficient_access = False
        lower: list[AccessLevel] = []
        for g in applicable:
            if g.effect != "allow":
                continue
            if not g.max_access.covers(operation.access):
                insufficient_access = True
                lower.append(g.max_access)
                continue
            m = _resource_match(g, resource, resource_pending, principal.user_id)
            if m != "no":
                allows.append((g, m))

        if not allows:
            allow_grants = [g for g in applicable if g.effect == "allow"]
            if insufficient_access and not any(g.max_access.covers(operation.access) for g in allow_grants):
                have = max(lower, key=lambda a: a.rank).value
                return deny(f"{operation.access.value} access required for {target}; grants only allow less",
                            "access_level", f"{label} needs {operation.access.value} access; your grants for "
                            f"{tool.tool_id} allow only {have}.")
            if allow_grants:
                covered = [g for g in allow_grants if g.max_access.covers(operation.access)]
                patterns = ", ".join(_own_patterns(covered, principal.user_id))
                message = (f"Your grants for {label} cover {patterns}, not {resource}." if resource else
                           f"Your grants for {label} apply only to {patterns}, and this call names no resource.")
                return deny(f"no grant covers the resource for {target}", "resource", message)
            return deny(f"no grant allows {target} (default deny)", "no_grant",
                        f"You have no grant for {label}. Everything is denied unless a grant allows it.")

        # 3. Sensitive operations: need allow_sensitive, then human approval.
        if operation.sensitive:
            allows = [(g, m) for g, m in allows if g.allow_sensitive]
            if not allows:
                return deny(
                    f"{target} is sensitive and no grant permits requesting approval for it", "sensitive",
                    f"{label} needs a person's approval each time, and none of your grants allow asking for it.",
                    how_to_request="Ask an admin to add this grant; each run will then wait for an approver.",
                )

        # Prefer a definite match over a provisional one.
        allows.sort(key=lambda gm: gm[1] != "yes")
        grant, m = allows[0]
        return PermissionDecision(
            allowed=True,
            requires_approval=operation.sensitive,
            provisional=provisional or m == "provisional",
            reason=(
                f"allowed by grant for {grant.subject}"
                + (" (requires approval)" if operation.sensitive else "")
                + (" (provisional: resource not yet known)" if provisional or m == "provisional" else "")
            ),
            matched_grant=grant,
        )
