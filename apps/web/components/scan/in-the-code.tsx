import type { SourcePlace, SourceReport } from "@a11yforge/shared";
import { dedent } from "../../lib/code-diff";
import { inCodeOf, placeNoteOf } from "../../lib/code-places";
import type { Problem } from "../../lib/problems";
import { CodeChange } from "./code-block";

const FIRST_PLACES = 8;

function PlaceItem({ place, problem }: { place: SourcePlace; problem: Problem }): React.JSX.Element {
  const { file, line, url, code, changed } = place;
  const note = placeNoteOf(place, problem);
  return <li>
    <details>
      <summary><code>{file}:{line}</code><span data-ready={changed !== null}>{changed === null ? "By hand" : "Ready"}</span></summary>
      {changed === null ? <div className="code-block"><pre tabIndex={0} role="group" aria-label="The code"><code>{dedent(code)}</code></pre></div> : <CodeChange before={code} after={changed} copyLabel="Copy the change" />}
      {note !== "" && <p className="change-note">{note}</p>}
      {url !== null && <p><a href={url} target="_blank" rel="noreferrer">Open this line in the repository</a></p>}
    </details>
  </li>;
}

/** The lines of the site's own code that one problem comes from. */
export function InTheCode({ report, problem, heading: Heading }: { report: SourceReport | null; problem: Problem; heading: "h3" | "h4" }): React.JSX.Element | null {
  const found = inCodeOf(report, problem);
  if (report === null || found === null) return null;
  const { places, missing } = found;
  const more = places.length - FIRST_PLACES;
  return <>
    <Heading>In the code of {report.repository}</Heading>
    {places.length > 0 && <ul className="code-places">{places.slice(0, FIRST_PLACES).map((place) => <PlaceItem key={`${place.file}:${place.line}:${place.code}`} place={place} problem={problem} />)}</ul>}
    {more > 0 && <p>And in {more} more {more === 1 ? "place" : "places"}, which are in the downloaded list.</p>}
    {missing > 0 && <p className="fix-cause">{places.length === 0 ? "It is not in this code." : `${missing} more ${missing === 1 ? "is" : "are"} not in this code.`} It may come from another project, a package or a content system.</p>}
  </>;
}
