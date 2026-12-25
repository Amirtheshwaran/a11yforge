/**
 * Plain words for every problem the scanner can report: what it is called when
 * one element has it and when several do, what it means for the people affected,
 * and what to do about it. The scanner, the website and the downloadable list
 * all use these.
 */

/** What a problem is about, for grouping. */
export type Topic = "keyboard" | "names" | "media" | "reading" | "structure" | "code";

export interface ProblemWords {
  title: string;
  why: string;
  advice: string;
  topic: Topic;
}

type Words = readonly [one: string, several: string, why: string, advice: string];

/** "A button has no name" / "3 buttons have no name". */
const missing = (what: string, one: string, several: string, why: string, advice: string): Words => [`${one} has no ${what}`, `# ${several} have no ${what}`, why, advice];
/** For rules about the page as a whole, which are also checked in every embedded page. */
const page = (one: string, several: string, why: string, advice: string): Words => [`The page ${one}`, `# pages or embedded parts ${several}`, why, advice];
/** For problems a page either has or does not have. */
const once = (title: string, why: string, advice: string): Words => [title, title, why, advice];

const NO_PURPOSE = 'A screen reader says only "button", so people who use one cannot tell what it does.';
const NO_TYPING_HINT = "A screen reader cannot say what to type there.";
const NO_DESCRIPTION = "People who cannot see it are not told what it shows. Some screen readers read out its file name instead.";
const WRONG_LANGUAGE = "A screen reader may read it out with the wrong pronunciation.";
const MISREAD = "Screen readers ignore it or announce something wrong.";
const LOST = "Screen readers ignore it, so what it should tell people is lost.";
const LIST = "Screen readers cannot say how long the list is or where people are in it.";
const TERMS = "Screen readers cannot connect each term with its explanation.";
const TABLE = "Screen readers cannot connect the cells with their headers.";
const NESTED_PART = "Screen readers may leave it out of their list of page parts.";
const TWICE = "Screen reader users hear the same words twice.";
const NO_ZOOM = "People who need larger text cannot enlarge the page.";

const NAME_IT = "Give it a name that a screen reader can say.";
const LABEL_IT = "Connect each field to its label.";
const DESCRIBE_IT = "Give each picture a short description.";
const REAL_LANGUAGE = "Use a language code that exists, or leave it out.";
const NO_ARIA = "Remove the ARIA code that does not apply here.";

