import { CircleCheck, CircleDashed, UserRound } from "lucide-react";
import { statusTextOf, type Problem } from "../../lib/problems";

/** What came of the fix, with a sign that does not depend on color. */
export function FixStatus({ problem }: { problem: Problem }): React.JSX.Element | null {
  const text = statusTextOf(problem);
  if (text === "") return null;
  const Icon = problem.status === "fixed" ? CircleCheck : problem.status === "partly" ? CircleDashed : UserRound;
  return <span className="fix-status" data-status={problem.status}><Icon aria-hidden="true" />{text}</span>;
}
