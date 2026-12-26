"use client";

import { useState } from "react";
import { copyText } from "@/lib/api";
import {
  codeRun,
  formatValue,
  humanize,
  languageName,
  plural,
  seconds,
  stepMs,
  tokenizeCode,
} from "@/lib/format";
import type { RequestRecord } from "@/lib/types";

interface CodeConsoleProps {
  record: RequestRecord;
}

export function CodeConsole({ record }: CodeConsoleProps) {
  const c = record.code;
  const [copiedCode, setCopiedCode] = useState<string>("");
  const [copiedOut, setCopiedOut] = useState<string>("");

  if (!c) return null;

  const linesCount = c.code.split("\n").length;
  const tokens = tokenizeCode(c.code, c.language);

  // Split tokenized stream into line arrays so each line renders safely with CSS line numbers.
  const lines: { type: "" | "com" | "str" | "num" | "kw"; text: string }[][] = [[]];
  for (const [type, text] of tokens) {
    const pieces = text.split("\n");
    pieces.forEach((piece, i) => {
      if (i > 0) lines.push([]);
      if (piece) lines[lines.length - 1].push({ type, text: piece });
    });
  }

  const run = codeRun(record);
  const runMs = run ? stepMs(run) : null;
  const okRun = run?.status === "succeeded";
  const stdout =
    run?.output?.stdout ||
    (typeof run?.error?.details?.stdout === "string" ? run.error.details.stdout : "") ||
    "";
  const stderr = run?.error
    ? (typeof run.error.details?.traceback === "string"
        ? run.error.details.traceback
        : run.error.message || run.error.code)
    : "";

  async function handleCopyCode() {
    if (!c) return;
    const ok = await copyText(c.code);
    setCopiedCode(ok ? "Copied" : "Copy failed");
    setTimeout(() => setCopiedCode(""), 2000);
  }

  async function handleCopyOut() {
    const ok = await copyText(stdout);
    setCopiedOut(ok ? "Copied" : "Copy failed");
    setTimeout(() => setCopiedOut(""), 2000);
  }

  return (
    <>
      {c.explanation ? <p className="explanation">{c.explanation}</p> : null}

      <figure className="console" aria-label={`${c.filename}, ${languageName(c.language)} code`}>
        <div className="console-bar">
          <span className="file">{c.filename}</span>
          <span className="lang">{languageName(c.language)}</span>
          <span className="dim">{plural(linesCount, "line")}</span>
          {c.syntax_ok === true ? <span className="dim">✓ compiles</span> : null}
          {c.syntax_ok === false ? (
            <span className="run-bad">Syntax error, {c.syntax_error}</span>
          ) : null}
          <span className="spacer" />
          {copiedCode ? (
            <span className="copied" role="status">
              {copiedCode}
            </span>
          ) : null}
          <button type="button" className="btn small" onClick={handleCopyCode}>
            Copy code
          </button>
        </div>
        <pre className="console-code" tabIndex={0}>
          <code>
            {lines.map((line, i) => (
              <span key={i} className="line">
                {line.map((seg, j) =>
                  seg.type ? (
                    <span key={j} className={`tok-${seg.type}`}>
                      {seg.text}
                    </span>
                  ) : (
                    seg.text
                  )
                )}
              </span>
            ))}
          </code>
        </pre>
      </figure>

      <section className="console" aria-label="Program output">
        <div className="console-bar">
          <span className="file">Output</span>
          {!run ? (
            <span className="dim">not run</span>
          ) : (
            <>
              <span className={okRun ? "run-ok" : "run-bad"}>
                {okRun ? "✓ ran in the sandbox" : `✗ ${humanize(run.status)}`}
              </span>
              {runMs != null ? <span className="dim">{seconds(runMs)}</span> : null}
              {stdout ? (
                <>
                  <span className="spacer" />
                  {copiedOut ? (
                    <span className="copied" role="status">
                      {copiedOut}
                    </span>
                  ) : null}
                  <button type="button" className="btn small" onClick={handleCopyOut}>
                    Copy output
                  </button>
                </>
              ) : null}
            </>
          )}
        </div>
        {!run ? (
          <p className="console-note">{c.run_note || "This code was not run."}</p>
        ) : (
          <>
            <pre className={`console-out${stdout ? "" : " empty"}`}>
              {stdout || (okRun ? "(the program printed nothing)" : "")}
            </pre>
            {stderr ? <pre className="console-out err">{stderr}</pre> : null}
            {run.output?.result != null ? (
              <p className="console-note">result = {formatValue(run.output.result)}</p>
            ) : null}
          </>
        )}
      </section>

      {c.model ? (
        <p className="note-line">
          Written by {c.model}
          {run ? "; run by the orchestrator in the WebAssembly sandbox" : ""}.
        </p>
      ) : null}
    </>
  );
}
