"use client";

import { Check, CircleDashed, LoaderCircle, Minus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { cancelExploration, explorationShotSrc, type ExplorationEvent } from "../../lib/api";
import { liveView, type RowState } from "../../lib/live-scan";

const STATES: Record<RowState, { Icon: typeof Check; text: string }> = {
  waiting: { Icon: CircleDashed, text: "Not started" },
  running: { Icon: LoaderCircle, text: "Working on it" },
  done: { Icon: Check, text: "Done" },
  failed: { Icon: X, text: "Did not work" },
  skipped: { Icon: Minus, text: "Not needed" },
};

/** The address without the parts that everyone's has. */
const shortOf = (url: string): string => url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");

/** The newest picture, once it has loaded. Until then the one before it stays. */
function useLoaded(src: string | null): string | null {
  const [loaded, setLoaded] = useState<string | null>(null);
  useEffect(() => {
    if (src === null) return;
    let live = true;
    const image = new Image();
    image.src = src;
    void image.decode().then(() => { if (live) setLoaded(src); }).catch(() => undefined);
    return () => { live = false; };
  }, [src]);
  return loaded;
}

/** What the scanner's browser is doing right now. */
export function LiveScan({ runId, url, events, connected, onCancelled }: {
  runId: string; url: string; events: ExplorationEvent[]; connected: boolean; onCancelled: () => void;
}): React.JSX.Element {
  const { page, picture, caption, rows, status } = liveView(events);
  const src = useLoaded(picture === null ? null : explorationShotSrc(runId, picture));
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function cancel(): Promise<void> {
    if (cancelling) return;
    setCancelling(true);
    setError(null);
    try {
      await cancelExploration(runId);
      onCancelled();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The check could not be cancelled.");
      setCancelling(false);
    }
  }

  return <main className="live">
    <header className="live-head">
      <div>
        <h1>Checking {shortOf(url)}</h1>
        <p>This is the page in our own browser. Most checks take less than a minute.</p>
      </div>
      <button type="button" className="quiet-button" onClick={() => void cancel()} aria-disabled={cancelling}>{cancelling ? "Cancelling…" : "Cancel"}</button>
    </header>
    <div className="live-body">
      <figure className="live-screen">
        <div className="browser">
          <div className="browser-bar"><i /><i /><i /><span>{url}</span></div>
          <div className="browser-page">{src === null ? <span className="browser-waiting">Opening the page…</span> : <img src={src} alt="" />}</div>
        </div>
        <figcaption>{src === null ? "" : caption}</figcaption>
      </figure>
      <section aria-labelledby="live-page">
        <h2 id="live-page">Page {page}</h2>
        <ol className="live-rows">
          {rows.map(({ id, label, state, message }) => {
            const { Icon, text } = STATES[state];
            return <li key={id} data-state={state}>
              <Icon aria-hidden="true" />
              <div><strong>{label}</strong><span className="sr-only">: {text}</span>{message !== "" && <p>{message}</p>}</div>
            </li>;
          })}
        </ol>
      </section>
    </div>
    <p className="sr-only" role="status">{status}</p>
    {!connected && <p className="live-trouble" role="alert">The connection was lost. Trying again…</p>}
    {error !== null && <p className="live-trouble" role="alert">{error}</p>}
  </main>;
}
