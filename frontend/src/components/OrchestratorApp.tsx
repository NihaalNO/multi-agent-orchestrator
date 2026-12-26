"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AGENT_BY_ID, loadPocketFromSession, savePocketToSession } from "@/lib/agents";
import {
  apiFetch,
  fetchDevSessionKey,
  newIdempotencyKey,
  storedKeyGet,
  storedKeySet,
  streamRequest,
  verifyKey,
} from "@/lib/api";
import {
  describeCapabilities,
  errorText,
  humanize,
  languageName,
  outcomeOf,
  plural,
  seconds,
  toolWords,
} from "@/lib/format";
import type {
  AgentDefinition,
  AnswerMode,
  ConversationTurn,
  Principal,
  ProgressEvent,
  RequestRecord,
  TurnProgress,
  WorkflowRecord,
} from "@/lib/types";
import { AgentPocketView } from "./AgentPocketView";
import { Composer } from "./Composer";
import { EmptyState } from "./EmptyState";
import { Rail } from "./Rail";
import { SignInView } from "./SignInView";
import { TurnCard } from "./TurnCard";

const MAX_CONTEXT = 5;

interface AttachedFile {
  path: string;
  uploading?: boolean;
  error?: string;
}

export function OrchestratorApp() {
  const [booting, setBooting] = useState(true);
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [me, setMe] = useState<Principal | null>(null);
  const [signInError, setSignInError] = useState<string | null>(null);

  const [can, setCan] = useState<string[]>([]);
  const [workflows, setWorkflows] = useState<WorkflowRecord[]>([]);

  const [pocket, setPocket] = useState<string[]>([]);
  const [pocketOpen, setPocketOpen] = useState(false);
  const [pocketNotice, setPocketNotice] = useState<string | null>(null);

  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const turnCounter = useRef(0);

  const [text, setText] = useState("");
  const [mode, setMode] = useState<AnswerMode>("auto");
  const [preview, setPreview] = useState(false);
  const [partial, setPartial] = useState(true);
  const [files, setFiles] = useState<AttachedFile[]>([]);
  const [sending, setSending] = useState(false);
  const [statusAnnouncement, setStatusAnnouncement] = useState("");

  const signOut = useCallback((message?: string) => {
    setApiKey(null);
    setMe(null);
    setSignInError(message ?? null);
    setTurns([]);
    setHistory([]);
    setFiles([]);
    setText("");
    setWorkflows([]);
    setPocket([]);
    savePocketToSession([]);
    setPocketOpen(false);
    setPocketNotice(null);
    storedKeySet(null);
    turnCounter.current = 0;
  }, []);

  const loadWorkflows = useCallback(
    async (key: string) => {
      try {
        const res = await apiFetch<{ workflows?: WorkflowRecord[] }>(key, "GET", "/workflows", {
          onUnauthorized: () => signOut("Your API key was not accepted. Sign in again."),
        });
        if (res.ok && res.data?.workflows) setWorkflows(res.data.workflows);
      } catch {
        // Ignore transient workflow load errors.
      }
    },
    [signOut]
  );

  const loadCapabilities = useCallback(
    async (key: string) => {
      try {
        const res = await apiFetch<Record<string, string[]>>(key, "GET", "/capabilities", {
          onUnauthorized: () => signOut("Your API key was not accepted. Sign in again."),
        });
        if (res.ok && res.data) setCan(describeCapabilities(Object.keys(res.data)));
      } catch {
        setCan([]);
      }
    },
    [signOut]
  );

  const finishSignIn = useCallback(
    async (key: string): Promise<boolean> => {
      const principal = await verifyKey(key);
      if (!principal) return false;
      setApiKey(key);
      setMe(principal);
      setSignInError(null);
      storedKeySet(key);
      const savedPocket = loadPocketFromSession();
      setPocket(savedPocket);
      setPocketOpen(savedPocket.length === 0);
      await loadCapabilities(key);
      void loadWorkflows(key);
      return true;
    },
    [loadCapabilities, loadWorkflows]
  );

  useEffect(() => {
    let active = true;
    (async () => {
      const saved = storedKeyGet();
      if (saved && (await finishSignIn(saved))) {
        if (active) setBooting(false);
        return;
      }
      const devKey = await fetchDevSessionKey();
      if (devKey && (await finishSignIn(devKey))) {
        if (active) setBooting(false);
        return;
      }
      if (active) {
        storedKeySet(null);
        setBooting(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [finishSignIn]);

  function toggleAgent(id: string) {
    if (!AGENT_BY_ID.has(id)) return;
    setPocket((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      savePocketToSession(next);
      if (next.length > 0) setPocketNotice(null);
      return next;
    });
  }

  function clearPocket() {
    setPocket([]);
    savePocketToSession([]);
  }

  function openPocket(notice?: string) {
    setPocketNotice(notice ?? null);
    setPocketOpen(true);
  }

  function newConversation() {
    setTurns([]);
    setHistory([]);
    setFiles([]);
    setText("");
    turnCounter.current = 0;
    setPocketOpen(false);
  }

  async function handleAttachFiles(fileList: FileList) {
    if (!apiKey || !me) return;
    for (const file of Array.from(fileList)) {
      const tempPath = file.name;
      setFiles((prev) => [...prev, { path: tempPath, uploading: true }]);
      const remotePath = `users/${me.user_id}/${file.name}`;
      try {
        const res = await apiFetch<{ path: string }>(
          apiKey,
          "PUT",
          `/files/${encodeURI(remotePath)}?overwrite=true`,
          {
            raw: file,
            onUnauthorized: () => signOut("Your API key was not accepted. Sign in again."),
          }
        );
        if (!res.ok || !res.data) {
          const msg = `${file.name}: ${errorText(res.data, res.status)}`;
          setFiles((prev) =>
            prev.map((f) => (f.path === tempPath ? { path: tempPath, error: msg } : f))
          );
          setTimeout(() => {
            setFiles((prev) => prev.filter((f) => f.path !== tempPath));
          }, 6000);
          continue;
        }
        setFiles((prev) =>
          prev.map((f) => (f.path === tempPath ? { path: res.data!.path } : f))
        );
      } catch {
        setFiles((prev) => prev.filter((f) => f.path !== tempPath));
      }
    }
  }

  function applyProgressEvent(progress: TurnProgress, msg: ProgressEvent): TurnProgress {
    let phase = progress.phase;
    const tasks = [...progress.tasks];
    const ensure = (taskId: string) => {
      let idx = tasks.findIndex((t) => !t.divider && t.task_id === taskId);
      if (idx === -1) {
        tasks.push({ task_id: taskId, status: "pending", info: "", ms: "" });
        idx = tasks.length - 1;
      }
      return idx;
    };

    switch (msg.type) {
      case "planner_retry":
        phase = "Planning (asking again: the first plan was unreadable)";
        break;
      case "planned":
        if (msg.tasks?.length) phase = `Running ${plural(msg.tasks.length, "step")}`;
        msg.tasks?.forEach(ensure);
        break;
      case "executing":
        msg.tasks?.forEach(ensure);
        break;
      case "task_started":
        if (msg.task_id) {
          const idx = ensure(msg.task_id);
          tasks[idx] = {
            ...tasks[idx],
            status: "running",
            info: toolWords(msg.tool, msg.operation),
          };
        }
        break;
      case "task_retry":
        if (msg.task_id) {
          const idx = ensure(msg.task_id);
          tasks[idx] = {
            ...tasks[idx],
            info: msg.attempt ? `retrying (attempt ${msg.attempt + 1})` : "retrying",
          };
        }
        break;
      case "task_finished":
        if (msg.task_id) {
          const idx = ensure(msg.task_id);
          tasks[idx] = {
            ...tasks[idx],
            status: msg.status ?? "succeeded",
            ms: msg.deduplicated
              ? "reused"
              : msg.duration_ms != null
                ? seconds(msg.duration_ms)
                : "",
            info: msg.error || tasks[idx].info,
          };
        }
        break;
      case "approval_needed":
        if (msg.task_id) {
          const idx = ensure(msg.task_id);
          tasks[idx] = { ...tasks[idx], info: "waiting for approval" };
        }
        break;
      case "replanning":
        phase = `Re-planning after ${(msg.failed ?? []).join(", ")} failed`;
        tasks.push({ task_id: `div-${tasks.length}`, status: "pending", info: "Revised plan", ms: "", divider: true });
        break;
      case "coding":
        phase = "Writing the code";
        break;
      case "coded":
        phase = msg.runnable
          ? `Running the ${languageName(msg.language || "")} code in the sandbox`
          : "Code written";
        break;
      case "answering":
        phase = "Writing the answer from the results";
        break;
      case "finished":
        phase = "Done";
        break;
    }

    setStatusAnnouncement(phase);
    return { ...progress, phase, tasks };
  }

  async function runStreamIntoTurn(
    turnId: string,
    body: Record<string, unknown>,
    path = "/requests",
    initialPhase = "Planning"
  ) {
    if (!apiKey) return;
    const started = Date.now();
    let timer: ReturnType<typeof setInterval> | null = setInterval(() => {
      const elapsedSec = Math.round((Date.now() - started) / 1000);
      setTurns((prev) =>
        prev.map((t) =>
          t.id === turnId && t.progress ? { ...t, progress: { ...t.progress, elapsedSec } } : t
        )
      );
    }, 1000);

    setTurns((prev) =>
      prev.map((t) =>
        t.id === turnId
          ? {
              ...t,
              status: "run",
              record: null,
              localError: null,
              progress: { phase: initialPhase, tasks: [], elapsedSec: 0 },
            }
          : t
      )
    );

    try {
      const res = await streamRequest(
        apiKey,
        body,
        { "Idempotency-Key": newIdempotencyKey() },
        (msg) => {
          setTurns((prev) =>
            prev.map((t) =>
              t.id === turnId && t.progress
                ? { ...t, progress: applyProgressEvent(t.progress, msg) }
                : t
            )
          );
        },
        () => signOut("Your API key was not accepted. Sign in again."),
        path
      );

      if (timer) {
        clearInterval(timer);
        timer = null;
      }

      const rec = res.data as RequestRecord | null;
      if (rec && rec.state) {
        const [tone, label] = outcomeOf(rec);
        setStatusAnnouncement(`${label}.`);
        setTurns((prev) =>
          prev.map((t) =>
            t.id === turnId
              ? { ...t, status: tone, progress: null, record: rec, httpStatus: res.status }
              : t
          )
        );
        if (rec.state === "completed" && rec.request_id) {
          setHistory((prev) => [...prev, rec.request_id]);
        }
      } else {
        setTurns((prev) =>
          prev.map((t) =>
            t.id === turnId
              ? {
                  ...t,
                  status: "bad",
                  progress: null,
                  record: rec,
                  httpStatus: res.status,
                }
              : t
          )
        );
      }
    } catch (e) {
      if (timer) clearInterval(timer);
      setTurns((prev) =>
        prev.map((t) =>
          t.id === turnId
            ? {
                ...t,
                status: "bad",
                progress: null,
                localError:
                  e instanceof Error && e.message === "unauthorized"
                    ? "Signed out."
                    : "Could not reach the server.",
              }
            : t
        )
      );
    } finally {
      if (timer) clearInterval(timer);
    }
  }

  async function handleSubmit() {
    const trimmed = text.trim();
    if (!trimmed || sending || !apiKey) return;
    if (pocket.length === 0) {
      openPocket("Add at least one agent to your pocket before starting a workflow.");
      return;
    }

    const agents = pocket
      .map((id) => AGENT_BY_ID.get(id))
      .filter((a): a is AgentDefinition => Boolean(a));
    const readyFiles = files.filter((f) => !f.uploading && !f.error).map((f) => f.path);
    setFiles([]);
    setText("");

    const num = ++turnCounter.current;
    const turnId = `turn-${num}`;
    const newTurn: ConversationTurn = {
      id: turnId,
      number: num,
      text: trimmed,
      files: readyFiles,
      agents,
      status: "run",
      progress: { phase: "Planning", tasks: [], elapsedSec: 0 },
      record: null,
      httpStatus: 200,
    };
    setTurns((prev) => [...prev, newTurn]);
    setSending(true);
    setTimeout(() => {
      document.getElementById(turnId)?.scrollIntoView({ block: "start", behavior: "smooth" });
    }, 30);

    await runStreamIntoTurn(turnId, {
      text: trimmed,
      files: readyFiles,
      allow_partial: partial,
      context: history.slice(-MAX_CONTEXT),
      mode,
      preview,
    });
    setSending(false);
  }

  async function handleRunWorkflow(
    wf: WorkflowRecord,
    values: Record<string, string | number | boolean>
  ) {
    if (!apiKey) return;
    setPocketOpen(false);
    const num = ++turnCounter.current;
    const turnId = `turn-${num}`;
    setTurns((prev) => [
      ...prev,
      {
        id: turnId,
        number: num,
        text: `Run the saved workflow “${wf.name}”`,
        files: [],
        agents: [],
        status: "run",
        progress: { phase: "Starting the saved steps", tasks: [], elapsedSec: 0 },
        record: null,
        httpStatus: 200,
      },
    ]);
    await runStreamIntoTurn(
      turnId,
      { values, preview },
      `/workflows/${encodeURIComponent(wf.workflow_id)}/run`,
      "Starting the saved steps"
    );
    void loadWorkflows(apiKey);
  }

  async function handleCancelPreview(turnId: string, requestId: string) {
    if (!apiKey) return;
    try {
      const res = await apiFetch<RequestRecord>(
        apiKey,
        "POST",
        `/requests/${encodeURIComponent(requestId)}/cancel`,
        { onUnauthorized: () => signOut("Your API key was not accepted. Sign in again.") }
      );
      if (res.data) {
        const [tone] = outcomeOf(res.data);
        setTurns((prev) =>
          prev.map((t) =>
            t.id === turnId
              ? { ...t, status: tone, record: res.data, httpStatus: res.status }
              : t
          )
        );
      }
    } catch {
      // Ignore transient cancel failure.
    }
  }

  async function handleResume(turnId: string, requestId: string) {
    if (!apiKey) return;
    setTurns((prev) => prev.map((t) => (t.id === turnId ? { ...t, status: "run" } : t)));
    setStatusAnnouncement("Continuing.");
    try {
      const res = await apiFetch<RequestRecord>(
        apiKey,
        "POST",
        `/requests/${encodeURIComponent(requestId)}/resume`,
        { onUnauthorized: () => signOut("Your API key was not accepted. Sign in again.") }
      );
      if (res.data) {
        const [tone] = outcomeOf(res.data);
        setTurns((prev) =>
          prev.map((t) =>
            t.id === turnId
              ? { ...t, status: tone, record: res.data, httpStatus: res.status }
              : t
          )
        );
      }
    } catch {
      setTurns((prev) =>
        prev.map((t) =>
          t.id === turnId ? { ...t, status: "bad", localError: "Could not reach the server." } : t
        )
      );
    }
  }

  const handleUnauthorized = useCallback(() => {
    signOut("Your API key was not accepted. Sign in again.");
  }, [signOut]);

  return (
    <>
      <header className="bar">
        <span className="brand">
          <span className="brand-mark" aria-hidden="true" />
          Orchestrator
        </span>
        {me ? (
          <>
            <button
              id="pocket-toggle"
              className="btn small pocket-toggle"
              type="button"
              aria-expanded={pocketOpen}
              aria-controls="pocket-view"
              onClick={() => (pocketOpen ? setPocketOpen(false) : openPocket())}
            >
              <span>Agent Pocket</span>
              <span className="pocket-count">{pocket.length}</span>
            </button>
            <button
              id="new-conversation-top"
              className="btn quiet small only-narrow"
              type="button"
              onClick={newConversation}
            >
              New<span className="long">&nbsp;conversation</span>
            </button>
            <span className="who">
              <strong>{me.user_id}</strong>
              {me.roles.map(humanize).join(" · ") || "No roles"}
            </span>
            <button className="btn small" type="button" onClick={() => signOut()}>
              Sign out
            </button>
          </>
        ) : null}
      </header>

      {booting ? (
        <main className="boot">Loading Orchestrator…</main>
      ) : !me || !apiKey ? (
        <SignInView initialError={signInError} onSignIn={finishSignIn} />
      ) : (
        <div className="workspace">
          <Rail
            apiKey={apiKey}
            me={me}
            turns={turns}
            workflows={workflows}
            onNewConversation={newConversation}
            onJumpToTurn={(id) =>
              document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" })
            }
            onRunWorkflow={handleRunWorkflow}
            onRefreshWorkflows={() => void loadWorkflows(apiKey)}
            onUnauthorized={handleUnauthorized}
          />

          <main id="chat" className="chat">
            {pocketOpen ? (
              <AgentPocketView
                pocket={pocket}
                notice={pocketNotice}
                onToggle={toggleAgent}
                onClear={clearPocket}
                onStart={() => {
                  if (pocket.length > 0) setPocketOpen(false);
                }}
                onBack={() => setPocketOpen(false)}
              />
            ) : (
              <>
                <div className="log">
                  {turns.length === 0 ? (
                    <EmptyState
                      userId={me.user_id}
                      can={can}
                      onPickPrompt={(prompt) => setText(prompt)}
                    />
                  ) : (
                    turns.map((turn) => (
                      <TurnCard
                        key={turn.id}
                        turn={turn}
                        apiKey={apiKey}
                        me={me}
                        can={can}
                        onUnauthorized={handleUnauthorized}
                        onRunPreview={(tid, rid, edits) =>
                          void runStreamIntoTurn(
                            tid,
                            edits,
                            `/requests/${encodeURIComponent(rid)}/run`,
                            "Starting the plan"
                          )
                        }
                        onCancelPreview={(tid, rid) => void handleCancelPreview(tid, rid)}
                        onResume={(tid, rid) => void handleResume(tid, rid)}
                        onWorkflowSaved={() => void loadWorkflows(apiKey)}
                      />
                    ))
                  )}
                </div>

                <Composer
                  text={text}
                  setText={setText}
                  mode={mode}
                  setMode={setMode}
                  preview={preview}
                  setPreview={setPreview}
                  partial={partial}
                  setPartial={setPartial}
                  sending={sending}
                  pocket={pocket}
                  files={files}
                  onAttachFiles={(fl) => void handleAttachFiles(fl)}
                  onRemoveFile={(path) => setFiles((prev) => prev.filter((f) => f.path !== path))}
                  onRemoveAgent={toggleAgent}
                  onOpenPocket={() => openPocket()}
                  onSubmit={() => void handleSubmit()}
                />
              </>
            )}

            <p className="sr" role="status" aria-live="polite">
              {statusAnnouncement}
            </p>
          </main>
        </div>
      )}
    </>
  );
}
