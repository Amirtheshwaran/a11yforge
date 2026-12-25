import { dedent, diffOf, type CodePart } from "../../lib/code-diff";
import { CopyButton } from "./copy-button";

function Line({ sign, parts }: { sign: "before" | "after"; parts: CodePart[] }): React.JSX.Element | null {
  if (parts.length === 0) return null;
  const Tag = sign === "before" ? "del" : "ins";
  return <Tag className="code-line"><span className="sr-only">{sign === "before" ? "Now: " : "Change it to: "}</span><code>
    {parts.map(({ text, kind }, index) => (kind === "changed" ? <mark key={index}>{text}</mark> : kind === "cut" ? <span key={index} className="code-cut" title="Unchanged code left out here">{text}</span> : text))}
  </code></Tag>;
}

/** Code as it is now and as it should be, with the difference marked. */
export function CodeChange({ before, after, copyLabel }: { before: string; after: string; copyLabel?: string }): React.JSX.Element {
  const parts = diffOf(dedent(before), dedent(after));
  return <div className="code-block">
    <pre tabIndex={0} role="group" aria-label="The change"><Line sign="before" parts={parts.before} /><Line sign="after" parts={parts.after} /></pre>
    {copyLabel !== undefined && <CopyButton text={after} label={copyLabel} />}
  </div>;
}