const RULES: Record<Topic, Record<string, Words>> = {
  keyboard: {
    bypass: page("has no way to skip to its content", "have no way to skip to their content", "People who use a keyboard have to go through the menu on every page.", "Add a link at the top that skips to the content."),
    "skip-link": ["A skip link leads nowhere", "# skip links lead nowhere", "It should save keyboard users from going through the menu, but nothing happens when they press it.", "Point the link at a part of the page that exists."],
    tabindex: ["An element changes the Tab order", "# elements change the Tab order", "Keyboard focus jumps around the page in an order people do not expect.", "Let Tab follow the order of the page."],
    "scrollable-region-focusable": ["A scrolling area cannot be reached with a keyboard", "# scrolling areas cannot be reached with a keyboard", "People who do not use a mouse cannot scroll it, so they cannot read the rest.", "Let Tab reach the area that scrolls, so arrow keys can scroll it."],
    "nested-interactive": ["A control has another control inside it", "# controls have another control inside them", "Screen readers may skip the inner one, so people do not know it is there.", "Move the inner control out of the outer one."],
    "aria-text": ["Text that is read out in one piece has a control inside it", "# pieces of text that are read out whole have a control inside them", "Screen reader users do not hear that the control is there.", "Move the control out of the text."],
    "aria-hidden-focus": ["Something hidden from screen readers still takes keyboard focus", "# parts hidden from screen readers still take keyboard focus", "Screen reader users land there and hear nothing.", "Keep Tab out of content that is hidden from screen readers."],
    "frame-focusable-content": ["The Tab key skips an embedded part", "The Tab key skips # embedded parts", "The controls inside it work only with a mouse.", "Let Tab go into the embedded part."],
    accesskeys: ["Two elements share a keyboard shortcut", "# elements share a keyboard shortcut with another", "Only one of them can react when the keys are pressed.", "Give each shortcut to one element only."],
  },
  names: {
    // Names
    "button-name": missing("name", "A button", "buttons", NO_PURPOSE, "Give the button a name that a screen reader can say."),
    "input-button-name": missing("name", "A button", "buttons", NO_PURPOSE, "Give the button a name that a screen reader can say."),
    "input-image-alt": missing("name", "A picture button", "picture buttons", NO_PURPOSE, "Say in the alt text what the button does."),
    "aria-command-name": missing("name", "A control", "controls", "A screen reader says only what kind of control it is, not what it does.", NAME_IT),
    "aria-toggle-field-name": missing("name", "A switch or checkbox", "switches or checkboxes", "A screen reader cannot say what it turns on or off.", NAME_IT),
    "summary-name": missing("name", "A section that opens", "sections that open", "A screen reader cannot say what is inside it.", NAME_IT),
    "link-name": missing("name", "A link", "links", 'A screen reader says only "link", so people who use one cannot tell where it goes.', "Give the link a name that says where it goes."),
    "area-alt": missing("name", "A clickable part of a picture", "clickable parts of a picture", "A screen reader cannot say where it leads.", "Give each clickable part of the picture an alt text."),
    "aria-tab-name": missing("name", "A tab", "tabs", "Screen reader users cannot tell the tabs apart.", "Give each tab a name."),
    "aria-dialog-name": missing("name", "A dialog", "dialogs", "Screen reader users are moved into it without hearing what it is about.", "Name the dialog after its own heading."),
    "aria-treeitem-name": missing("name", "An item in a tree menu", "items in a tree menu", "Screen reader users cannot tell the items apart.", NAME_IT),
    "aria-meter-name": missing("name", "A meter", "meters", "A screen reader reads out a number without saying what it measures.", "Say what the meter measures."),
    "aria-progressbar-name": missing("name", "A progress bar", "progress bars", "A screen reader reads out a number without saying what it measures.", "Say what the progress bar is for."),
    "frame-title": missing("name", "An embedded part", "embedded parts", "A screen reader cannot say what is in it, for example a video or a map.", "Give the embedded page a title."),
    "frame-title-unique": ["An embedded part has the same name as another", "# embedded parts have the same name as another", "Screen reader users cannot tell them apart.", "Give each embedded page a title of its own."],
    "aria-tooltip-name": ["A tooltip is empty", "# tooltips are empty", "Screen readers have nothing to read out.", "Write the words that belong in the tooltip, or remove it."],
    // Form fields
    label: missing("label", "A form field", "form fields", NO_TYPING_HINT, LABEL_IT),
    "aria-input-field-name": missing("label", "A form field", "form fields", NO_TYPING_HINT, LABEL_IT),
    "select-name": missing("label", "A drop-down", "drop-downs", "A screen reader cannot say what people are choosing.", "Connect each drop-down to its label."),
    "form-field-multiple-labels": ["A field has more than one label", "# fields have more than one label", "Screen readers may read out only one of them.", "Keep one label for each field."],
    "label-title-only": ["A field has only a tooltip as its label", "# fields have only a tooltip as their label", "It shows up only when the mouse rests on the field, so most people never see it.", "Show the label next to the field."],
    "label-content-name-mismatch": ["A control has a different name than it shows", "# controls have a different name than they show", "People who control the computer by voice say the words they see, and nothing happens.", "Start the name with the words people see."],
    "autocomplete-valid": ["A field has an autofill setting that does not work", "# fields have an autofill setting that does not work", "Browsers cannot fill it in for people who find typing hard.", "Use an autofill value that browsers understand."],
  },
  media: {
    "image-alt": missing("description", "An image", "images", NO_DESCRIPTION, "Describe each picture in its alt text."),
    "role-img-alt": missing("description", "An image", "images", NO_DESCRIPTION, DESCRIBE_IT),
    "svg-img-alt": missing("description", "An image", "images", NO_DESCRIPTION, DESCRIBE_IT),
    "object-alt": missing("description", "An embedded file", "embedded files", "People who cannot see it are not told what it is.", "Describe the embedded file in words."),
    "image-redundant-alt": ["An image repeats the words next to it", "# images repeat the words next to them", TWICE, "Leave the alt text empty, because the words next to the picture already say it."],
    "server-side-image-map": ["A picture can be used only with a mouse", "# pictures can be used only with a mouse", "It reacts to the exact spot that is clicked, which a keyboard cannot choose.", "Use ordinary links instead of a picture that measures clicks."],
    "video-caption": missing("captions", "A video", "videos", "People who cannot hear it miss what is said.", "Add captions to the video."),
    "no-autoplay-audio": ["Sound plays by itself", "# videos or sounds play by themselves", "It drowns out a screen reader.", "Start sound only when someone asks for it."],
  },
  reading: {
    "color-contrast": ["A piece of text is hard to read", "# pieces of text are hard to read", "The text color is too close to the background. People with low vision, or anyone in bright sunlight, may not be able to read it.", "Use a text color that stands out more from its background."],
    "link-in-text-block": ["A link looks like the text around it", "# links look like the text around them", "Only the color is different, so people who do not notice the color miss the link.", "Underline links inside text, so color is not the only sign."],
    "avoid-inline-spacing": ["Some text has locked spacing", "# pieces of text have locked spacing", "People who need more room between letters or lines cannot get it.", "Set the spacing without !important, so people can change it."],
    "meta-viewport": page("blocks zooming in on phones", "block zooming in on phones", NO_ZOOM, "Let people zoom in."),
    "meta-viewport-large": page("limits zooming in on phones", "limit zooming in on phones", NO_ZOOM, "Let people zoom in as far as they need."),
    "meta-refresh": page("reloads or moves on by itself", "reload or move on by themselves", "People who need more time lose their place.", "Let people decide when to reload or move on."),
    blink: ["An old tag for blinking text is used", "# old tags for blinking text are used", "Browsers ignore this tag today. Where it still works, the text blinks, and some people cannot read it then.", "Take the tag out and keep the text."],
    marquee: ["Some text moves by itself", "# pieces of text move by themselves", "Text that moves is hard to read, and for some people impossible.", "Keep the text still."],
  },
  structure: {
    // The page as a whole
    "document-title": page("has no title", "have no title", "The title is the first thing a screen reader says, and what the browser tab shows.", "Give the page a title."),
    "html-has-lang": page("does not say what language it is in", "do not say what language they are in", WRONG_LANGUAGE, "Say which language the page is written in."),
    "html-lang-valid": page("names a language that does not exist", "name a language that does not exist", WRONG_LANGUAGE, "Say which language the page is written in, with a code that exists."),
    "html-xml-lang-mismatch": page("names two different languages", "name two different languages", WRONG_LANGUAGE, "Name the same language in both places."),
    "valid-lang": ["A piece of text names a language that does not exist", "# pieces of text name a language that does not exist", WRONG_LANGUAGE, REAL_LANGUAGE],
    "aria-hidden-body": page("is hidden from screen readers", "are hidden from screen readers", "People who use a screen reader get an empty page.", "Show the page to screen readers again."),
    // Headings and parts of the page
    "page-has-heading-one": page("has no main heading", "have no main heading", "Screen reader users look for it to find where the content starts.", "Make the page's main title a level 1 heading."),
    "heading-order": ["A heading skips a level", "# headings skip a level", "Screen reader users use headings as a table of contents. A gap suggests that something is missing.", "Use the next heading level, without skipping one."],
    "empty-heading": ["A heading is empty", "# headings are empty", "Screen reader users jump from heading to heading and land on nothing.", "Write the heading, or remove it."],
    "landmark-one-main": page("does not mark its main part", "do not mark their main part", "Screen reader users cannot jump straight to the content.", "Mark the main content, so people can jump straight to it."),
    region: ["Some content is outside the marked parts of the page", "# blocks of content are outside the marked parts of the page", "Screen reader users who jump from part to part never come across it.", "Put it inside a marked part of the page, such as the header, the main part or the footer."],
    "landmark-unique": ["Two parts of the page have the same name", "# parts of the page have the same name as another", "Screen reader users hear the same name twice and cannot tell the parts apart.", "Give each part of the page a name of its own."],
    "landmark-no-duplicate-banner": once("The page has more than one header", "Screen reader users cannot tell which one belongs to the whole page.", "Mark one header as the page's own, and leave the others unmarked."),
    "landmark-no-duplicate-contentinfo": once("The page has more than one footer", "Screen reader users cannot tell which one belongs to the whole page.", "Mark one footer as the page's own, and leave the others unmarked."),
    "landmark-no-duplicate-main": once("The page has more than one main part", "Screen reader users cannot tell where the real content is.", "Mark one main part, and leave the others unmarked."),
    "landmark-banner-is-top-level": once("The page header is inside another part of the page", NESTED_PART, "Move the header out of the part it is in."),
    "landmark-contentinfo-is-top-level": once("The page footer is inside another part of the page", NESTED_PART, "Move the footer out of the part it is in."),
    "landmark-main-is-top-level": once("The main part is inside another part of the page", NESTED_PART, "Move the main part out of the part it is in."),
    // Lists and tables
    list: ["A list contains something other than list items", "# lists contain something other than list items", LIST, "Put nothing but list items directly inside the list."],
    listitem: ["A list item is not in a list", "# list items are not in a list", LIST, "Put the list items inside a list."],
    "definition-list": ["A list of terms is put together wrongly", "# lists of terms are put together wrongly", TERMS, "Put nothing but terms and their explanations in the list."],
    dlitem: ["A term or explanation is not in a list", "# terms or explanations are not in a list", TERMS, "Put the terms and explanations inside a list of terms."],
    "empty-table-header": ["A table header is empty", "# table headers are empty", "Screen readers cannot say what the column or row is about.", "Say in the header what the column or row is about."],
    "scope-attr-valid": ["A table header does not say which cells it is for", "# table headers do not say which cells they are for", TABLE, "Say whether the header is for its row or its column."],
    "td-headers-attr": ["A table cell points to a header that is not there", "# table cells point to headers that are not there", TABLE, "Point each cell at a header in the same table."],
    "th-has-data-cells": ["A table header has no cells", "# table headers have no cells", TABLE, "Make it an ordinary cell, or give it the cells it describes."],
    "table-duplicate-name": ["A table has the same caption and summary", "# tables have the same caption and summary", TWICE, "Keep the caption and remove the summary."],
  },
  code: {
    "aria-allowed-attr": ["An element has an ARIA setting that does not belong on it", "# elements have ARIA settings that do not belong on them", MISREAD, NO_ARIA],
    "aria-conditional-attr": ["An element has an ARIA setting that does not belong on it", "# elements have ARIA settings that do not belong on them", MISREAD, NO_ARIA],
    "aria-prohibited-attr": ["An element has a name it cannot have", "# elements have a name they cannot have", "Most screen readers do not read it out.", NO_ARIA],
    "aria-allowed-role": ["An element has a role that does not fit it", "# elements have a role that does not fit them", MISREAD, NO_ARIA],
    "aria-deprecated-role": ["An element has an outdated role", "# elements have an outdated role", MISREAD, NO_ARIA],
    "aria-roles": ["An element has a role that does not exist", "# elements have a role that does not exist", "Screen readers ignore it, so people are not told what the element is.", NO_ARIA],
    "aria-required-attr": ["An element leaves out something its role has to say", "# elements leave out something their role has to say", "Screen readers cannot tell people, for example, whether it is checked or open.", "Add what the role needs, for example whether it is checked."],
    "aria-required-children": ["A group does not contain the items it should", "# groups do not contain the items they should", "Screen readers announce it wrongly, for example as an empty list or menu.", "Put the right kind of items in the group, or remove its role."],
    "aria-required-parent": ["An item is outside the group it belongs to", "# items are outside the group they belong to", "Screen readers cannot say which list, menu or table it is part of.", "Put the item inside its group, or remove its role."],
    "aria-valid-attr": ["An ARIA setting is misspelled", "# elements have a misspelled ARIA setting", LOST, NO_ARIA],
    "aria-valid-attr-value": ["An ARIA setting has a value that does not work", "# elements have an ARIA setting with a value that does not work", LOST, NO_ARIA],
    "aria-braille-equivalent": ["Something is written for braille only", "# elements have words for braille only", "People who listen to the page do not get them.", NO_ARIA],
    "presentation-role-conflict": ["Something is marked as decoration but can be used", "# elements are marked as decoration but can be used", MISREAD, NO_ARIA],
    "duplicate-id-aria": ["An id that a label points to is used twice", "# ids that labels point to are used twice", "Screen readers may read out the wrong words.", "Give each element an id of its own."],
    "frame-tested": ["An embedded part could not be checked", "# embedded parts could not be checked", "There may be problems inside it that this scan did not see.", "Check the embedded page by itself."],
  },
};

