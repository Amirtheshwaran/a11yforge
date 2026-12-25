/** The only part of A11yForge that talks to a model. Scans never do. */
export { ModelError, type Answer, type ModelOptions } from "./ask.js";
export { hasModelKey, modelFrom } from "./config.js";
export { diagnose, proposeChange, reviewChange, reviseChange } from "./questions.js";
