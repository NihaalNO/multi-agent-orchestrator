"use client";

import { canSentence } from "@/lib/format";

interface EmptyStateProps {
  userId: string;
  can: string[];
  onPickPrompt: (prompt: string) => void;
}

export function EmptyState({ userId, can, onPickPrompt }: EmptyStateProps) {
  const capText = canSentence(can);
  const examples = [
    {
      k: "1",
      label: `Read ${userId}’s sales.csv and calculate its average revenue using Python`,
      prompt: `Read users/${userId}/sales.csv and calculate its average revenue using Python.`,
    },
    {
      k: "2",
      label: "Search the web for the latest SaaS revenue growth benchmarks",
      prompt: "Search the web for the latest SaaS revenue growth benchmarks.",
    },
    {
      k: "3",
      label: "Then a follow-up that builds on the last answer: “Now double it using Python”",
      prompt: "Now double it using Python.",
    },
    {
      k: "4",
      label: "Or ask for code: “Write a Python function that checks for palindromes”, shown in a console and run in the sandbox",
      prompt:
        "Write a Python function that checks whether a string is a palindrome, ignoring case and punctuation, and show it on a few examples.",
    },
  ];

  return (
    <section className="empty" aria-labelledby="empty-title">
      <h1 id="empty-title">Ask about your files or the web. Every answer shows its working.</h1>
      <p>
        Each reply lists the steps that ran, cites its evidence, checks every number against it, and
        comes with a signed receipt.
      </p>
      <div className="examples">
        {examples.map((ex) => (
          <button
            key={ex.k}
            type="button"
            className="example"
            onClick={() => onPickPrompt(ex.prompt)}
          >
            <span className="k">{ex.k}</span>
            <span>{ex.label}</span>
          </button>
        ))}
      </div>
      <p className="can">
        {capText ? `${capText} ` : ""}Attach a CSV, text or JSON file with “Attach file”; it goes with
        your next message.
      </p>
    </section>
  );
}