const RULE_WORDS = new Map(Object.entries(RULES).flatMap(([topic, rules]) => Object.entries(rules).map(([ruleId, words]) => [ruleId, { topic: topic as Topic, words }] as const)));

/** What to call a rule's problem with `count` elements, or null for a rule without words of its own. */
export function wordsForRule(ruleId: string, count: number): ProblemWords | null {
  const entry = RULE_WORDS.get(ruleId);
  if (entry === undefined) return null;
  const [one, several, why, advice] = entry.words;
  return { title: count === 1 ? one : several.replace("#", String(count)), why, advice, topic: entry.topic };
}

const BEHAVIORS: Record<string, Omit<ProblemWords, "title">> = {
  "keyboard-trap": {
    why: "People who cannot use a mouse are stuck at this point. Their only way out is to reload or leave the page.",
    advice: "Let the Tab key leave this part of the page.",
    topic: "keyboard",
  },
  "focus-not-visible": {
    why: "Keyboard focus is the mouse pointer of people who do not use a mouse. When it cannot be seen, they have to guess what Enter will press.",
    advice: "Draw a ring around whatever has keyboard focus.",
    topic: "keyboard",
  },
  "focus-out-of-sight": {
    why: "People who press Tab lose track of where they are, and screen readers read out things that are not on the screen.",
    advice: "While a slide or menu is out of sight, hide it from the keyboard too.",
    topic: "keyboard",
  },
  "focus-covered": {
    why: "People who press Tab cannot see which control they are on, because something else lies on top of it.",
    advice: "Keep the place behind a bar free with scroll-padding, and open a box that covers the page as a dialog, so that it is answered first.",
    topic: "keyboard",
  },
  "unreachable-control": {
    why: "For people who use a keyboard, a switch or voice control, a control that takes no focus does not exist.",
    advice: "Use a real button or link, which a keyboard can reach by itself.",
    topic: "keyboard",
  },
  "mouse-only-control": {
    why: "People who cannot use a mouse can get to this control, but pressing it does nothing.",
    advice: "Use a real button, which Enter and Space press by themselves.",
    topic: "keyboard",
  },
  "tabs-not-reachable": {
    why: "Content behind a tab that no key can reach is hidden from everyone who does not use a mouse.",
    advice: "Let the arrow keys move between the tabs.",
    topic: "keyboard",
  },
  "dialog-focus-escape": {
    why: "Keyboard users can press things on a page they cannot see, and screen reader users lose track of what they were doing.",
    advice: "Keep focus inside the dialog while it is open.",
    topic: "keyboard",
  },
  "dialog-focus-lost": {
    why: "Losing your place after every dialog makes a page very slow to use with a keyboard or screen reader.",
    advice: "Send focus back to the control that opened the dialog.",
    topic: "keyboard",
  },
  "dialog-missing-name": {
    why: "Screen reader users are moved into the dialog without hearing what it is about.",
    advice: "Name the dialog after its own heading.",
    topic: "names",
  },
  "tab-missing-name": {
    why: "Screen reader users cannot tell the tabs apart.",
    advice: "Give each tab a name.",
    topic: "names",
  },
  "expanded-state-wrong": {
    why: "Screen reader users are told that nothing opened, so they do not go looking for the new content.",
    advice: "Say whether it is open, and keep that up to date.",
    topic: "code",
  },
};

