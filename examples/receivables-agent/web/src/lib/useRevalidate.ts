import { useEffect, useRef } from "react";
import { atServerTime, serverClock } from "./due.ts";

/** 창으로 돌아오거나 기한이 되면 다시 읽게 한다. */
export function useRevalidate(revalidate: () => void, dueMs: number | null, session: { now: string; receivedAt: number }): void {
  const latest = useRef(revalidate);
  const { now, receivedAt } = session;

  useEffect(() => {
    latest.current = revalidate;
  });
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === "visible") latest.current();
    };
    addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, []);
  useEffect(() => {
    if (dueMs === null) return;
    return atServerTime(dueMs, serverClock({ now, receivedAt }), () => latest.current());
  }, [dueMs, now, receivedAt]);
}
