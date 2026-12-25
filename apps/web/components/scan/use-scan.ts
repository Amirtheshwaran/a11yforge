"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, fetchExploration, subscribeExplorationEvents, type ExplorationEvent, type ExplorationRun, type UnfinishedScan } from "../../lib/api";
import { addEvent } from "../../lib/live-scan";

export interface FollowedScan {
  scan: ExplorationRun | UnfinishedScan | null;
  /** What happened so far. Empty for a scan that had already ended. */
  events: ExplorationEvent[];
  trouble: "missing" | "unreachable" | null;
  /** Asks for the state right away. */
  refresh: () => void;
}

/** Loads a scan. While it runs, its steps arrive as they happen. */
export function useScan(runId: string): FollowedScan {
  const [scan, setScan] = useState<FollowedScan["scan"]>(null);
  const [events, setEvents] = useState<ExplorationEvent[]>([]);
  const [trouble, setTrouble] = useState<FollowedScan["trouble"]>(null);
  const refresh = useRef<() => void>(() => undefined);

  useEffect(() => {
    let live = true;
    let timer = 0;
    let failures = 0;
    let unfollow: (() => void) | null = null;

    const stop = (): void => {
      live = false;
      window.clearTimeout(timer);
      unfollow?.();
    };
    const ask = async (): Promise<void> => {
      window.clearTimeout(timer);
      try {
        const found = await fetchExploration(runId);
        if (!live) return;
        failures = 0;
        setTrouble(null);
        setScan(found);
        if (found.state !== "RUNNING") return stop();
        unfollow ??= subscribeExplorationEvents(runId, (event) => { if (live) setEvents((known) => addEvent(known, event)); }, () => { if (live) void ask(); });
      } catch (error) {
        if (!live) return;
        if (error instanceof ApiError && error.status === 404) {
          setTrouble("missing");
          return stop();
        }
        failures += 1;
        if (failures > 2) setTrouble("unreachable");
      }
      timer = window.setTimeout(() => void ask(), 2500);
    };

    refresh.current = () => { if (live) void ask(); };
    void ask();
    return stop;
  }, [runId]);

  return { scan, events, trouble, refresh: useCallback(() => refresh.current(), []) };
}
