"use client";

import { useRouter } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";
import { authClient } from "../../auth/client";

/** Fetches the page's data again every 15 seconds. Typed text is kept. */
export function AutoRefresh() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) router.refresh(); }, 15_000);
    return () => clearInterval(timer);
  }, [router]);
  return null;
}

const never = () => () => {};
/** Shows a time in the reader's own time zone. */
export function LocalTime({ iso }: { iso: string }) {
  const text = useSyncExternalStore(never,
    () => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }),
    () => `${iso.slice(0, 16).replace("T", " ")} UTC`);
  return <time dateTime={iso}>{text}</time>;
}

// A full reload also drops the pages the browser has cached; the server then redirects to sign in.
export function SignOut() {
  return <button className="link" onClick={async () => { await authClient.signOut(); window.location.reload(); }}>Sign out</button>;
}
