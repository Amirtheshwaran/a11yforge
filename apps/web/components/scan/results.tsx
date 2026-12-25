"use client";

import { useEffect, useMemo, useState } from "react";
import type { ExplorationRun } from "@a11yforge/shared";
import { explorationShotSrc } from "../../lib/api";
import { problemsOf, type Problem } from "../../lib/problems";
import { liveTourModel } from "../../lib/tour-model";
import { SpatialTour } from "../spatial-tour/spatial-tour";
import { FixSheet } from "./fix-sheet";
import { Report } from "./report";
import { useSource } from "./use-source";

/** A finished scan: a walk through the problems on the page itself, and below it the list to work from. */
export function Results({ run, justFinished }: { run: ExplorationRun; justFinished: boolean }): React.JSX.Element {
  const problems = useMemo(() => problemsOf(run), [run]);
  const model = useMemo(() => liveTourModel(run, problems, (name) => explorationShotSrc(run.runId, name)), [run, problems]);
  const known = useSource(run.runId);
  const report = known.source?.report ?? null;
  const [shown, setShown] = useState<Problem | null>(null);
  const label = problems.some(({ fix }) => fix !== null) ? "See all fixes" : problems.length > 0 ? "See the whole list" : "See what was checked";

  // The waiting screen is gone, so the reader's place is too. The result is what they waited for.
  useEffect(() => {
    if (justFinished) document.getElementById("result-title")?.focus({ preventScroll: true });
  }, [justFinished]);

  return <main>
    <SpatialTour id="result" model={model} onShowFix={setShown} list={{ href: "#fixes", label }} />
    <Report run={run} problems={problems} known={known} />
    <FixSheet run={run} problem={shown} report={report} onClose={() => setShown(null)} />
  </main>;
}
