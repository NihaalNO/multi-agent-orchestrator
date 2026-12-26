"use client";

import { useCallback, useEffect, useState } from "react";
import { AGENT_BY_ID, loadPocketFromSession, savePocketToSession } from "@/lib/agents";
import { fetchDevSessionKey, storedKeyGet, storedKeySet, verifyKey } from "@/lib/api";
import type { Principal } from "@/lib/types";
import { AgentPocketView } from "@/components/AgentPocketView";
import { SignInView } from "@/components/SignInView";
import { TopBar } from "@/components/TopBar";

export default function PocketsPage() {
  const [booting, setBooting] = useState(true);
  const [me, setMe] = useState<Principal | null>(null);
  const [pocket, setPocket] = useState<string[]>([]);

  const finishSignIn = useCallback(async (key: string): Promise<boolean> => {
    const principal = await verifyKey(key);
    if (!principal) return false;
    setMe(principal);
    storedKeySet(key);
    setPocket(loadPocketFromSession());
    return true;
  }, []);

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
      if (active) setBooting(false);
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
      return next;
    });
  }

  function clearPocket() {
    setPocket([]);
    savePocketToSession([]);
  }

  function signOut() {
    setMe(null);
    setPocket([]);
    savePocketToSession([]);
    storedKeySet(null);
  }

  return (
    <>
      <TopBar active="pockets" pocketCount={pocket.length} me={me} onSignOut={signOut} />
      {booting ? (
        <main className="boot">Loading Agent Pocket…</main>
      ) : !me ? (
        <SignInView onSignIn={finishSignIn} />
      ) : (
        <main className="page-scroll">
          <AgentPocketView
            pocket={pocket}
            notice={null}
            onToggle={toggleAgent}
            onClear={clearPocket}
            onStart={() => {
              window.location.href = "/workflows?tab=whiteboard";
            }}
            onBack={() => {
              window.location.href = "/ui";
            }}
          />
        </main>
      )}
    </>
  );
}
