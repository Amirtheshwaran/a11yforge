"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { SourceState } from "@a11yforge/shared";
import { fetchSource, readSource } from "../../lib/api";

export interface KnownSource {
  /** Null until the server has said what it knows. */
  source: SourceState | null;
  /** Starts reading a repository. Fails with a message for the visitor. */
  read: (address: string) => Promise<void>;
}

/** What is known about the code of a scanned site. The server keeps it with the scan. */
export function useSource(runId: string): KnownSource {
  const [source, setSource] = useState<SourceState | null>(null);
  const ask = useRef<() => void>(() => undefined);

  useEffect(() => {
    let live = true;
    let timer = 0;
    const next = async (): Promise<void> => {
      window.clearTimeout(timer);
      const found = await fetchSource(runId).catch(() => null);
      if (!live) return;
      if (found !== null) setSource(found);
      if (found === null || found.state === "READING") timer = window.setTimeout(() => void next(), found === null ? 5000 : 800);
    };
    ask.current = () => void next();
    void next();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [runId]);

  const read = useCallback(async (address: string): Promise<void> => {
    await readSource(runId, address);
    setSource({ state: "READING", repository: address, error: null, report: null });
    ask.current();
  }, [runId]);
  return { source, read };
}
