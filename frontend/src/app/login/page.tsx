"use client";

import { useEffect, useState, type FormEvent } from "react";
import { loadPocketFromSession } from "@/lib/agents";
import { fetchDevSessionKey, providerOf, storedKeySet, verifyKey } from "@/lib/api";
import { TopBar } from "@/components/TopBar";

export default function LoginPage() {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [apiKey, setApiKey] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pocketCount, setPocketCount] = useState(0);
  const [nextPath, setNextPath] = useState("/workflows");

  useEffect(() => {
    setPocketCount(loadPocketFromSession().length);
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      if (params.get("mode") === "signup") setMode("signup");
      const rawNext = params.get("next") || "";
      if (rawNext.startsWith("/") && !rawNext.startsWith("//")) {
        setNextPath(rawNext);
      }
    }
  }, []);

  async function handleLogin(ev: FormEvent) {
    ev.preventDefault();
    const trimmed = apiKey.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    setNotice(null);

    const provider = providerOf(trimmed);
    if (provider) {
      setApiKey("");
      setError(
        `That looks like a ${provider} key. It was not sent. Sign in with your orchestrator API key instead (dev server: config/dev/api-key.txt).`
      );
      setBusy(false);
      return;
    }

    const principal = await verifyKey(trimmed);
    if (!principal) {
      setError("That key was not accepted. Check config/dev/api-key.txt on the local dev server.");
      setBusy(false);
      return;
    }

    storedKeySet(trimmed);
    window.location.href = nextPath;
  }

  async function handleDevSignIn() {
    setBusy(true);
    setError(null);
    setNotice(null);
    const devKey = await fetchDevSessionKey();
    if (!devKey) {
      setError("Local dev auto-sign-in is unavailable. Enter your orchestrator API key manually.");
      setBusy(false);
      return;
    }
    const principal = await verifyKey(devKey);
    if (!principal) {
      setError("Dev key could not be verified.");
      setBusy(false);
      return;
    }
    storedKeySet(devKey);
    window.location.href = nextPath;
  }

  function handleSignup(ev: FormEvent) {
    ev.preventDefault();
    setError(null);
    if (!displayName.trim()) {
      setError("Enter a name for your workspace profile.");
      return;
    }
    setNotice(
      `Profile request noted for ${displayName.trim()}. To issue a real API key on this self-hosted server, run: python -m orchestrator hash-key --generate and add the hash to config/principals.json — or click "Continue with local dev account" below.`
    );
  }

  return (
    <>
      <TopBar active="login" pocketCount={pocketCount} me={null} />
      <main className="auth-page">
        <div className="auth-grid">
          <div className="auth-copy hero-enter">
            <h1>Your Agent-Network desk, locked by default.</h1>
            <p>
              Every request, uploaded file, and LangGraph checkpoint belongs to a verified user ID
              and role policy. No key leaves this browser tab.
            </p>
            <div className="auth-facts">
              <div>
                <span className="num">01</span>
                <span>SHA-256 hashed API keys checked in constant time</span>
              </div>
              <div>
                <span className="num">02</span>
                <span>Default-deny permissions per tool, action, and file</span>
              </div>
              <div>
                <span className="num">03</span>
                <span>Session stored in tab memory only</span>
              </div>
            </div>
          </div>

          <section className="auth-card hero-enter hero-enter-late">
            <div className="auth-card-head">
              <h1>{mode === "login" ? "Log in" : "Create account"}</h1>
              <div className="mode auth-mode" role="tablist" aria-label="Authentication mode">
                <label>
                  <input
                    type="radio"
                    name="auth-mode"
                    checked={mode === "login"}
                    onChange={() => {
                      setMode("login");
                      setError(null);
                      setNotice(null);
                    }}
                  />
                  Log in
                </label>
                <label>
                  <input
                    type="radio"
                    name="auth-mode"
                    checked={mode === "signup"}
                    onChange={() => {
                      setMode("signup");
                      setError(null);
                      setNotice(null);
                    }}
                  />
                  Sign up
                </label>
              </div>
            </div>

            {mode === "login" ? (
              <form className="auth-form" onSubmit={handleLogin}>
                <label className="auth-field">
                  <span>Orchestrator API key</span>
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="Paste your key (dev: config/dev/api-key.txt)"
                    required
                    value={apiKey}
                    onChange={(ev) => setApiKey(ev.target.value)}
                  />
                </label>
                {error ? (
                  <p className="error" role="alert">
                    {error}
                  </p>
                ) : null}
                <button type="submit" className="btn primary" disabled={busy}>
                  {busy ? "Signing in…" : "Log in to workspace"}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void handleDevSignIn()}
                >
                  Continue with local dev account
                </button>
              </form>
            ) : (
              <form className="auth-form" onSubmit={handleSignup}>
                <label className="auth-field">
                  <span>Full name</span>
                  <input
                    type="text"
                    placeholder="Your name"
                    required
                    value={displayName}
                    onChange={(ev) => setDisplayName(ev.target.value)}
                  />
                </label>
                <label className="auth-field">
                  <span>Email (for local notes)</span>
                  <input
                    type="email"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(ev) => setEmail(ev.target.value)}
                  />
                </label>
                {error ? (
                  <p className="error" role="alert">
                    {error}
                  </p>
                ) : null}
                {notice ? <div className="callout">{notice}</div> : null}
                <button type="submit" className="btn primary" disabled={busy}>
                  Request workspace key
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void handleDevSignIn()}
                >
                  Continue with local dev account
                </button>
              </form>
            )}
          </section>
        </div>
      </main>
    </>
  );
}
