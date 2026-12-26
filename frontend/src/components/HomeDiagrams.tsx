"use client";

import { useState } from "react";

export function SilosVsNetworkDiagram() {
  return (
    <div className="compare-grid">
      <figure className="diagram-card">
        <figcaption className="compare-head">
          <span>Without an orchestrator</span>
          <span className="num">Isolated</span>
        </figcaption>
        <div className="diagram-body">
          <svg
            viewBox="0 0 460 250"
            className="arch-svg"
            role="img"
            aria-label="Diagram showing isolated agents failing to communicate without an orchestrator"
          >
            {/* Broken dashed conduits */}
            <path d="M 136 62 C 185 62, 185 112, 228 112" className="svg-broken" />
            <path d="M 136 184 C 185 184, 210 156, 260 156" className="svg-broken" />
            <path d="M 326 112 C 350 112, 350 184, 326 184" className="svg-broken" />

            {/* Mismatch markers */}
            <g transform="translate(182, 86)">
              <circle r="11" className="svg-bad-circle" />
              <text y="4" textAnchor="middle" className="svg-bad-x">×</text>
            </g>
            <g transform="translate(202, 169)">
              <circle r="11" className="svg-bad-circle" />
              <text y="4" textAnchor="middle" className="svg-bad-x">×</text>
            </g>

            {/* Disconnected boxes */}
            <g transform="translate(22, 34)">
              <rect width="114" height="54" rx="7" className="svg-box" />
              <text x="57" y="25" textAnchor="middle" className="svg-title">CSV Agent</text>
              <text x="57" y="42" textAnchor="middle" className="svg-sub">raw rows</text>
            </g>
            <g transform="translate(22, 156)">
              <rect width="114" height="54" rx="7" className="svg-box" />
              <text x="57" y="25" textAnchor="middle" className="svg-title">Doc Agent</text>
              <text x="57" y="42" textAnchor="middle" className="svg-sub">plain text</text>
            </g>
            <g transform="translate(230, 84)">
              <rect width="116" height="54" rx="7" className="svg-box" />
              <text x="58" y="25" textAnchor="middle" className="svg-title">Python Agent</text>
              <text x="58" y="42" textAnchor="middle" className="svg-sub">no state</text>
            </g>
            <g transform="translate(260, 162)">
              <rect width="174" height="54" rx="7" className="svg-box svg-box-bad" />
              <text x="87" y="25" textAnchor="middle" className="svg-title">Raw JSON dump</text>
              <text x="87" y="42" textAnchor="middle" className="svg-sub">hard to read</text>
            </g>
          </svg>
        </div>
      </figure>

      <figure className="diagram-card highlight">
        <figcaption className="compare-head">
          <span>With Agent-Network</span>
          <span className="num">Coordinated</span>
        </figcaption>
        <div className="diagram-body">
          <svg
            viewBox="0 0 460 250"
            className="arch-svg"
            role="img"
            aria-label="Diagram showing agents communicating through the Agent-Network orchestrator and shared LangGraph state"
          >
            {/* Solid coordinated conduits */}
            <path id="p1" d="M 116 125 C 148 125, 148 62, 178 62" className="svg-line" />
            <path id="p2" d="M 116 125 C 148 125, 148 188, 178 188" className="svg-line" />
            <path id="p3" d="M 288 62 C 318 62, 318 125, 342 125" className="svg-line-ok" />
            <path id="p4" d="M 288 188 C 318 188, 318 125, 342 125" className="svg-line-ok" />

            {/* Moving data pulses */}
            <circle r="4" className="svg-pulse">
              <animateMotion dur="2.8s" repeatCount="indefinite" path="M 116 125 C 148 125, 148 62, 178 62" />
            </circle>
            <circle r="4" className="svg-pulse">
              <animateMotion dur="2.8s" begin="0.4s" repeatCount="indefinite" path="M 116 125 C 148 125, 148 188, 178 188" />
            </circle>
            <circle r="4" className="svg-pulse-ok">
              <animateMotion dur="2.8s" begin="1.1s" repeatCount="indefinite" path="M 288 62 C 318 62, 318 125, 342 125" />
            </circle>
            <circle r="4" className="svg-pulse-ok">
              <animateMotion dur="2.8s" begin="1.5s" repeatCount="indefinite" path="M 288 188 C 318 188, 318 125, 342 125" />
            </circle>

            {/* Shared LangGraph band */}
            <rect x="164" y="20" width="138" height="210" rx="10" className="svg-state-band" />
            <text x="233" y="37" textAnchor="middle" className="svg-band-label">Shared state</text>

            {/* Orchestrator hub */}
            <g transform="translate(18, 94)">
              <rect width="98" height="62" rx="8" className="svg-box svg-box-accent" />
              <text x="49" y="29" textAnchor="middle" className="svg-title">Orchestrator</text>
              <text x="49" y="47" textAnchor="middle" className="svg-sub-ink">LangGraph</text>
            </g>

            {/* Parallel agents */}
            <g transform="translate(178, 44)">
              <rect width="110" height="48" rx="7" className="svg-box" />
              <text x="55" y="22" textAnchor="middle" className="svg-title">CSV Analyst</text>
              <text x="55" y="38" textAnchor="middle" className="svg-sub">read_csv</text>
            </g>
            <g transform="translate(178, 158)">
              <rect width="110" height="48" rx="7" className="svg-box" />
              <text x="55" y="22" textAnchor="middle" className="svg-title">Python Quant</text>
              <text x="55" y="38" textAnchor="middle" className="svg-sub">data.compute</text>
            </g>

            {/* Formatter output */}
            <g transform="translate(342, 94)">
              <rect width="102" height="62" rx="8" className="svg-box svg-box-ok" />
              <text x="51" y="29" textAnchor="middle" className="svg-title">Formatter</text>
              <text x="51" y="47" textAnchor="middle" className="svg-sub-ok">clean report</text>
            </g>
          </svg>
        </div>
      </figure>
    </div>
  );
}

