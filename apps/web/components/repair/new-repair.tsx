"use client";

import { useEffect, useRef, useState } from "react";
import { fetchHealth, startRepair, type ApiHealth } from "../../lib/api";
import { REPAIR_GUIDE_URL, STATIC_DEMO } from "../../lib/site";

/** Starts a repair, where the server has a key for a model. Everywhere else it says how to get there. */
export function NewRepair({ onStarted }: { onStarted: (id: string) => void }): React.JSX.Element | null {
  const [health, setHealth] = useState<ApiHealth | null>(null);
  const [passcode, setPasscode] = useState("");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const left = health?.runsRemainingToday;
  useEffect(() => { let live = true; void fetchHealth().then((found) => { if (live) setHealth(found); }); return () => { live = false; }; }, []);

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (starting || left === 0) return;
    setStarting(true);
    setError(null);
    try {
      onStarted(await startRepair(passcode));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The repair could not be started.");
      setStarting(false);
      field.current?.focus();
    }
  }

  if (!STATIC_DEMO && health === null) return null;
  if (health === null || !health.modelConfigured) {
    return <p className="repair-hint">{STATIC_DEMO ? "This copy has no server, so it cannot start a new repair." : "This server has no key for an AI model, so it cannot start a new repair."} <a href={REPAIR_GUIDE_URL}>How to do it yourself</a></p>;
  }
  return <section className="code-panel" aria-labelledby="new-repair">
    <h3 id="new-repair">Let the model try again</h3>
    <p>It gets the same broken shop and starts from nothing. It is asked up to four questions, which whoever runs this server pays for.</p>
    <form className="site-form" onSubmit={(event) => void submit(event)} noValidate aria-busy={starting}>
      {health.runPasscodeRequired && <>
        <label htmlFor="passcode">Passcode from the owner of this server</label>
        <div className="site-field">
          <input ref={field} id="passcode" type="password" autoComplete="off" required value={passcode} onChange={(event) => { setPasscode(event.target.value); setError(null); }} aria-invalid={error !== null} aria-describedby={error !== null ? "new-repair-error" : undefined} />
          <button type="submit" aria-disabled={starting || left === 0}>{starting ? "Starting…" : "Start a new repair"}</button>
        </div>
      </>}
      {!health.runPasscodeRequired && <button type="submit" className="solid-button" aria-disabled={starting || left === 0}>{starting ? "Starting…" : "Start a new repair"}</button>}
      {error !== null && <p id="new-repair-error" className="site-problem" role="alert">{error}</p>}
      <p className="problem-meta">{left === 0 ? "This server has made as many repairs as it is allowed to today." : `This server can make ${left} more today.`}</p>
    </form>
  </section>;
}
