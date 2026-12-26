"use client";

import { useEffect, useRef, type ChangeEvent, type FormEvent, type KeyboardEvent } from "react";
import { AGENT_BY_ID } from "@/lib/agents";
import type { AgentDefinition, AnswerMode } from "@/lib/types";

interface AttachedFile {
  path: string;
  uploading?: boolean;
  error?: string;
}

interface ComposerProps {
  text: string;
  setText: (v: string) => void;
  mode: AnswerMode;
  setMode: (m: AnswerMode) => void;
  preview: boolean;
  setPreview: (b: boolean) => void;
  partial: boolean;
  setPartial: (b: boolean) => void;
  sending: boolean;
  pocket: string[];
  files: AttachedFile[];
  onAttachFiles: (files: FileList) => void;
  onRemoveFile: (path: string) => void;
  onRemoveAgent: (id: string) => void;
  onOpenPocket: () => void;
  onSubmit: () => void;
}

export function Composer({
  text,
  setText,
  mode,
  setMode,
  preview,
  setPreview,
  partial,
  setPartial,
  sending,
  pocket,
  files,
  onAttachFiles,
  onRemoveFile,
  onRemoveAgent,
  onOpenPocket,
  onSubmit,
}: ComposerProps) {
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(44, el.scrollHeight + 2)}px`;
    el.style.overflowY = el.scrollHeight > 200 ? "auto" : "hidden";
  }, [text]);

  const selectedAgents = pocket
    .map((id) => AGENT_BY_ID.get(id))
    .filter((a): a is AgentDefinition => Boolean(a));

  function handleFormSubmit(ev: FormEvent) {
    ev.preventDefault();
    if (!text.trim() || sending) return;
    onSubmit();
  }

  function handleKeyDown(ev: KeyboardEvent<HTMLTextAreaElement>) {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.nativeEvent.isComposing) {
      ev.preventDefault();
      if (text.trim() && !sending) onSubmit();
    }
  }

  function handleFileChange(ev: ChangeEvent<HTMLInputElement>) {
    if (ev.target.files?.length) onAttachFiles(ev.target.files);
    ev.target.value = "";
  }

  return (
    <form id="composer" className="composer" onSubmit={handleFormSubmit}>
      <div className="composer-inner">
        <div className="pocket-strip" aria-label="Active agents in pocket">
          {selectedAgents.length === 0 ? (
            <>
              <span className="pocket-strip-empty">No agents in pocket yet.</span>
              <button
                type="button"
                className="btn small pocket-strip-edit"
                onClick={onOpenPocket}
              >
                Open Agent Pocket
              </button>
            </>
          ) : (
            <>
              <span className="pocket-strip-label">Pocket:</span>
              {selectedAgents.map((agent) => (
                <span key={agent.id} className="pocket-pill">
                  {agent.name}
                  <button
                    type="button"
                    title={`Remove ${agent.name}`}
                    aria-label={`Remove ${agent.name} from pocket`}
                    onClick={() => onRemoveAgent(agent.id)}
                  >
                    ×
                  </button>
                </span>
              ))}
              <button
                type="button"
                className="btn small quiet pocket-strip-edit"
                onClick={onOpenPocket}
              >
                + Edit pocket
              </button>
            </>
          )}
        </div>

        <div className="chips">
          {files.map((f) => (
            <span key={f.path} className={`chip${f.error ? " error" : ""}`}>
              {f.uploading ? `Uploading ${f.path}…` : f.error ? f.error : f.path}
              {!f.uploading && !f.error ? (
                <button
                  type="button"
                  title="Remove"
                  aria-label={`Remove ${f.path}`}
                  onClick={() => onRemoveFile(f.path)}
                >
                  ×
                </button>
              ) : null}
            </span>
          ))}
        </div>

        <div className="row">
          <input ref={fileRef} type="file" hidden onChange={handleFileChange} />
          <button
            type="button"
            className="btn"
            title="Attach a CSV, text or JSON file"
            onClick={() => fileRef.current?.click()}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M21 11.5 12.5 20a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4L15.5 7.6" />
            </svg>
            <span className="sr">Attach file</span>
          </button>
          <label className="sr" htmlFor="text">
            Message
          </label>
          <textarea
            id="text"
            ref={areaRef}
            rows={1}
            placeholder={
              mode === "code"
                ? "Describe the code you need: the language and what it should do"
                : "Ask about your files or the web"
            }
            title="Enter to send, Shift+Enter for a new line"
            required
            value={text}
            onChange={(ev) => setText(ev.target.value)}
            onKeyDown={handleKeyDown}
          />
          <button id="send" type="submit" className="btn primary" disabled={sending}>
            <span className="send-label">{sending ? "Running…" : "Send"}</span>
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M5 12h14M13 6l6 6-6 6" />
            </svg>
          </button>
        </div>

        <div className="options">
          <div className="mode" role="radiogroup" aria-label="Kind of answer">
            <label title="The agent decides: tools and an answer, or code when you ask for code">
              <input
                type="radio"
                name="mode"
                value="auto"
                checked={mode === "auto"}
                onChange={() => setMode("auto")}
              />
              Ask
            </label>
            <label title="Always answer with code, shown in a console; Python runs in the sandbox">
              <input
                type="radio"
                name="mode"
                value="code"
                checked={mode === "code"}
                onChange={() => setMode("code")}
              />
              Code
            </label>
          </div>
          <label
            className="option"
            title="Plan and check permissions, then show the steps, files and approvals before anything runs"
          >
            <input
              type="checkbox"
              checked={preview}
              onChange={(ev) => setPreview(ev.target.checked)}
            />
            Preview the plan first
          </label>
          <label className="option">
            <input
              type="checkbox"
              checked={partial}
              onChange={(ev) => setPartial(ev.target.checked)}
            />
            Show partial results if some steps fail
          </label>
          <span className="hint">Follow-ups can use earlier results in this conversation.</span>
        </div>
      </div>
    </form>
  );
}
