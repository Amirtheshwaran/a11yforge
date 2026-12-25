"use client";

import { hasCompletedChecks, headlineOf, problemsOf } from "@a11yforge/shared";
import { useEffect, useRef } from "react";
import { explorationShotSrc } from "../../lib/api";
import { hostOf, siteNameOf } from "../../lib/problems";
import { SiteCheckForm } from "../site-check";
import { LiveScan } from "./live-scan";
import { Results } from "./results";
import { useScan } from "./use-scan";

/** Shown instead of a result. When it replaces the waiting screen, it takes the reader along. */
function Notice({ title, text, url = "", picture = null, justFinished = false }: { title: string; text: string; url?: string; picture?: string | null; justFinished?: boolean }): React.JSX.Element {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (justFinished) heading.current?.focus({ preventScroll: true }); }, [justFinished]);
  return <main className="notice">
    <h1 ref={heading} tabIndex={-1}>{title}</h1>
    <p>{text}</p>
    <SiteCheckForm initialUrl={url} label="Check a website" />
    {picture !== null && <figure><img src={picture} alt="The page as our browser saw it" /><figcaption>This is what our browser saw.</figcaption></figure>}
  </main>;
}

/** One scan from start to finish. */
export function ScanPage({ runId }: { runId: string }): React.JSX.Element {
  const { scan, events, trouble, refresh } = useScan(runId);
  const run = scan !== null && "target" in scan ? scan : null;
  const url = run?.target.entryUrl ?? (scan !== null && "entryUrl" in scan ? scan.entryUrl : "");
  const checked = run?.state === "COMPLETED" && hasCompletedChecks(run);
  const justFinished = events.length > 0;

  const title = scan === null ? null
    : checked ? `${siteNameOf(run)}. ${headlineOf(run, problemsOf(run)).title}`
      : scan.state === "RUNNING" ? `Checking ${hostOf(url)}` : `Not checked: ${hostOf(url)}`;
  useEffect(() => {
    if (title !== null) document.title = `${title} | A11yForge`;
  }, [title]);

  if (trouble === "missing") return <Notice title="There is no such check." text="It may have been deleted, or the address may be incomplete. You can start a new one here." />;
  if (scan === null) {
    return trouble === "unreachable"
      ? <Notice title="The check service does not answer." text="This page keeps trying and shows the result as soon as it can." />
      : <main className="notice"><p role="status">Loading the check…</p></main>;
  }
  if (scan.state === "RUNNING") return <LiveScan runId={runId} url={url} events={events} connected={trouble === null} onCancelled={refresh} />;
  if (checked) return <Results run={run} justFinished={justFinished} />;
  if (scan.state === "CANCELLED") return <Notice title="The check was cancelled." text="You can start again whenever you like." url={url} justFinished={justFinished} />;
  const shot = run?.screenshots[0];
  const { title: heading, text } = run?.state === "COMPLETED" ? headlineOf(run, []) : { title: "This site could not be checked.", text: scan.error ?? "The browser could not open it." };
  return <Notice title={heading} text={text} url={url} picture={shot === undefined ? null : explorationShotSrc(runId, shot)} justFinished={justFinished} />;
}
