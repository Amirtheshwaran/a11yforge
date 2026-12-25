"use client";

import { Check } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { ExplorationRun } from "@a11yforge/shared";
import { explorationShotSrc, fetchExploration } from "../lib/api";
import { dateOf } from "../lib/dates";
import { problemsOf, showcasesOf } from "../lib/problems";
import { CodeChange } from "./scan/code-block";
import { Heard } from "./scan/heard";

/** Two problems of the check that ships with the app, read from that check. Without it, there is nothing here. */
export function ExampleFix(): React.JSX.Element | null {
  const [run, setRun] = useState<ExplorationRun | null>(null);
  useEffect(() => {
    let live = true;
    fetchExploration("example").then((scan) => { if (live && "target" in scan) setRun(scan); }, () => undefined);
    return () => { live = false; };
  }, []);
  const problems = useMemo(() => (run === null ? [] : problemsOf(run)), [run]);
  const shown = showcasesOf(problems);
  if (run === null || shown.length === 0) return null;
  return <section className="home-example" aria-labelledby="home-example-title">
    <header>
      <h2 id="home-example-title">This is what a tested fix looks like.</h2>
      <p>These are real ones, from the check of our practice shop on {dateOf(run.startedAt)}. The shop is broken on purpose.</p>
    </header>
    {shown.map(({ problem, changes, heard, pictures }) => <article key={problem.id}>
      <div>
        <h3>{problem.title}</h3>
        <p>{problem.why}</p>
      </div>
      <div className="home-example-proof">
        {heard !== null && <Heard heard={heard} />}
        {pictures !== null && <>
          <figure><img src={explorationShotSrc(run.runId, pictures.before)} alt="The affected part of the page as it is now" /><figcaption>Now</figcaption></figure>
          <figure><img src={explorationShotSrc(run.runId, pictures.after)} alt="The same part with the fix" /><figcaption>With the fix</figcaption></figure>
        </>}
      </div>
      <div>
        <h4>{problem.fix?.summary}</h4>
        {changes.map(({ selector, before, after }) => <CodeChange key={selector} before={before} after={after} />)}
        <h4>How this was tested</h4>
        <ul className="fix-proof">{problem.fix?.proof.map((line) => <li key={line}><Check aria-hidden="true" />{line}</li>)}</ul>
      </div>
    </article>)}
    <p><Link className="quiet-button" href="/explore/example#fixes">See all {problems.length} problems of this check</Link></p>
  </section>;
}
