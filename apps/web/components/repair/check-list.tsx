import { Check, Minus, X } from "lucide-react";
import type { TourCheck } from "../../lib/tour-model";

const RESULTS = { passed: { Icon: Check, text: "passed" }, failed: { Icon: X, text: "failed" }, "not-run": { Icon: Minus, text: "not tried" } };

/** What came of each check, with a sign and a word that do not depend on color. "open" is for checks that are still at work. */
export function CheckList({ checks, open = false }: { checks: TourCheck[]; open?: boolean }): React.JSX.Element {
  return <ul className="checks">{checks.map(({ label, result, detail }) => {
    const { Icon, text } = RESULTS[result];
    return <li key={label} data-result={result}>
      <Icon aria-hidden="true" />
      <div>{label}<span className={result === "passed" ? "sr-only" : undefined}>: {text}{result === "not-run" && open && " yet"}</span>{detail !== null && <p>{detail}</p>}</div>
    </li>;
  })}</ul>;
}
