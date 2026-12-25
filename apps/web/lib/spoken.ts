import type { Announcement } from "@a11yforge/shared";

/** The browser's word for a kind of element, in the words a screen reader uses. */
const KINDS: Record<string, string> = {
  button: "button", link: "link", image: "image", img: "image", heading: "heading",
  textbox: "text field", searchbox: "search field", spinbutton: "number field", combobox: "drop-down list", listbox: "list box", option: "option",
  checkbox: "checkbox", radio: "radio button", switch: "switch", slider: "slider",
  tab: "tab", dialog: "dialog", alertdialog: "dialog", menuitem: "menu item", progressbar: "progress bar", meter: "meter", Iframe: "frame",
};

/** What a screen reader says at an element, or "" when it says nothing there. */
export function spokenOf({ role, name }: Announcement): string {
  return [name, Object.hasOwn(KINDS, role) ? KINDS[role] : ""].filter((part) => part !== "").join(", ");
}
