import type { ModelOptions } from "./ask.js";

/** Which model is asked, and where. */

const DEFAULT_BASE_URL = "https://api.meta.ai/v1";
const DEFAULT_MODEL = "muse-spark-1.3-contributor";

type Env = Record<string, string | undefined>;

export const hasModelKey = (env: Env = process.env): boolean => (env["MODEL_API_KEY"] ?? "").trim() !== "";

/** Only a plain HTTPS address gets the key. The message does not repeat a wrong one, because it could hold a password. */
function baseUrlFrom(env: Env): string {
  const address = (env["MODEL_BASE_URL"] ?? "").trim() || DEFAULT_BASE_URL;
  const url = URL.parse(address);
  if (url === null || url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new Error("MODEL_BASE_URL must be an HTTPS URL with no credentials, query or fragment.");
  }
  return address.replace(/\/+$/, "");
}

export function modelFrom(env: Env = process.env): ModelOptions {
  const apiKey = (env["MODEL_API_KEY"] ?? "").trim();
  if (apiKey === "") throw new Error("MODEL_API_KEY is missing. Set it on the server to run a live repair.");
  return { apiKey, baseUrl: baseUrlFrom(env), model: (env["A11YFORGE_META_MODEL"] ?? "").trim() || DEFAULT_MODEL };
}
