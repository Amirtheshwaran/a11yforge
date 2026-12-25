"use client";

import { Download, LoaderCircle } from "lucide-react";
import { nameOfStep, type RepairRecord, type RepairTry, type Walk } from "@a11yforge/shared";
import { repairPictureSrc } from "../../lib/api";
import { timeOf } from "../../lib/dates";
import { download } from "../../lib/download";
import { toPercentBox } from "../../lib/overlay";
import { boxOf, changedFiles, CHECK_NAMES, isBeingChecked, QUESTIONS, quote, resultOf, roundOf, titleOfTry, type ChangedFile } from "../../lib/repair";
import { CheckList } from "./check-list";

const SIGNS = { same: "span", cut: "span", added: "ins", removed: "del" } as const;

function Lines({ kind, text }: ChangedFile["runs"][number]): React.JSX.Element {
  const Tag = SIGNS[kind];
  return <Tag className="change-run" data-kind={kind}>{kind === "cut" ? <span title="Unchanged code left out here">⋯</span> : text.split("\n").map((line, index) => <span key={index}>{line}{"\n"}</span>)}</Tag>;
}

/** The lines that a change is about, file by file. */
function ChangedCode({ diff }: { diff: string }): React.JSX.Element {
  return <>{changedFiles(diff).map(({ file, runs }) => <figure key={file} className="code-block change-file">
    <figcaption>{file}</figcaption>
    <pre tabIndex={0} role="group" aria-label={`The change to ${file}`}><code>{runs.map((run, index) => <Lines key={index} {...run} />)}</code></pre>
  </figure>)}</>;
}

/** Where focus went, as a list and on the picture. The numbers are the same in both. */
function WalkView({ id, walk }: { id: string; walk: Walk }): React.JSX.Element {
  const steps = roundOf(walk);
  const places = [...new Map(steps.map((step) => [step.selector, step])).values()];
  const numberOf = (selector: string): number => places.findIndex((step) => step.selector === selector) + 1;
  return <div className="walk" data-picture={walk.picture !== null}>
    <ol>{steps.map((step, index) => <li key={index} data-inside={step.inside}>
      <span className="walk-number">{numberOf(step.selector)}</span>
      <span>{step.key === null ? "The dialog opens, and focus is on" : `${step.key} moves it to`} <strong>{nameOfStep(step)}</strong>{!step.inside && ", outside the dialog"}</span>
    </li>)}</ol>
    {walk.picture !== null && <figure>
      <div className="walk-picture" style={{ aspectRatio: `${walk.picture.width} / ${walk.picture.height}` }}>
        <img src={repairPictureSrc(id, walk.picture.file)} alt="The shop after these key presses" loading="lazy" />
        {places.map((step) => {
          const box = boxOf(walk, step);
          if (box === null) return null;
          const { left, top, width, height } = toPercentBox(box);
          return <span key={step.selector} className="walk-mark" data-inside={step.inside} aria-hidden="true" style={{ left: `${left}%`, top: `${top}%`, width: `${width}%`, height: `${height}%` }}><b>{numberOf(step.selector)}</b></span>;
        })}
      </div>
    </figure>}
  </div>;
}

const Said = ({ text }: { text: string }): React.JSX.Element => <blockquote className="said">{quote(text)}</blockquote>;

function SaidList({ title, items }: { title: string; items: string[] }): React.JSX.Element | null {
  if (items.length === 0) return null;
  return <><h4>{title}</h4><ul className="said-list">{items.map((item) => <li key={item}>{quote(item)}</li>)}</ul></>;
}

function Try({ record, own, index }: { record: RepairRecord; own: RepairTry; index: number }): React.JSX.Element {
  return <li className="part">
    <h3>{titleOfTry(record, index)}</h3>
    <Said text={own.summary} />
    {own.refused !== null && <p className="change-note" data-check="true">{own.refused}</p>}
    {own.diff !== null && <><h4>The change</h4><ChangedCode diff={own.diff} /></>}
    {own.checks.length > 0 && <><h4>What the checks said</h4><CheckList checks={own.checks.map(({ id, result, detail }) => ({ label: CHECK_NAMES[id], result, detail }))} open={isBeingChecked(record, index)} /></>}
    {own.walk?.picture != null && <><h4>The same keys again</h4><WalkView id={record.id} walk={own.walk} /></>}
    <SaidList title="What the model itself is not sure about" items={own.risks} />
  </li>;
}

const secondsOf = (ms: number): string => (ms < 1000 ? "less than 1 s" : `${Math.round(ms / 1000)} s`);
const numberOf = (count: number | null): string => (count === null ? "not said" : count.toLocaleString("en-GB"));

