"use client";

import { useState, type FormEvent } from "react";
import { providerOf } from "@/lib/api";

interface SignInViewProps {
  initialError?: string | null;
  onSignIn: (key: string) => Promise<boolean>;
}

export function SignInView({ initialError, onSignIn }: SignInViewProps) {
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(ev: FormEvent) {
    ev.preventDefault();
    const trimmed = key.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    const provider = providerOf(trimmed);
    if (provider) {
      setKey("");
      setError(
        `That looks like a ${provider} key. It was not sent anywhere. The server already has its own ` +
          `${provider} key; sign in with your orchestrator API key instead (dev server: config/dev/api-key.txt).`
      );
      setBusy(false);
      return;
    }
    const ok = await onSignIn(trimmed);
    if (!ok) {
      setError(
        "That key was not accepted. Use the orchestrator API key issued for your user " +
          "(dev server: config/dev/api-key.txt), not an LLM provider key."
      );
    }
    setBusy(false);
  }

  return (
    <section className="signin">
      <form className="card" onSubmit={handleSubmit}>
        <h1>Sign in</h1>
        <p>
          Paste your <strong>orchestrator</strong> API key: the key your administrator issued for your user
          (on the dev server it is in <code>config/dev/api-key.txt</code>). Not an OpenAI, Groq, Anthropic,
          Gemini or Tavily key; those stay on the server.
        </p>
        <p>The key stays in this browser tab only and is cleared when the tab closes.</p>
        <label htmlFor="key">Orchestrator API key</label>
        <input
          id="key"
          type="password"
          autoComplete="off"
          spellCheck={false}
          required
          value={key}
          onChange={(ev) => setKey(ev.target.value)}
        />
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" className="btn primary" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </section>
  );
}
