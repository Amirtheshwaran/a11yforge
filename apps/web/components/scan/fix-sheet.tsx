"use client";

import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { ExplorationRun, SourceReport } from "@a11yforge/shared";
import { placesOf, type Problem } from "../../lib/problems";
import { FixDetails } from "./fix-details";
import { FixStatus } from "./fix-status";

/** One problem's fix beside the 3D view, so that nobody loses their place in it. */
export function FixSheet({ run, problem, report, onClose }: { run: ExplorationRun; problem: Problem | null; report: SourceReport | null; onClose: () => void }): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (problem !== null) dialog.current?.showModal();
  }, [problem]);
  return <dialog ref={dialog} className="sheet" aria-labelledby="sheet-title" onClose={onClose} onClick={(event) => { if (event.target === dialog.current) dialog.current.close(); }}>
    {problem !== null && <div className="sheet-body">
      <header>
        <div>
          <h2 id="sheet-title">{problem.title}</h2>
          <p className="problem-meta">{placesOf(problem)}</p>
          <FixStatus problem={problem} />
        </div>
        <button type="button" className="sheet-close" aria-label="Close" onClick={() => dialog.current?.close()}><X aria-hidden="true" /></button>
      </header>
      <FixDetails run={run} problem={problem} report={report} heading="h3" showPlaces={false} />
    </div>}
  </dialog>;
}
