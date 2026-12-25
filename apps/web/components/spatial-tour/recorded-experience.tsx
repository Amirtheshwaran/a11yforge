"use client";

import { useEffect, useMemo, useState } from "react";
import type { RunViewModel } from "@a11yforge/shared";
import { artifactSrc, fetchArtifactText, fetchRun } from "../../lib/api";
import { recordedTourModel, type RecordedSpatialReplay } from "../../lib/tour-model";
import { parseRecordedSpatialReplay } from "../../lib/recorded-spatial-replay";
import { BASE_PATH } from "../../lib/site";
import { SpatialTour } from "./spatial-tour";

const underBasePath = (capture: RecordedSpatialReplay["before"]): RecordedSpatialReplay["before"] => ({ ...capture, imageUrl: `${BASE_PATH}${capture.imageUrl}` });

export function RecordedExperience(): React.JSX.Element {
  const [data, setData] = useState<{ run: RunViewModel; diffs: Record<number, string>; replay: RecordedSpatialReplay | null } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void fetchRun("demo").then(async (run) => {
      const [entries, candidateReplay] = await Promise.all([
        Promise.all(run.attempts.map(async (attempt) => [attempt.attempt, attempt.diffUrl === null ? "" : await fetchArtifactText(attempt.diffUrl).catch(() => "Recorded patch unavailable.")] as const)),
        fetch(`${BASE_PATH}/demo/spatial-replay/evidence.json`).then(async (response) => response.ok ? parseRecordedSpatialReplay(await response.json() as unknown) : null).catch(() => null),
      ]);
      let replay = candidateReplay;
      if (replay !== null) {
        const acceptedPatch = entries.at(-1)?.[1] ?? "";
        const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(acceptedPatch.replace(/\r\n/g, "\n")));
        const hex = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
        replay = hex === replay.patchSha256 ? { ...replay, before: underBasePath(replay.before), after: underBasePath(replay.after) } : null;
      }
      if (live) setData({ run, diffs: Object.fromEntries(entries), replay });
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, []);
  const model = useMemo(() => data === null ? null : recordedTourModel(data.run, artifactSrc, data.diffs, data.replay), [data]);
  if (model === null) return <section className="tour-awaiting"><h1>A recorded repair, from failure to proof.</h1><p role="status">{failed ? "The recording could not be loaded." : "Loading the recording…"}</p>{failed && <button type="button" className="solid-button" onClick={() => window.location.reload()}>Try again</button>}</section>;
  return <SpatialTour model={model} />;
}
