"use client";

import { Check } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { criterionOf, type ExplorationRun } from "@a11yforge/shared";
import { explorationShotSrc } from "../../lib/api";
import { diffOf, type CodePart } from "../../lib/code-diff";
import { noteOf, pageNameOf, type Change, type Problem } from "../../lib/problems";
import { STATIC_DEMO } from "../../lib/site";
import { CopyButton } from "./copy-button";
import { Heard } from "./heard";
import { Places, placesIn } from "./places";

const FIRST_CHANGES = 3;

function Code({ sign, parts }: { sign: "before" | "after"; parts: CodePart[] }): React.JSX.Element | null {
  if (parts.length === 0) return null;
  const Tag = sign === "before" ? "del" : "ins";
  return <Tag className="code-line"><span className="sr-only">{sign === "before" ? "Now: " : "Change it to: "}</span><code>
    {parts.map(({ text, kind }, index) => (kind === "changed" ? <mark key={index}>{text}</mark> : kind === "cut" ? <span key={index} className="code-cut" title="Unchanged code left out here">{text}</span> : text))}
  </code></Tag>;
}

function ChangeItem({ change, isStyle, showPages }: { change: Change; isStyle: boolean; showPages: boolean }): React.JSX.Element {
  const { before, after } = diffOf(change.before, change.after);
  const note = noteOf(change);
  return <li className="change">
    {(!isStyle || showPages) && <p className="change-where">{!isStyle && <code>{change.selector}</code>}{showPages && <> on {change.pages.map(pageNameOf).join(", ")}</>}</p>}
    <div className="code-block">
      <pre tabIndex={0} aria-label="The change"><Code sign="before" parts={before} /><Code sign="after" parts={after} /></pre>
      <CopyButton text={change.after} label={isStyle ? "Copy rule" : "Copy tag"} />
    </div>
    {note !== null && <p className="change-note" data-check={note.check}>{note.text}</p>}
    {change.heard !== null && <Heard heard={change.heard} />}
  </li>;
}

/** Why it is a problem, where it is, what to change and how that was tested. */
export function FixDetails({ run, problem, heading: Heading, showPlaces = true }: { run: ExplorationRun; problem: Problem; heading: "h3" | "h4"; showPlaces?: boolean }): React.JSX.Element {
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
    <Places places={places} />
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
          <div className="code-block"><pre tabIndex={0} aria-label="The script" className="code-long"><code>{fix.code}</code></pre><CopyButton text={fix.code} label="Copy script" /></div>
        </>)}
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
        {!STATIC_DEMO && first !== undefined && <p><Link href={`/connect?run=${encodeURIComponent(run.runId)}&finding=${encodeURIComponent(first.findingId)}`}>Look for this place in your source code</Link></p>}
      </details>
    </div>
  </div>;
}
