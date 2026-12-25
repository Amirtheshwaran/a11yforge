/**
 * Small scripts that give a page the keyboard behavior it is missing.
 *
 * They are written to be read and pasted by the people who own the website.
 * What the report shows is, character for character, what ran in the browser.
 */

/** Writes a selector as a string in the script. */
function quote(selector: string): string {
  const line = selector.replace(/,\s*\n\s*/g, ", ");
  return !line.includes('"') ? `"${line}"` : !line.includes("'") ? `'${line}'` : JSON.stringify(line);
}

/** Watches everything that can show or hide part of a page. */
const WATCH = `  new MutationObserver(update).observe(document.documentElement, {
    subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style", "hidden", "open", "aria-hidden"],
  });
  document.addEventListener("transitionend", update);
  document.addEventListener("animationend", update);
  update();`;

/** Gives focus back after a dialog closes and, with `hold`, keeps it inside while the dialog is open. */
export function dialogScript(dialogs: string, hold: boolean): string {
  const purpose = hold
    ? "// Keeps keyboard focus inside an open dialog, and gives it back when the dialog closes."
    : "// Puts keyboard focus back where it was when a dialog closes.";
  return `${purpose}
// If you can change the dialog itself, <dialog> with showModal() does this without a script.
(() => {
  const DIALOGS = ${quote(dialogs)};
  let current = null; // The dialog that is open now.
  let opener = null; // The control that was used last, outside any dialog.
${hold ? "  let blocked = []; // The rest of the page, while a dialog is open.\n" : ""}
  const isOpen = (dialog) => {
    const box = dialog.getBoundingClientRect();
    return dialog.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      && box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight;
  };
  const remember = ({ target }) => {
    const control = target.closest?.("a, button, input, select, textarea, summary, [tabindex]");
    if (control && !control.closest(DIALOGS)) opener = control;
  };
  document.addEventListener("focusin", remember);
  document.addEventListener("click", remember, true);

  const update = () => {
    const dialog = [...document.querySelectorAll(DIALOGS)].filter(isOpen).at(-1) ?? null;
    if (dialog === current) return;
    const closed = current;
    current = dialog;
${hold ? `    for (const element of blocked) element.inert = false;
    blocked = [];
    if (dialog) {
      for (let part = dialog; part !== document.body && part.parentElement; part = part.parentElement) {
        for (const other of part.parentElement.children) {
          // An empty element is the backdrop. A click on it should still close the dialog.
          const isBackdrop = other.childElementCount === 0 && other.textContent.trim() === "" && other.tabIndex < 0;
          if (other === part || other.inert || isBackdrop) continue;
          other.inert = true;
          blocked.push(other);
        }
      }
      if (dialog.contains(document.activeElement)) return;
      for (const control of dialog.querySelectorAll("a[href], button, input, select, textarea, [tabindex]")) {
        control.focus();
        if (control === document.activeElement) return;
      }
      return;
    }
` : ""}    if (dialog || !opener?.isConnected) return;
    if (document.activeElement === document.body || closed.contains(document.activeElement)) opener.focus();
  };
${WATCH}
})();`;
}

/** Makes keys press a control that only listens to the mouse. */
export function pressScript(selector: string, keys: ("Enter" | "Space")[]): string {
  const values = keys.map((key) => (key === "Space" ? '" "' : `"${key}"`)).join(", ");
  return `// Lets ${keys.join(" and ")} press ${keys.length === 1 ? "this link" : "this control, as they do on a real button"}.
document.addEventListener("keydown", (event) => {
  if (!event.target.matches?.(${quote(selector)}) || ![${values}].includes(event.key)) return;
  event.preventDefault();${keys.includes("Space") ? " // Space would scroll the page." : ""}
  event.target.click();
});`;
}

/** Keeps aria-expanded true to what is on screen. */
export function expandedScript(selector: string): string {
  return `// Keeps aria-expanded in step with what is on screen.
(() => {
  const update = () => {
    for (const control of document.querySelectorAll(${quote(selector)})) {
      const section = document.getElementById(control.getAttribute("aria-controls"));
      if (!section) continue;
      const isOpen = section.offsetHeight > 0 && section.checkVisibility({ opacityProperty: true, visibilityProperty: true });
      if (control.getAttribute("aria-expanded") !== String(isOpen)) control.setAttribute("aria-expanded", String(isOpen));
    }
  };
${WATCH}
})();`;
}

/** The usual keys for a row of tabs. */
export function tabsScript(pressable: boolean): string {
  return `// Moves between tabs with the arrow keys, Home and End.
document.addEventListener("keydown", (event) => {
  const tab = event.target.closest?.('[role="tab"]');
  const list = tab?.closest('[role="tablist"]');
  if (!list) return;
${pressable ? `  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    tab.click();
    return;
  }
` : ""}  const tabs = [...list.querySelectorAll('[role="tab"]:not(:disabled, [aria-disabled="true"])')];
  const at = tabs.indexOf(tab);
  const [back, on] = list.getAttribute("aria-orientation") === "vertical" ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
  const next = { [back]: at - 1, [on]: at + 1, Home: 0, End: tabs.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  tabs.at(next % tabs.length).focus();
});`;
}

/** Stops the page from swallowing the Tab key somewhere. */
export function untrapScript(selector: string): string {
  return `// Lets the Tab key leave again, by keeping it from the script that catches it.
window.addEventListener("keydown", (event) => {
  if (event.key === "Tab" && event.target.closest?.(${quote(selector)})) event.stopImmediatePropagation();
}, true);`;
}

/** Takes slides and menus out of the Tab order while they are out of sight. `frame` is null for the window itself. */
export function skipHiddenScript(groups: { parts: string; frame: string | null }[]): string {
  return `// Keeps the Tab key and screen readers out of parts of the page while they are out of sight.
(() => {
  const skipWhileHidden = (parts, frame = null) => {
    const watcher = new IntersectionObserver((entries) => {
      for (const { target, intersectionRatio } of entries) target.inert = intersectionRatio < 0.1;
    }, { root: frame, threshold: 0.1 });
    for (const part of parts) watcher.observe(part);
  };
${groups.map(({ parts, frame }) => `  skipWhileHidden(document.querySelectorAll(${quote(parts)})${frame === null ? "" : `, document.querySelector(${quote(frame)})`});`).join("\n")}
})();`;
}