function tookOf({ startedAt, finishedAt }: RepairRecord): string {
  if (finishedAt === null) return "";
  const seconds = Math.round((Date.parse(finishedAt) - Date.parse(startedAt)) / 1000);
  return ` It took ${seconds < 120 ? `${seconds} seconds` : `${Math.round(seconds / 60)} minutes`}.`;
}


/** Everything that was written down about a repair. What did not happen is not there. */
export function RepairRecordView({ record, children }: { record: RepairRecord; children?: React.ReactNode }): React.JSX.Element {
  const { id, startedAt, state, now, before, diagnosis, code, tries, review, calls, notes } = record;
  const running = state === "RUNNING";
  const patch = state === "ACCEPTED" ? tries.at(-1)?.diff ?? null : null;
  const result = resultOf(record);
  return <section id="record" className="report repair-record" aria-labelledby="record-title">
    <header className="report-head">
      <div>
        <h2 id="record-title">{running ? "What has happened so far" : "The whole record"}</h2>
        <p>Written down while the repair ran, on {timeOf(startedAt)}.{tookOf(record)} Words in quotes are the model’s own.</p>
      </div>
      {!running && <div className="report-actions">
        {patch !== null && <button type="button" className="solid-button" onClick={() => download("a11yforge-repair.patch", patch, "text/x-diff")}><Download aria-hidden="true" />Download the change</button>}
        <button type="button" className="quiet-button" onClick={() => download(`a11yforge-repair-${id}.json`, JSON.stringify(record, null, 2), "application/json")}><Download aria-hidden="true" />Download the record</button>
      </div>}
    </header>
    {children}
    <ol className="parts">
      {before !== null && <li className="part">
        <h3>The Tab key leaves the open dialog</h3>
        <p>The checkout dialog covers the page, so Tab should only move between the things in it. A browser opened the shop and pressed the keys:</p>
        <WalkView id={id} walk={before} />
      </li>}
      {diagnosis !== null && <li className="part">
        <h3>What the model makes of it</h3>
        <Said text={diagnosis.title} />
        <Said text={diagnosis.cause} />
        <h4>What it would do</h4>
        <Said text={diagnosis.strategy} />
        <p className="part-note">Asked how sure it is, it answered {Math.round(diagnosis.confidence * 100)}%. That is a guess of its own, not a measurement.</p>
        {code.length > 0 && <details className="fix-tech">
          <summary>The code that it was shown next</summary>
          {code.map(({ file, line, text }) => <figure key={file} className="code-block change-file"><figcaption>{file}{line > 1 && `, from line ${line}`}</figcaption><pre tabIndex={0} role="group" aria-label={`The code of ${file}`}><code>{text}</code></pre></figure>)}
        </details>}
      </li>}
      {tries.map((own, index) => <Try key={index} record={record} own={own} index={index} />)}
      {review !== null && <li className="part">
        <h3>{review.accepted ? "The model’s second opinion: it agrees" : "The model’s second opinion: it does not agree"}</h3>
        <p>It is only asked about a change that passed every check. It can turn that down, but it can never save one that failed.</p>
        <Said text={review.summary} />
        <SaidList title="What it would like to have seen" items={review.concerns} />
        <SaidList title="What could still go wrong" items={review.risks} />
      </li>}
      {running && <li className="part"><p className="code-reading" role="status"><LoaderCircle aria-hidden="true" />{now ?? "Starting"}</p></li>}
      {!running && state !== "ACCEPTED" && <li className="part"><h3>{result.title}</h3><p>{result.text}</p></li>}
    </ol>
    {calls.length > 0 && <div className="calls">
      <h3>What the model was asked</h3>
      <div className="calls-table" tabIndex={0} role="region" aria-label="What the model was asked">
        <table>
          <thead><tr><th scope="col">Question</th><th scope="col">Read</th><th scope="col">Wrote</th><th scope="col">Time</th></tr></thead>
          <tbody>{calls.map(({ purpose, inputTokens, outputTokens, ms }) => <tr key={purpose}><th scope="row">{QUESTIONS[purpose]}</th><td>{numberOf(inputTokens)}</td><td>{numberOf(outputTokens)}</td><td>{secondsOf(ms)}</td></tr>)}</tbody>
        </table>
      </div>
      <p className="part-note">All answers are from {[...new Set(calls.map(({ model }) => model))].join(" and ")}. What it read and wrote is counted in tokens, which are pieces of words. The numbers are from its provider.</p>
    </div>}
    {notes.length > 0 && <div className="calls">
      <h3>Good to know about this record</h3>
      <ul className="notes">{notes.map((note) => <li key={note}>{note}</li>)}</ul>
    </div>}
  </section>;
}
