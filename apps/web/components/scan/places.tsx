"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { pageNameOf, type ElementHighlight, type ExplorationFinding } from "@a11yforge/shared";
import { explorationShotSrc } from "../../lib/api";
import { isDrawableHighlight, poseFor, toPercentBox } from "../../lib/overlay";
import { unseenNote } from "../../lib/problems";

export interface Place {
  src: string;
  box: ElementHighlight;
  pageUrl: string;
}

/** Everything a scan measured for these findings, in pictures from that scan. */
export function placesIn(run: { runId: string; screenshots: string[] }, findings: Pick<ExplorationFinding, "highlights" | "pageUrl">[]): Place[] {
  return findings.flatMap(({ highlights, pageUrl }) => highlights
    .filter((box) => run.screenshots.includes(box.screenshot) && isDrawableHighlight(box))
    .map((box) => ({ src: explorationShotSrc(run.runId, box.screenshot), box, pageUrl })));
}

/** The page as the browser saw it, moved to one affected place at a time. */
export function Places({ places, affected }: { places: Place[]; affected: number }): React.JSX.Element | null {
  const [chosen, setChosen] = useState(0);
  const [whole, setWhole] = useState(false);
  const index = Math.min(chosen, places.length - 1);
  const place = places[index];
  if (place === undefined) return null;
  const { box, src, pageUrl } = place;
  const { x, y, scale } = poseFor(whole ? [] : [box], 3);
  const { left, top, width, height } = toPercentBox(box);
  const move = (step: number): void => setChosen((index + step + places.length) % places.length);
  const pages = new Set(places.map((other) => other.pageUrl)).size;
  const unseen = unseenNote(affected, places.length);
  return <figure className="places">
    <div className="places-frame" style={{ aspectRatio: `${box.viewportWidth} / ${box.viewportHeight}` }}>
      <div className="places-page" style={{ transform: `translate(${x}%, ${y}%) scale(${scale})`, "--scale": scale } as React.CSSProperties}>
        <img src={src} alt={`The page, with an outline around ${box.label}`} loading="lazy" />
        <span className="places-outline" aria-hidden="true" style={{ left: `${left}%`, top: `${top}%`, width: `${width}%`, height: `${height}%` }} />
      </div>
    </div>
    <figcaption>
      <span aria-live="polite">{places.length > 1 && <strong>{index + 1} of {places.length}: </strong>}{box.label}{pages > 1 && ` on ${pageNameOf(pageUrl)}`}</span>
      <span className="places-controls">
        <button type="button" aria-pressed={whole} onClick={() => setWhole((value) => !value)}>Whole page</button>
        {places.length > 1 && <>
          <button type="button" aria-label="Previous place" onClick={() => move(-1)}><ChevronLeft aria-hidden="true" /></button>
          <button type="button" aria-label="Next place" onClick={() => move(1)}><ChevronRight aria-hidden="true" /></button>
        </>}
      </span>
    </figcaption>
    {unseen !== null && <p>{unseen}</p>}
  </figure>;
}
