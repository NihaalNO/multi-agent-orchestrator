"use client";

export function AgentIcon({ agentId }: { agentId: string }) {
  switch (agentId) {
    case "data-analyst":
      // Spreadsheet / CSV grid logo
      return (
        <span className="agent-icon icon-csv" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <line x1="3" y1="9" x2="21" y2="9" />
            <line x1="9" y1="9" x2="9" y2="20" />
            <line x1="15" y1="9" x2="15" y2="20" />
            <line x1="3" y1="14.5" x2="21" y2="14.5" />
          </svg>
        </span>
      );
    case "python-quant":
      // Analytics / compute bars + trend logo
      return (
        <span className="agent-icon icon-quant" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <line x1="4" y1="20" x2="20" y2="20" />
            <rect x="5" y="12" width="3" height="8" rx="0.5" />
            <rect x="10.5" y="8" width="3" height="12" rx="0.5" />
            <rect x="16" y="4" width="3" height="16" rx="0.5" />
          </svg>
        </span>
      );
    case "doc-reader":
      // Document / folded sheet logo
      return (
        <span className="agent-icon icon-doc" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
            <polyline points="14 3 14 8 19 8" />
            <line x1="9" y1="13" x2="15" y2="13" />
            <line x1="9" y1="17" x2="13" y2="17" />
          </svg>
        </span>
      );
    case "code-builder":
      // Programming brackets logo
      return (
        <span className="agent-icon icon-code" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="8 7 3 12 8 17" />
            <polyline points="16 7 21 12 16 17" />
            <line x1="13.5" y1="5" x2="10.5" y2="19" />
          </svg>
        </span>
      );
    case "receipt-auditor":
      // Verified shield / audit seal logo
      return (
        <span className="agent-icon icon-audit" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 3l7 3v5c0 5-3.2 8.7-7 10-3.8-1.3-7-5-7-10V6l7-3z" />
            <polyline points="9 12 11 14 15.5 9.5" />
          </svg>
        </span>
      );
    case "result-formatter":
      // Structured layout / report formatter logo
      return (
        <span className="agent-icon icon-fmt" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="4" width="18" height="6" rx="1.5" />
            <rect x="3" y="13" width="8" height="7" rx="1.5" />
            <rect x="13" y="13" width="8" height="7" rx="1.5" />
          </svg>
        </span>
      );
    default:
      return (
        <span className="agent-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="7" />
          </svg>
        </span>
      );
  }
}
