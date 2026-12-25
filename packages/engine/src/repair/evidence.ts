import type { EvidenceBundle, EvidenceItem, WalkStep } from "@a11yforge/shared";
import type { DialogWalk } from "./walk.js";

/** What was measured in the browser, in the form that the model gets. The ids are what its answers have to refer to. */

const itemOf = ({ key, selector, role, name, inside }: WalkStep, index: number, dialog: string, tag: string): EvidenceItem => {
  const element = { selector, insideModal: inside, role, accessibleName: name.slice(0, 200), html: tag.slice(0, 500) };
  if (index === 0) return { id: "ev-modal-open", kind: "modal-open", summary: `Modal ${dialog} opened with focus on ${selector}.`, ...element };
  if (inside) return { id: `ev-focus-step-${index}`, kind: "focus-observation", summary: `After pressing ${key}, focus moved to ${selector} inside ${dialog}.`, ...element };
  return { id: "ev-focus-escape", kind: "focus-escape", summary: `After pressing ${key}, focus moved to ${selector} while ${dialog} remained open.`, ...element };
};

export function evidenceOf({ url, walk: { dialog, steps }, tags }: DialogWalk & { url: string }, id: string): EvidenceBundle {
  const failedStep = steps.findIndex(({ inside }) => !inside);
  const failed = steps[failedStep];
  if (failed === undefined) throw new Error("Focus stays in the dialog, so there is nothing to repair.");
  return {
    bundleId: `bundle-${id}`, scenarioId: "checkout-modal-keyboard", targetUrl: url, assertion: "focus-contained-in-modal",
    expectedRegion: dialog, failedStep, failingKey: failed.key, actualFocus: failed.selector,
    items: [
      ...steps.map((step, index) => itemOf(step, index, dialog, tags[index] ?? "")),
      { id: "ev-assertion-failed", kind: "assertion-result", summary: `Assertion focus-contained-in-modal failed at step ${failedStep}: expected focus inside ${dialog}, observed ${failed.selector}.` },
    ],
  };
}
