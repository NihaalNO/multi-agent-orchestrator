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
      label: "List files in your folder and inspect a JSON or text note",
      prompt: `List users/${userId} and inspect notes.txt.`,
    },
    {
      k: "3",
      label: "Run a standalone Python calculation on a sample list of numbers",
      prompt: "Calculate the mean and median of [12, 18, 24, 30, 42] using Python.",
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
