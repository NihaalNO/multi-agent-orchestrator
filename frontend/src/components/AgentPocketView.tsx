"use client";

import { useState } from "react";
import { AGENT_BY_ID, AGENT_CATALOGUE, POCKET_CATEGORIES } from "@/lib/agents";
import type { AgentDefinition } from "@/lib/types";
import { AgentIcon } from "./AgentIcon";

interface AgentPocketViewProps {
  pocket: string[];
  notice: string | null;
  onToggle: (id: string) => void;
  onClear: () => void;
  onStart: () => void;
  onBack: () => void;
}

export function AgentPocketView({
  pocket,
  notice,
  onToggle,
  onClear,
  onStart,
  onBack,
}: AgentPocketViewProps) {
  const [category, setCategory] = useState<"All" | AgentDefinition["category"]>("All");

  const filtered =
    category === "All" ? AGENT_CATALOGUE : AGENT_CATALOGUE.filter((a) => a.category === category);
  const selected = pocket.map((id) => AGENT_BY_ID.get(id)).filter((a): a is AgentDefinition => Boolean(a));
  const unlockedCaps = [...new Set(selected.flatMap((a) => a.capabilities))];

  return (
    <section id="pocket-view" className="pocket-view" aria-labelledby="pocket-title">
      <div className="pocket-inner">
        <div className="pocket-catalogue">
          <header className="pocket-head">
            <div>
              <h1 id="pocket-title">Agent Pocket</h1>
              <p>
                Pick the specialists you want in your pocket before starting a workflow. Each card lists
                its unique features and capabilities.
              </p>
            </div>
            {pocket.length > 0 ? (
              <button type="button" className="btn small quiet" onClick={onBack}>
                Back to home
              </button>
            ) : null}
          </header>

          {notice ? (
            <div className="callout" role="status">
              {notice}
            </div>
          ) : null}

          <div className="pocket-filters" role="tablist" aria-label="Filter agents by category">
            {POCKET_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                className="filter-pill"
                role="tab"
                aria-selected={category === cat}
                onClick={() => setCategory(cat)}
              >
                {cat}
              </button>
            ))}
          </div>

          <div className="agent-grid">
            {filtered.map((agent) => {
              const added = pocket.includes(agent.id);
              return (
                <article
                  key={agent.id}
                  className={`agent-card${added ? " in-pocket" : ""}`}
                  data-agent={agent.id}
                >
                  <div className="agent-card-top">
                    <span className="agent-code">{agent.code}</span>
                    <span className="agent-cat">{agent.category}</span>
                  </div>
                  <div className="agent-card-body">
                    <div className="agent-title-row">
                      <AgentIcon agentId={agent.id} />
                      <h3>{agent.name}</h3>
                    </div>
                    <p className="agent-role">{agent.role}</p>
                    <ul className="agent-features">
                      {agent.features.map((f) => (
                        <li key={f}>{f}</li>
                      ))}
                    </ul>
                    <div className="agent-caps">
                      {agent.capabilities.map((cap) => (
                        <span key={cap} className="cap-tag">
                          {cap}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="agent-card-foot">
                    <button
                      type="button"
                      className="btn small"
                      aria-pressed={added}
                      onClick={() => onToggle(agent.id)}
                    >
                      {added ? "In pocket (remove)" : "Add to pocket"}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </div>

        <aside className="pocket-cart" aria-labelledby="pocket-cart-title">
          <header className="pocket-cart-head">
            <h2 id="pocket-cart-title">
              Your pocket <span className="count">({selected.length})</span>
            </h2>
            {selected.length > 0 ? (
              <button type="button" className="btn small quiet" onClick={onClear}>
                Clear all
              </button>
            ) : null}
          </header>

          {selected.length === 0 ? (
            <p className="rail-empty">
              Your pocket is empty. Add one or more agents from the catalogue to start your workflow.
            </p>
          ) : (
            <ul className="pocket-cart-list">
              {selected.map((agent) => (
                <li key={agent.id} className="pocket-cart-item">
                  <span className="code">{agent.code}</span>
                  <div className="info">
                    <b>{agent.name}</b>
                    <span>{agent.category}</span>
                  </div>
                  <button
                    type="button"
                    title={`Remove ${agent.name}`}
                    aria-label={`Remove ${agent.name} from pocket`}
                    onClick={() => onToggle(agent.id)}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}

          {unlockedCaps.length > 0 ? (
            <div className="pocket-caps-box">
              <h3>Unlocked capabilities</h3>
              <div className="pocket-caps">
                {unlockedCaps.map((cap) => (
                  <span key={cap} className="cap-tag">
                    {cap}
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          <button
            type="button"
            className="btn primary pocket-start"
            disabled={selected.length === 0}
            onClick={onStart}
          >
            Start workflow
          </button>
          {selected.length === 0 ? (
            <p className="pocket-start-hint">Add at least one agent to enable your workflow.</p>
          ) : null}
        </aside>
      </div>
    </section>
  );
}
