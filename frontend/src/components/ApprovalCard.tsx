"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { errorText, humanize, toolWords } from "@/lib/format";
import type { ApprovalDetails, Principal } from "@/lib/types";

interface ApprovalCardProps {
  apiKey: string;
  me: Principal;
  taskId: string;
  approvalId: string;
  onUnauthorized: () => void;
  onDecided: () => void;
}

export function ApprovalCard({
  apiKey,
  me,
  taskId,
  approvalId,
  onUnauthorized,
  onDecided,
}: ApprovalCardProps) {
  const [details, setDetails] = useState<ApprovalDetails | null>(null);
  const [decision, setDecision] = useState<"approved" | "denied" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiFetch<ApprovalDetails>(apiKey, "GET", `/approvals/${encodeURIComponent(approvalId)}`, {
      onUnauthorized,
    })
      .then((res) => {
        if (active && res.ok && res.data) setDetails(res.data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [apiKey, approvalId, onUnauthorized]);

  const canApprove = me.roles.includes("approver");

  async function decide(approve: boolean) {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch(
        apiKey,
        "POST",
        `/approvals/${encodeURIComponent(approvalId)}/${approve ? "approve" : "deny"}`,
        { body: {}, onUnauthorized }
      );
      if (!res.ok) {
        setError(errorText(res.data, res.status));
        setBusy(false);
        return;
      }
      setDecision(approve ? "approved" : "denied");
      onDecided();
    } catch {
      setError("Could not reach the server.");
      setBusy(false);
    }
  }

  return (
    <div className="approval">
      <strong>Approval needed: {humanize(taskId)}</strong>
      {details ? (
        <>
          <span>
            {toolWords(details.tool_id, details.operation)}
            {details.resource ? ` on ${details.resource}` : ""}
          </span>
          <pre>{details.args_preview}</pre>
        </>
      ) : null}
      {!canApprove ? (
        <span className="note-line">
          Waiting for someone with the approver role. Ask them to approve it, then press Continue.
        </span>
      ) : decision ? (
        <span className={`tag ${decision === "approved" ? "ok" : "bad"}`}>
          {decision === "approved" ? "Approved" : "Denied"}
        </span>
      ) : (
        <div className="actions">
          <button type="button" className="btn primary" disabled={busy} onClick={() => decide(true)}>
            Approve
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => decide(false)}>
            Deny
          </button>
          {error ? <span className="error">{error}</span> : null}
        </div>
      )}
    </div>
  );
}