const FLOW_STATIONS = [
  {
    id: "01",
    label: "Route & authorize",
    role: "Tabular Orchestrator",
    detail: "Validates the DAG, checks default-deny file permissions, and chooses the right branch before any agent runs.",
    token: "read_csv approved · users/dev/sales.csv",
  },
  {
    id: "02",
    label: "Shared state",
    role: "CSV Analyst → Python Quant",
    detail: "Parsed rows, columns, and metadata merge into AgentGraphState so Python reads real data without broken handoffs.",
    token: "state.results['n-csv'].rows → inputs.rows",
  },
  {
    id: "03",
    label: "Parallel & HITL",
    role: "LangGraph Checkpointer",
    detail: "Independent nodes run in parallel supersteps, every step checkpoints to MemorySaver, and interrupts pause for human approval.",
    token: "interrupt() → Command(resume=True)",
  },
  {
    id: "04",
    label: "Human report",
    role: "Result Formatter",
    detail: "Converts any raw JSON execution record into headline metrics, summaries, and clean tables people can verify instantly.",
    token: "formatted.highlights + formatted.sections",
  },
];

export function PipelineFlowDiagram() {
  const [active, setActive] = useState(0);
  const current = FLOW_STATIONS[active];

  return (
    <div className="flow-schematic">
      <div className="flow-track" role="tablist" aria-label="Pipeline stages">
        {FLOW_STATIONS.map((st, idx) => (
          <div key={st.id} className="flow-node-wrap">
            <button
              type="button"
              role="tab"
              aria-selected={active === idx}
              className={`flow-node${active === idx ? " active" : ""}`}
              onClick={() => setActive(idx)}
            >
              <span className="flow-num num">{st.id}</span>
              <span className="flow-label">{st.label}</span>
            </button>
            {idx < FLOW_STATIONS.length - 1 ? (
              <svg viewBox="0 0 40 20" className="flow-connector" aria-hidden="true">
                <path d="M 0 10 L 34 10" className="svg-line" />
                <path d="M 28 5 L 35 10 L 28 15" className="svg-arrow" />
              </svg>
            ) : null}
          </div>
        ))}
      </div>

      <article className="flow-detail">
        <div className="flow-detail-head">
          <span className="num">{current.id}</span>
          <span>{current.role}</span>
        </div>
        <div className="flow-detail-body">
          <h3>{current.label}</h3>
          <p>{current.detail}</p>
          <code className="relay-handoff">{current.token}</code>
        </div>
      </article>
    </div>
  );
}
