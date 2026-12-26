"use client";

import { humanize } from "@/lib/format";
import type { Principal } from "@/lib/types";

interface TopBarProps {
  active: "workspace" | "pockets" | "workflows";
  pocketCount: number;
  me: Principal | null;
  onSignOut?: () => void;
  extra?: React.ReactNode;
}

export function TopBar({ active, pocketCount, me, onSignOut, extra }: TopBarProps) {
  return (
    <header className="bar">
      <a className="brand" href="/ui">
        <span className="brand-mark" aria-hidden="true" />
        Orchestrator
      </a>

      <nav className="top-nav" aria-label="Primary navigation">
        <a href="/ui" className={`nav-link${active === "workspace" ? " active" : ""}`}>
          Workspace
        </a>
        <a href="/pockets" className={`nav-link${active === "pockets" ? " active" : ""}`}>
          Agent Pocket
          <span className="pocket-count">{pocketCount}</span>
        </a>
        <a href="/workflows" className={`nav-link${active === "workflows" ? " active" : ""}`}>
          Workflows
        </a>
      </nav>

      {extra}

      {me ? (
        <>
          <span className="who">
            <strong>{me.user_id}</strong>
            {me.roles.map(humanize).join(", ") || "No roles"}
          </span>
          {onSignOut ? (
            <button className="btn small" type="button" onClick={onSignOut}>
              Sign out
            </button>
          ) : null}
        </>
      ) : null}
    </header>
  );
}
