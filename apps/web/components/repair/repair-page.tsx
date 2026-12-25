"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { RepairSummary } from "@a11yforge/shared";
import { fetchRepairs, repairPictureSrc } from "../../lib/api";
import { timeOf } from "../../lib/dates";
import { resultOf } from "../../lib/repair";
import { repairTourModel } from "../../lib/tour-model";
import { SiteCheck } from "../site-check";
import { SpatialTour } from "../spatial-tour/spatial-tour";
import { NewRepair } from "./new-repair";
import { RepairRecordView } from "./record";
import { useRepair } from "./use-repair";

const ENDED: Record<RepairSummary["state"], string> = { RUNNING: "running now", ACCEPTED: "solved", REJECTED: "not solved", FAILED: "broke off" };

/** Other repairs, where there are any. */
function Choice({ id, state, onChoose }: { id: string; state: RepairSummary["state"]; onChoose: (id: string) => void }): React.JSX.Element | null {
  const [runs, setRuns] = useState<RepairSummary[]>([]);
  useEffect(() => { let live = true; void fetchRepairs().then((found) => { if (live) setRuns(found); }).catch(() => undefined); return () => { live = false; }; }, [id, state]);
  if (runs.length < 2) return null;
  return <p className="repair-choice"><label htmlFor="repair-choice">Show the repair of</label> <select id="repair-choice" value={id} onChange={(event) => onChoose(event.target.value)}>{runs.map((run) => <option key={run.id} value={run.id}>{timeOf(run.startedAt)}, {ENDED[run.state]}</option>)}</select></p>;
}

/** One AI repair of the practice shop: the recorded one, or one that was made here. */
export function RepairPage(): React.JSX.Element {
  const router = useRouter();
  const asked = useSearchParams().get("run") ?? "demo";
  const { record, trouble } = useRepair(asked);
  /** Someone who watched it happen stays where they are when it ends. */
  const [watched, setWatched] = useState<string | null>(null);
  const model = useMemo(() => (record === null ? null : repairTourModel(record, (file) => repairPictureSrc(record.id, file))), [record]);
  const running = record?.state === "RUNNING";
  useEffect(() => { if (running) setWatched(asked); }, [running, asked]);
  const show = (id: string): void => { router.push(`/console?run=${encodeURIComponent(id)}`); };
  /** The button that started it is gone by then, so the keyboard goes on from the heading. */
  const heading = useRef<HTMLHeadingElement>(null);
  const [started, setStarted] = useState<string | null>(null);
  useEffect(() => { if (watched !== null && watched === started) heading.current?.focus({ preventScroll: true }); }, [watched, started]);

  if (record === null || model === null) {
    return <main className="notice">
      <h1>{trouble === "missing" ? "There is no such repair." : trouble === "unreachable" ? "The server does not answer." : "AI repair"}</h1>
      {trouble === "missing" ? <p>It may have been deleted, or the address may be incomplete. <Link href="/console">Show the recorded repair</Link></p>
        : <p role="status">{trouble === "unreachable" ? "This page keeps trying." : "Loading the record…"}</p>}
    </main>;
  }
  const result = resultOf(record);
  return <main>
    {watched === asked
      ? <header className="live repair-live">
        <h1 ref={heading} tabIndex={-1}>{running ? "The model repairs the shop." : result.title}</h1>
        <p role="status">{running ? "This happens right now. Each step appears below as soon as it is done." : result.text}</p>
        {trouble === "unreachable" && <p className="live-trouble" role="alert">The connection was lost. Trying again…</p>}
        {!running && <button type="button" className="quiet-button" onClick={() => { setWatched(null); window.scrollTo(0, 0); }}>Walk through it in 3D</button>}
      </header>
      : <SpatialTour id="repair" model={model} list={{ href: "#record", label: "See the whole record" }} />}
    <RepairRecordView record={record}>
      <Choice id={record.id} state={record.state} onChoose={show} />
      {!running && <NewRepair onStarted={(id) => { setStarted(id); show(id); }} />}
    </RepairRecordView>
    {!running && <SiteCheck title="Now look at your own website." text="Enter any public address. Checking it usually takes less than a minute, and no AI model is involved." />}
  </main>;
}
