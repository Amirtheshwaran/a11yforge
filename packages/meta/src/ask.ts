import { z } from "zod";
import type { ModelCall } from "@a11yforge/shared";

/**
 * The one place that talks to a model: one question, one answer in a fixed
 * shape, and what it cost. Nothing is asked again here, and what the provider
 * does not say stays null.
 */

export interface ModelOptions {
  baseUrl: string;
  model: string;
  /** Goes into the Authorization header and nowhere else. */
  apiKey: string;
  timeoutMs?: number;
  /** For tests. */
  fetchFn?: typeof fetch;
}

export interface Question<T> {
  purpose: ModelCall["purpose"];
  /** What the shape of the answer is called. */
  name: string;
  shape: z.ZodType<T>;
  system: string;
  prompt: string;
  /** What the model writes to itself first counts too, so this is far more than an answer needs. */
  maxTokens: number;
  /** What is wrong with an answer that has the right shape. */
  problemWith?: (answer: T) => string | null;
}

export interface Answer<T> { answer: T; call: ModelCall }

/** There is no answer that can be used. The message can be shown to anyone; `cause` is for whoever runs the server. */
export class ModelError extends Error {
  constructor(message: string, readonly call: ModelCall | null = null, options: { cause?: unknown; wasUnreachable?: boolean } = {}) {
    super(message, { cause: options.cause });
    this.name = "ModelError";
    this.wasUnreachable = options.wasUnreachable ?? false;
  }
  /** The question never arrived, so asking again costs nothing twice. */
  readonly wasUnreachable: boolean;
}

const TIMEOUT_MS = 120_000;

const count = z.number().int().nonnegative().nullable().catch(null);
const CompletionSchema = z.object({
  choices: z.array(z.object({ finish_reason: z.string().nullable().catch(null), message: z.object({ content: z.string().nullable().catch(null) }) })).catch([]),
  usage: z.object({ prompt_tokens: count, completion_tokens: count, completion_tokens_details: z.object({ reasoning_tokens: count }).nullable().catch(null) }).nullable().catch(null),
});

function refusal(status: number): string {
  if (status === 401 || status === 403) return "The model's server refused the key.";
  if (status === 404) return "The model's server does not know this model, or the address is wrong.";
  if (status === 429) return "The model's server got too many requests, or there is no credit left.";
  return `The model's server answered with an error (${status}).`;
}

export async function ask<T>(question: Question<T>, { baseUrl, model, apiKey, timeoutMs = TIMEOUT_MS, fetchFn = fetch }: ModelOptions): Promise<Answer<T>> {
  const startedAt = Date.now();
  let status: number;
  let text: string;
  try {
    const response = await fetchFn(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        messages: [{ role: "system", content: question.system }, { role: "user", content: question.prompt }],
        response_format: { type: "json_schema", json_schema: { name: question.name, strict: true, schema: z.toJSONSchema(question.shape) } },
        max_completion_tokens: question.maxTokens,
        reasoning_effort: "low",
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    status = response.status;
    text = await response.text();
  } catch (cause) {
    if (cause instanceof Error && cause.name === "TimeoutError") throw new ModelError("The model did not answer in time.", null, { cause });
    throw new ModelError("The model could not be reached.", null, { cause, wasUnreachable: true });
  }
  // Some servers repeat the key that they refuse, and the cause ends up in a log.
  if (status < 200 || status > 299) throw new ModelError(refusal(status), null, { cause: text.replaceAll(apiKey, "[key]").slice(0, 500) });

  const body = CompletionSchema.safeParse(parsed(text)).data;
  const call: ModelCall = {
    purpose: question.purpose, model, ms: Date.now() - startedAt,
    inputTokens: body?.usage?.prompt_tokens ?? null, outputTokens: body?.usage?.completion_tokens ?? null, reasoningTokens: body?.usage?.completion_tokens_details?.reasoning_tokens ?? null,
  };
  const choice = body?.choices[0];
  const content = choice?.message.content?.trim() ?? "";
  if (content === "") {
    throw new ModelError(choice?.finish_reason === "length" ? "The model used up the space for its answer on thinking, and gave no answer." : "The model gave no answer.", call);
  }
  const answer = question.shape.safeParse(parsed(content));
  if (!answer.success) throw new ModelError(`The model's answer did not have the agreed form. ${z.prettifyError(answer.error)}`, call);
  const problem = question.problemWith?.(answer.data) ?? null;
  if (problem !== null) throw new ModelError(problem, call);
  return { answer: answer.data, call };
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