/** The same for problems the scanner runs into while using the page. Their titles come with the check. */
export function wordsForBehavior(kind: string): Omit<ProblemWords, "title"> | null {
  return Object.hasOwn(BEHAVIORS, kind) ? BEHAVIORS[kind] ?? null : null;
}

/** Success criteria of WCAG 2.2, levels A to AAA, that a check in the scanner covers. */
const CRITERIA: Record<string, string> = {
  "1.1.1": "Non-text Content",
  "1.2.2": "Captions (Prerecorded)",
  "1.3.1": "Info and Relationships",
  "1.3.5": "Identify Input Purpose",
  "1.4.1": "Use of Color",
  "1.4.2": "Audio Control",
  "1.4.3": "Contrast (Minimum)",
  "1.4.4": "Resize Text",
  "1.4.12": "Text Spacing",
  "2.1.1": "Keyboard",
  "2.1.2": "No Keyboard Trap",
  "2.1.3": "Keyboard (No Exception)",
  "2.2.1": "Timing Adjustable",
  "2.2.2": "Pause, Stop, Hide",
  "2.4.1": "Bypass Blocks",
  "2.4.2": "Page Titled",
  "2.4.3": "Focus Order",
  "2.4.4": "Link Purpose (In Context)",
  "2.4.7": "Focus Visible",
  "2.4.11": "Focus Not Obscured (Minimum)",
  "2.5.3": "Label in Name",
  "3.1.1": "Language of Page",
  "3.1.2": "Language of Parts",
  "3.3.2": "Labels or Instructions",
  "4.1.2": "Name, Role, Value",
};

/** The name of a success criterion and the page of the standard that explains it. */
export function criterionOf(number: string): { name: string; url: string } | null {
  const name = Object.hasOwn(CRITERIA, number) ? CRITERIA[number] : undefined;
  if (name === undefined) return null;
  const slug = name.toLowerCase().replace(/[^a-z\s-]/g, "").replace(/\s+/g, "-");
  return { name, url: `https://www.w3.org/WAI/WCAG22/Understanding/${slug}.html` };
}
