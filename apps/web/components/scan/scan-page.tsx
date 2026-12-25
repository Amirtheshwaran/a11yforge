"use client";

import { useEffect } from "react";
import { headlineOf, hostOf, problemsOf, siteNameOf } from "../../lib/problems";
import { SiteCheckForm } from "../site-check";
import { LiveScan } from "./live-scan";
import { Results } from "./results";
import { useScan } from "./use-scan";

function Notice({ title, text, url = "" }: { title: string; text: string; url?: string }): React.JSX.Element {
  return <main className="notice">
    <h1>{title}</h1>
    <p>{text}</p>
    <SiteCheckForm initialUrl={url} label="Check a website" />
  </main>;
}

/** One scan from start to finish. */
export function ScanPage({ runId }: { runId: string }): React.JSX.Element {
  const { scan, events, trouble, refresh } = useScan(runId);
  const run = scan !== null && "target" in scan ? scan : null;
  const url = run?.target.entryUrl ?? (scan !== null && "entryUrl" in scan ? scan.entryUrl : "");

  const title = scan === null ? null
    : run?.state === "COMPLETED" ? `${siteNameOf(run)}. ${headlineOf(run, problemsOf(run)).title}`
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
  if (run?.state === "COMPLETED") return <Results run={run} justFinished={events.length > 0} />;
  if (scan.state === "CANCELLED") return <Notice title="The check was cancelled." text="Nothing was saved. You can start again whenever you like." url={url} />;
  return <Notice title="This website could not be checked." text={scan.error ?? "The browser could not open it."} url={url} />;
}
