"use client";

import { useState } from "react";

interface SurveyPin {
  id: "orch" | "pocket" | "graph" | "fmt";
  step: string;
  label: string;
  role: string;
  detail: string;
  href: string;
  cta: string;
  shape: "disc" | "diamond" | "triangle";
}

const PINS: SurveyPin[] = [
  {
    id: "orch",
    step: "01",
    label: "Orchestrator",
    role: "Routes & checks permissions",
    detail: "Validates every directed graph before a single tool runs.",
    href: "/workflows",
    cta: "View workflows",
    shape: "disc",
  },
  {
    id: "pocket",
    step: "02",
    label: "Agent Pocket",
    role: "6 specialist agents ready",
    detail: "Pick only the agents you need for CSV, Python, docs, or formatting.",
    href: "/pockets",
    cta: "Open Agent Pocket",
    shape: "diamond",
  },
  {
    id: "graph",
    step: "03",
    label: "LangGraph",
    role: "Parallel & conditional DAG",
    detail: "Shared state, checkpointing, and human-in-the-loop approvals.",
    href: "/workflows/builder",
    cta: "Open builder",
    shape: "triangle",
  },
  {
    id: "fmt",
    step: "04",
    label: "Result Formatter",
    role: "JSON to readable reports",
    detail: "Turns raw execution JSON into clear headline metrics and tables.",
    href: "/workflows",
    cta: "See it run",
    shape: "disc",
  },
];

export function SurveyMapCanvas() {
  const [selected, setSelected] = useState<SurveyPin["id"]>("orch");
  const current = PINS.find((p) => p.id === selected) ?? PINS[0];

  return (
    <div className="survey-map" aria-label="Interactive Agent-Network architecture map">
      <svg
        viewBox="0 0 640 420"
        className="survey-svg"
        role="img"
        aria-label="Topographic survey map showing Agent-Network routing paths"
      >
        {/* Subtle fold creases (Furrow: only on the map) */}
        <line x1="320" y1="0" x2="320" y2="420" className="map-crease" />
        <line x1="0" y1="210" x2="640" y2="210" className="map-crease" />

        {/* Topographic contour lines */}
        <path d="M -20 48 Q 160 12 340 52 T 660 36" className="map-contour" />
        <path d="M -20 88 Q 180 50 360 98 T 660 80" className="map-contour major" />
        <path d="M -20 132 Q 140 94 310 142 T 660 122" className="map-contour" />
        <path d="M -20 176 Q 190 138 350 184 T 660 168" className="map-contour" />
        <path d="M -20 226 Q 170 190 360 236 T 660 218" className="map-contour major" />
        <path d="M -20 274 Q 150 242 330 286 T 660 264" className="map-contour" />
        <path d="M -20 324 Q 180 290 350 336 T 660 314" className="map-contour" />

        {/* Slate water creek */}
        <path d="M -16 364 C 150 318, 410 404, 656 338" className="map-water" />

        {/* Dotted hedge boundary */}
        <polyline points="68,78 552,58 576,304" className="map-hedge" />

        {/* Tangerine title-plan parcel polygon */}
        <polygon points="78,96 528,82 562,296 112,320" className="map-parcel" />

        {/* Subtle surveyor sector labels */}
        <text x="108" y="122" className="map-label">Gate</text>
        <text x="316" y="176" className="map-label">Shared state</text>
        <text x="488" y="274" className="map-label">Output</text>

        {/* Coordinated A2A routes connecting pin centers */}
        <path
          id="route-op"
          d="M 148 202 C 218 202, 236 122, 326 122"
          className={`map-route${selected === "orch" || selected === "pocket" ? " active" : ""}`}
        />
        <path
          id="route-og"
          d="M 148 202 C 218 202, 236 268, 336 268"
          className={`map-route${selected === "orch" || selected === "graph" ? " active" : ""}`}
        />
        <path
          id="route-pf"
          d="M 326 122 C 414 122, 434 196, 514 196"
          className={`map-route${selected === "pocket" || selected === "fmt" ? " active" : ""}`}
        />
        <path
          id="route-gf"
          d="M 336 268 C 418 268, 434 196, 514 196"
          className={`map-route${selected === "graph" || selected === "fmt" ? " active" : ""}`}
        />

        {/* Animated data pulses along routes */}
        <circle r="4.5" className="map-pulse">
          <animateMotion dur="3.2s" repeatCount="indefinite" path="M 148 202 C 218 202, 236 122, 326 122" />
        </circle>
        <circle r="4.5" className="map-pulse">
          <animateMotion dur="3.2s" begin="0.5s" repeatCount="indefinite" path="M 148 202 C 218 202, 236 268, 336 268" />
        </circle>
        <circle r="4.5" className="map-pulse ok">
          <animateMotion dur="3.2s" begin="1.4s" repeatCount="indefinite" path="M 326 122 C 414 122, 434 196, 514 196" />
        </circle>
        <circle r="4.5" className="map-pulse ok">
          <animateMotion dur="3.2s" begin="1.8s" repeatCount="indefinite" path="M 336 268 C 418 268, 434 196, 514 196" />
        </circle>
      </svg>

      {PINS.map((pin) => {
        const isOpen = selected === pin.id;
        return (
          <button
            key={pin.id}
            type="button"
            className={`survey-pin pin-${pin.id}${isOpen ? " open" : ""}`}
            onClick={() => setSelected(pin.id)}
            aria-pressed={isOpen}
          >
            <span className={`pin-shape ${pin.shape}`} aria-hidden="true" />
            <span className="pin-tag">{pin.label}</span>
          </button>
        );
      })}

      <div className="survey-card">
        <div className="survey-card-head">
          <span>Station {current.step}</span>
          <span className="num">{current.id}</span>
        </div>
        <div className="survey-card-body">
          <b>{current.label}</b>
          <p className="survey-role">{current.role}</p>
          <p className="survey-detail">{current.detail}</p>
          <a href={current.href} className="survey-link">
            {current.cta}
          </a>
        </div>
      </div>
    </div>
  );
}
