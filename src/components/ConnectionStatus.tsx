"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

function subscribe(callback: () => void): () => void {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

/**
 * Phase 11 (online-first release): tells the person when the browser loses its connection, so they
 * check the last save confirmed on screen before trying again, and when it comes back. Nothing is
 * queued or saved offline; every save still goes to the server, which refuses duplicates and stale
 * revisions. The server render assumes "online" and shows nothing.
 */
export function ConnectionStatus({ offline, restored }: { offline: string; restored: string }) {
  const online = useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
  const [wasOffline, setWasOffline] = useState(false);

  useEffect(() => {
    if (!online) {
      setWasOffline(true);
      return;
    }
    if (!wasOffline) return;
    const timer = window.setTimeout(() => setWasOffline(false), 8000);
    return () => window.clearTimeout(timer);
  }, [online, wasOffline]);

  if (!online) {
    return <p role="alert" className="notice bad connection-status" data-connection="offline">{offline}</p>;
  }
  if (wasOffline) {
    return <p role="status" className="notice ok connection-status" data-connection="restored">{restored}</p>;
  }
  return null;
}
