"use client";

import { Check, ChevronDown, Download, Minus } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { ExplorationRun, SourceReport, Topic } from "@a11yforge/shared";
import { download } from "../../lib/download";
import { fixListNameOf, fixListOf } from "../../lib/fix-list";
import { checksOf, limitsOf, pageNameOf, placesOf, TOPIC_NAMES, type Problem } from "../../lib/problems";
import { CodePanel } from "./code-panel";
import { CopyButton } from "./copy-button";
import { FixDetails } from "./fix-details";
import { FixStatus } from "./fix-status";
import type { KnownSource } from "./use-source";

function ProblemItem({ run, problem, report, open, onToggle }: { run: ExplorationRun; problem: Problem; report: SourceReport | null; open: boolean; onToggle: () => void }): React.JSX.Element {
  const id = `problem-${problem.id}`;
  return <li id={id} className="problem" data-open={open}>
    <div className="problem-head">
      <h3><button type="button" aria-expanded={open} aria-controls={`${id}-details`} onClick={onToggle}><span className="problem-number" aria-hidden="true">{problem.number}</span>{problem.title}</button></h3>
      <FixStatus problem={problem} />
      <ChevronDown aria-hidden="true" />
      <p className="problem-meta">{placesOf(problem)}</p>
    </div>
    <div id={`${id}-details`} className="problem-details" hidden={!open}>{open && <FixDetails run={run} problem={problem} report={report} heading="h4" />}</div>
  </li>;
}

/** Every problem with its fix, what was checked, and what was not. */
export function Report({ run, problems, known }: { run: ExplorationRun; problems: Problem[]; known: KnownSource }): React.JSX.Element {
  const report = known.source?.report ?? null;
  const [topic, setTopic] = useState<Topic | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(problems.slice(0, 1).map(({ id }) => id)));
  const section = useRef<HTMLElement>(null);
  const topics = [...new Set(problems.flatMap((problem) => problem.topic ?? []))];
  const shown = problems.filter((problem) => topic === null || problem.topic === topic);
  const [required, advice] = [shown.filter(({ goodPractice }) => !goodPractice), shown.filter(({ goodPractice }) => goodPractice)];
  const [checks, limits] = [checksOf(run), limitsOf(run)];
  const pageCount = run.pagesVisited.length;

  // A link to one problem opens it.
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1)).replace(/^problem-/, "");
    if (!problems.some((problem) => problem.id === id)) return;
    setOpen((known) => new Set(known).add(id));
    const frame = requestAnimationFrame(() => document.getElementById(`problem-${id}`)?.scrollIntoView());
    return () => cancelAnimationFrame(frame);
  }, [problems]);

  const toggle = (id: string): void => setOpen((known) => {
    const next = new Set(known);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const listOf = (items: Problem[]): React.JSX.Element => <ol className="problems">{items.map((problem) => <ProblemItem key={problem.id} run={run} problem={problem} report={report} open={open.has(problem.id)} onToggle={() => toggle(problem.id)} />)}</ol>;

  return <section ref={section} id="fixes" className="report" aria-labelledby="fixes-title">
    {problems.length > 0 && <>
      <header className="report-head">
        <div>
          <h2 id="fixes-title">What to fix</h2>
          <p>Work through these one by one, or hand the whole list to a developer or a coding assistant.</p>
        </div>
        <div className="report-actions">
          <CopyButton className="solid-button" text={() => fixListOf(run, problems, report)} label="Copy the whole list" />
          <button type="button" className="quiet-button" onClick={() => download(fixListNameOf(run), fixListOf(run, problems, report), "text/markdown")}><Download aria-hidden="true" />Download it</button>
        </div>
      </header>
      <CodePanel run={run} {...known} />
      {topics.length > 1 && <div className="report-topics" role="group" aria-label="Show only">
        <button type="button" aria-pressed={topic === null} onClick={() => setTopic(null)}>Everything <span>{problems.length}</span></button>
        {topics.map((name) => <button key={name} type="button" aria-pressed={topic === name} onClick={() => setTopic(name)}>{TOPIC_NAMES[name]} <span>{problems.filter((problem) => problem.topic === name).length}</span></button>)}
      </div>}
      {required.length > 0 && listOf(required)}
      {advice.length > 0 && <>
        <h2 className="report-sub">Could be better</h2>
        <p>WCAG does not require these, but they help people who use a screen reader or a keyboard.</p>
        {listOf(advice)}
      </>}
    </>}
    <div className="report-checks">
      {checks.length > 0 && <div>
        <h2 id={problems.length > 0 ? undefined : "fixes-title"}>What went well</h2>
        <ul>{checks.map(({ text, passed, pages }) => <li key={text}>{passed ? <Check aria-hidden="true" /> : <Minus aria-hidden="true" />}<span>{text}{pageCount > 1 && pages.length < pageCount && <small> {pages.map(pageNameOf).join(", ")}</small>}</span></li>)}</ul>
      </div>}
      <div>
        <h2 id={problems.length > 0 || checks.length > 0 ? undefined : "fixes-title"}>What this cannot tell you</h2>
        <ul>
          {limits.map(({ text, pages }) => <li key={text}><Minus aria-hidden="true" /><span>{text}{pages.length > 0 && <small> {pages.map(pageNameOf).join(", ")}</small>}</span></li>)}
          <li><Minus aria-hidden="true" /><span>Only {pageCount === 1 ? "1 page was" : `${pageCount} pages were`} opened, signed out{pageCount > 1 && <small> {run.pagesVisited.map(pageNameOf).join(", ")}</small>}</span></li>
          <li><Minus aria-hidden="true" /><span>Checks like these find many problems, but not all. Whether the words make sense and tasks can be finished, only people can tell.</span></li>
        </ul>
      </div>
    </div>
    <p className="report-next"><Link className="solid-button" href="/#check-site">Check another website</Link></p>
  </section>;
}
