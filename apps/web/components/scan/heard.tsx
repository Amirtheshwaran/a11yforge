"use client";

import { Volume2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { FixEdit } from "@a11yforge/shared";
import { spokenOf } from "../../lib/spoken";

/** What a screen reader says at an element, before and after a change, to read and to listen to. */
export function Heard({ heard }: { heard: NonNullable<FixEdit["heard"]> }): React.JSX.Element {
  const words = { before: spokenOf(heard.before), after: spokenOf(heard.after) };
  const [speaking, setSpeaking] = useState<"before" | "after" | null>(null);
  const canSpeak = "speechSynthesis" in window;
  useEffect(() => () => { if ("speechSynthesis" in window) window.speechSynthesis.cancel(); }, []);

  function speak(): void {
    window.speechSynthesis.cancel();
    if (speaking !== null) return setSpeaking(null);
    for (const part of ["before", "after"] as const) {
      if (words[part] === "") continue;
      const utterance = new SpeechSynthesisUtterance(words[part]);
      utterance.onstart = () => setSpeaking(part);
      utterance.onend = utterance.onerror = () => setSpeaking((now) => (now === part ? null : now));
      window.speechSynthesis.speak(utterance);
    }
  }

  return <div className="heard">
    <p className="heard-title">What a screen reader says here</p>
    <dl>
      {(["before", "after"] as const).map((part) => <div key={part} data-speaking={speaking === part}>
        <dt>{part === "before" ? "Now" : "After the fix"}</dt>
        <dd>{words[part] === "" ? <em>Nothing. It is skipped.</em> : `“${words[part]}”`}</dd>
      </div>)}
    </dl>
    {canSpeak && <button type="button" className="quiet-button" onClick={speak}><Volume2 aria-hidden="true" />{speaking === null ? "Hear the difference" : "Stop"}</button>}
  </div>;
}
