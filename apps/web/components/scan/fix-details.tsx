"use client";

import { Check } from "lucide-react";
import { useMemo, useState } from "react";
import { criterionOf, type ExplorationRun, type SourceReport } from "@a11yforge/shared";
import { explorationShotSrc } from "../../lib/api";
import { noteOf, pageNameOf, type Change, type Problem } from "../../lib/problems";
import { CodeChange } from "./code-block";
import { CopyButton } from "./copy-button";
import { Heard } from "./heard";
import { InTheCode } from "./in-the-code";
import { Places, placesIn } from "./places";

const FIRST_CHANGES = 3;

function ChangeItem({ change, isStyle, showPages }: { change: Change; isStyle: boolean; showPages: boolean }): React.JSX.Element {
  const note = noteOf(change);
  return <li className="change">
    {(!isStyle || showPages) && <p className="change-where">{!isStyle && <code>{change.selector}</code>}{showPages && <> on {change.pages.map(pageNameOf).join(", ")}</>}</p>}
    <CodeChange before={change.before} after={change.after} copyLabel={isStyle ? "Copy rule" : "Copy tag"} />
    {note !== null && <p className="change-note" data-check={note.check}>{note.text}</p>}
    {change.heard !== null && <Heard heard={change.heard} />}
  </li>;
}

/** Why it is a problem, where it is, what to change and how that was tested. */
export function FixDetails({ run, problem, report, heading: Heading, showPlaces = true }: { run: ExplorationRun; problem: Problem; report: SourceReport | null; heading: "h3" | "h4"; showPlaces?: boolean }): React.JSX.Element {
  const { fix, findings } = problem;
  const [all, setAll] = useState(false);
  const places = useMemo(() => (showPlaces ? placesIn(run, findings) : []), [run, findings, showPlaces]);
  const pictures = findings.flatMap(({ fix: own }) => own?.images ?? []).slice(0, 1);
  const changes = fix === null ? [] : all ? fix.changes : fix.changes.slice(0, FIRST_CHANGES);
  const first = findings[0];
  const isStyle = fix?.language === "css" && fix.code !== "";
  return <div className="fix" data-places={places.length > 0}>
    <div className="fix-why">
      <Heading>Why it matters</Heading>
      <p>{problem.why}</p>
    </div>
    <Places places={places} affected={problem.affected} />
    <div className="fix-main">
      <Heading>What to do</Heading>
      <p className="fix-summary">{fix?.summary ?? problem.advice}</p>
      {fix !== null && fix.byOthers && problem.status !== "fixed" && <p>{problem.advice}</p>}
      {fix?.causes.map((cause) => <p key={cause} className="fix-cause">{cause}</p>)}
      {changes.length > 0 && <ol className="changes">{changes.map((change) => <ChangeItem key={`${change.selector}\n${change.after}`} change={change} isStyle={isStyle} showPages={problem.pages.length > 1 && change.pages.length < problem.pages.length} />)}</ol>}
      {fix !== null && fix.changes.length > FIRST_CHANGES && <button type="button" className="quiet-button" aria-expanded={all} onClick={() => setAll((value) => !value)}>{all ? "Show fewer changes" : `Show ${fix.changes.length - FIRST_CHANGES} more ${fix.changes.length - FIRST_CHANGES === 1 ? "change" : "changes"}`}</button>}
      {fix !== null && isStyle && fix.changes.length > 1 && <CopyButton text={fix.code} label="Copy all the styles" />}
      {fix !== null && fix.language === "js" && fix.code !== "" && (problem.sameScriptAs !== null
        ? <p>The script in number {problem.sameScriptAs} solves this too. It is only needed once.</p>
        : <>
          <p>Add this script to the page, or change your own code so that it does the same:</p>
          <div className="code-block"><pre tabIndex={0} role="group" aria-label="The script" className="code-long"><code>{fix.code}</code></pre><CopyButton text={fix.code} label="Copy script" /></div>
        </>)}
      <InTheCode report={report} problem={problem} heading={Heading} />
      {pictures.map(({ before, after }) => <div key={before} className="pictures">
        <figure><img src={explorationShotSrc(run.runId, before)} alt="The affected part of the page as it is now" loading="lazy" /><figcaption>Now</figcaption></figure>
        <figure><img src={explorationShotSrc(run.runId, after)} alt="The same part with the fix" loading="lazy" /><figcaption>With the fix</figcaption></figure>
      </div>)}
      {fix !== null && <>
        <Heading>How this was tested</Heading>
        <ul className="fix-proof">{fix.proof.map((line) => <li key={line}><Check aria-hidden="true" />{line}</li>)}</ul>
      </>}
      <details className="fix-tech">
        <summary>Technical details</summary>
        <dl>
          {problem.kind !== "" && <div><dt>Check</dt><dd>{first?.category === "automated-finding" && first.standardReferences[0] !== undefined ? <a href={first.standardReferences[0]} target="_blank" rel="noreferrer">axe-core: {problem.kind}</a> : problem.kind}</dd></div>}
          <div><dt>WCAG</dt><dd>{problem.wcag.length === 0 ? "Not required, but good practice" : <ul>{problem.wcag.map((number) => {
            const criterion = criterionOf(number);
            return <li key={number}>{criterion === null ? number : <a href={criterion.url} target="_blank" rel="noreferrer">{number} {criterion.name}</a>}</li>;
          })}</ul>}</dd></div>
          {first !== undefined && first.howReproduced.length > 0 && <div><dt>How to see it yourself</dt><dd><ol>{first.howReproduced.map((step) => <li key={step}>{step}</li>)}</ol></dd></div>}
        </dl>
      </details>
    </div>
  </div>;
}
