import type { ModelOptions } from "./ask.js";

/** For tests: a model that gives the answers it was told to give. No test asks a real one. */

export const OPTIONS: Omit<ModelOptions, "fetchFn"> = { baseUrl: "https://model.test/v1", model: "test-model", apiKey: "test-key" };

export interface SentBody {
  model: string;
  messages: { role: string; content: string }[];
  max_completion_tokens: number;
  reasoning_effort: string;
  response_format: { type: string; json_schema: { name: string; strict: boolean; schema: Record<string, unknown> } };
}
export interface Sent { url: string; headers: Record<string, string>; body: SentBody }

const asked = new WeakMap<typeof fetch, Sent[]>();

export const respond = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status });

export const completion = (answer: unknown, usage?: unknown): object => ({ id: "test-1", choices: [{ message: { role: "assistant", content: JSON.stringify(answer) }, finish_reason: "stop" }], ...(usage === undefined ? {} : { usage }) });

/** Gives these answers one after the other. The last one is given again when there are no more. */
export function answering(...answers: unknown[]): typeof fetch {
  const sent: Sent[] = [];
  const fetchFn = ((url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) as SentBody });
    const answer = answers[Math.min(sent.length, answers.length) - 1];
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve(answer instanceof Response ? answer.clone() : respond(200, answer));
  }) as typeof fetch;
  asked.set(fetchFn, sent);
  return fetchFn;
}

export const askedOf = (fetchFn: typeof fetch): Sent[] => asked.get(fetchFn) ?? [];
