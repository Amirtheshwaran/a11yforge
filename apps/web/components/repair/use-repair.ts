"use client";

import { useEffect, useState } from "react";
import type { RepairRecord } from "@a11yforge/shared";
import { ApiError, fetchRepair } from "../../lib/api";

export interface FollowedRepair {
  record: RepairRecord | null;
  trouble: "missing" | "unreachable" | null;
}

const NOTHING: FollowedRepair = { record: null, trouble: null };

/** The record of a repair. While it is being written, it is read again every second. */
export function useRepair(id: string): FollowedRepair {
  const [known, setKnown] = useState(NOTHING);
  useEffect(() => {
    let live = true;
    let timer = 0;
    setKnown(NOTHING);
    const ask = async (): Promise<void> => {
      let wait = 1000;
      try {
        const record = await fetchRepair(id);
        if (!live) return;
        setKnown({ record, trouble: null });
        if (record.state !== "RUNNING") return;
      } catch (error) {
        if (!live) return;
        const trouble = error instanceof ApiError && error.status === 404 ? "missing" : "unreachable";
        setKnown(({ record }) => ({ record, trouble }));
        if (trouble === "missing") return;
        wait = 3000;
      }
      timer = window.setTimeout(() => void ask(), wait);
    };
    void ask();
    return () => { live = false; window.clearTimeout(timer); };
  }, [id]);
  return known;
}
