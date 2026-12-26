import type { ApiResponse, Principal, ProgressEvent, RequestRecord } from "./types";

const KEY_STORE = "orch.apiKey";

export function storedKeyGet(): string | null {
  try {
    return sessionStorage.getItem(KEY_STORE);
  } catch {
    return null;
  }
}

export function storedKeySet(value: string | null): void {
  try {
    if (value) sessionStorage.setItem(KEY_STORE, value);
    else sessionStorage.removeItem(KEY_STORE);
  } catch {
    // Ignore private mode storage errors.
  }
}

export function newIdempotencyKey(): string {
  if (typeof window !== "undefined" && window.crypto && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

// Keys of LLM providers, recognised by their published prefixes. They are never sent anywhere:
// the server holds its own provider key; users sign in with their orchestrator key.
const PROVIDER_KEYS: [RegExp, string][] = [
  [/^gsk_/, "Groq"],
  [/^sk-ant-/, "Anthropic"],
  [/^AIza/, "Google Gemini"],
  [/^tvly-/, "Tavily"],
  [/^sk-(proj-)?[A-Za-z0-9_-]{20,}$/, "OpenAI"],
];

// Orchestrator keys are secrets.token_urlsafe(32): exactly 43 URL-safe characters.
const ORCHESTRATOR_KEY = /^[A-Za-z0-9_-]{43}$/;

export function providerOf(key: string): string | null {
  if (ORCHESTRATOR_KEY.test(key)) return null;
  for (const [pattern, name] of PROVIDER_KEYS) {
    if (pattern.test(key)) return name;
  }
  return null;
}

export async function fetchDevSessionKey(): Promise<string | null> {
  try {
    const res = await fetch("/auth/dev-session");
    if (!res.ok) return null;
    const data = (await res.json()) as { api_key?: string };
    return data.api_key ?? null;
  } catch {
    return null;
  }
}

export async function verifyKey(key: string): Promise<Principal | null> {
  try {
    const res = await fetch("/me", { headers: { Authorization: `Bearer ${key}` } });
    if (!res.ok) return null;
    return (await res.json()) as Principal;
  } catch {
    return null;
  }
}

export async function apiFetch<T = unknown>(
  key: string,
  method: string,
  path: string,
  options: {
    body?: unknown;
    raw?: BodyInit;
    headers?: Record<string, string>;
    onUnauthorized?: () => void;
  } = {}
): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    ...(options.headers ?? {}),
  };
  const init: RequestInit = { method, headers };
  if (options.raw !== undefined) {
    init.body = options.raw;
  } else if (options.body !== undefined) {
    init.body = JSON.stringify(options.body);
    headers["Content-Type"] = "application/json";
  }

  const res = await fetch(path, init);
  let data: T | null = null;
  try {
    data = (await res.json()) as T;
  } catch {
    // Empty or non-JSON body.
  }
  if (res.status === 401) {
    options.onUnauthorized?.();
    throw new Error("unauthorized");
  }
  return { ok: res.ok, status: res.status, data };
}

export async function streamRequest(
  key: string,
  body: Record<string, unknown>,
  headers: Record<string, string>,
  onProgress: (msg: ProgressEvent) => void,
  onUnauthorized: () => void,
  path = "/requests"
): Promise<ApiResponse<RequestRecord>> {
  let res: Response;
  try {
    res = await fetch(`${path}/stream`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    });
  } catch {
    return apiFetch<RequestRecord>(key, "POST", path, { body, headers, onUnauthorized });
  }

  if (res.status === 401) {
    onUnauthorized();
    throw new Error("unauthorized");
  }

  const contentType = res.headers.get("content-type") || "";
  if (!res.ok || !res.body || !contentType.startsWith("text/event-stream")) {
    let data: RequestRecord | null = null;
    try {
      data = (await res.json()) as RequestRecord;
    } catch {
      // Not JSON.
    }
    return { ok: res.ok, status: res.status, data };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let requestId: string | null = null;

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut: number;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      let event = "message";
      let data = "";
      for (const line of frame.split("\n")) {
        if (line.startsWith("event: ")) event = line.slice(7);
        else if (line.startsWith("data: ")) data += line.slice(6);
      }
      if (!data) continue;
      const payload = JSON.parse(data) as Record<string, unknown>;
      if (event === "accepted") {
        requestId = typeof payload.request_id === "string" ? payload.request_id : null;
      } else if (event === "progress") {
        onProgress(payload as unknown as ProgressEvent);
      } else if (event === "record") {
        const status = Number(payload.status ?? 200);
        return { ok: status < 400, status, data: payload.record as RequestRecord };
      } else if (event === "error") {
        const status = Number(payload.status ?? 500);
        return { ok: false, status, data: { error: payload.error } as unknown as RequestRecord };
      }
    }
  }

  if (requestId) {
    return apiFetch<RequestRecord>(key, "GET", `/requests/${encodeURIComponent(requestId)}`, {
      onUnauthorized,
    });
  }
  throw new Error("stream ended");
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below.
  }
  const area = document.createElement("textarea");
  area.className = "sr";
  area.setAttribute("aria-hidden", "true");
  area.value = text;
  document.body.append(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}
