"use client";

import { Download, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ExplorationRun, SourceReport } from "@a11yforge/shared";
import { codeHeadlineOf, commandFor, guessesIn, patchNameOf } from "../../lib/code-places";
import { download } from "../../lib/download";
import { isExample } from "../../lib/problems";
import { RUN_LOCALLY_URL, STATIC_DEMO } from "../../lib/site";
import { CopyButton } from "./copy-button";
import type { KnownSource } from "./use-source";

function AddressForm({ run, read, problem, onRead }: { run: ExplorationRun; read: KnownSource["read"]; problem: string | null; onRead: () => void }): React.JSX.Element {
  const [address, setAddress] = useState("");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState(problem);
  const field = useRef<HTMLInputElement>(null);

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (starting) return;
    setError(null);
    setStarting(true);
    try {
      await read(address);
      onRead();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The repository could not be read.");
      field.current?.focus();
    } finally {
      setStarting(false);
    }
  }

  const command = commandFor(run);
  return <>
    <h3>Do you have the code of this site?</h3>
    <p>Paste the address of its repository, for example on GitHub. Each problem then shows its exact line, and the tested changes come as one file. Without it, the list below works just as well.</p>
    <form className="site-form" onSubmit={(event) => void submit(event)} noValidate aria-busy={starting}>
      <label htmlFor="code-address">Address of the repository</label>
      <div className="site-field">
        <input ref={field} id="code-address" type="url" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} required value={address} onChange={(event) => { setAddress(event.target.value); setError(null); }} aria-invalid={error !== null} aria-describedby={error !== null ? "code-error" : undefined} />
        <button type="submit" aria-disabled={starting}>Find the lines</button>
      </div>
      {error !== null && <p id="code-error" className="site-problem" role="alert">{error}</p>}
    </form>
    <details className="fix-tech">
      <summary>The code is private, or only on my computer</summary>
      <p>Run A11yForge on that computer. It reads the folder there, and the code does not leave it. Put the folder in place of path/to/the/code:</p>
      <div className="code-block"><pre tabIndex={0} role="group" aria-label="The command"><code>{command}</code></pre><CopyButton text={command} label="Copy command" /></div>
      <p><a href={RUN_LOCALLY_URL}>How to install it</a></p>
    </details>
  </>;
}

function Found({ run, report, title, onAgain }: { run: ExplorationRun; report: SourceReport; title: React.RefObject<HTMLHeadingElement | null>; onAgain: (() => void) | null }): React.JSX.Element {
  const headline = codeHeadlineOf(report);
  const guesses = guessesIn(report);
  const name = patchNameOf(run);
  const command = `git apply ${name}`;
  return <>
    <h3 ref={title} tabIndex={-1}>{headline.title}</h3>
    <p>{headline.text}{report.patch !== "" && " Each problem below shows its lines."}</p>
    <div className="code-actions">
      {report.patch !== "" && <button type="button" className="solid-button" onClick={() => download(name, report.patch, "text/x-diff")}><Download aria-hidden="true" />Download the changes</button>}
      {onAgain !== null && <button type="button" className="quiet-button" onClick={onAgain}>Use another repository</button>}
    </div>
    {guesses.length > 0 && <div className="code-guesses">
      <p>Check these words before you use the changes. They are guesses:</p>
      <ul>{guesses.map(({ file, line, url, words }) => <li key={`${file}:${line} ${words.text}`}>
        <strong>{words.text === "" ? "No description" : `“${words.text}”`}</strong> because of {words.from}, in {url === null ? <code>{file}:{line}</code> : <a href={url} target="_blank" rel="noreferrer"><code>{file}:{line}</code></a>}
      </li>)}</ul>
    </div>}
    {report.patch !== "" && <details className="fix-tech">
      <summary>How to use the file</summary>
      <p>Is this not your job? Send the file to whoever looks after the site. They will know what to do with it.</p>
      <p>Otherwise, save it in the folder of the project and run this there. Then look at the changes, and check the site again.</p>
      <div className="code-block"><pre tabIndex={0} role="group" aria-label="The command"><code>{command}</code></pre><CopyButton text={command} label="Copy command" /></div>
      <p>Each change was tested on the page in a real browser. This code itself was not built or run.</p>
    </details>}
    <p className="problem-meta">Read {report.files} files of {report.repository}{report.revision !== null && <> at <code>{report.revision.slice(0, 7)}</code></>}.{!report.complete && " Some files were left out because they are too big, or because there are too many."}</p>
  </>;
}

/** From a list of problems to the lines they come from. */
export function CodePanel({ run, source, read }: { run: ExplorationRun } & KnownSource): React.JSX.Element | null {
  const [again, setAgain] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const state = source?.state ?? null;

  // The form is gone while it reads, so whoever asked is taken to the answer, or back to the form.
  useEffect(() => {
    if (!waiting || state === "READING") return;
    setWaiting(false);
    (state === "READY" ? title.current : document.getElementById("code-address"))?.focus();
  }, [waiting, state]);

  if (source === null || (STATIC_DEMO && source.report === null)) return null;
  return <section className="code-panel" aria-label="The code of this site">
    <div role="status">{state === "READING" && <p className="code-reading"><LoaderCircle aria-hidden="true" />Reading {source.repository}. A small project takes seconds, a big one up to two minutes.</p>}</div>
    {state === "READING" ? null
      : source.report !== null && !again
        ? <Found run={run} report={source.report} title={title} onAgain={isExample(run) ? null : () => setAgain(true)} />
        : <AddressForm key={source.error} run={run} read={read} problem={source.error} onRead={() => { setAgain(false); setWaiting(true); }} />}
  </section>;
}
