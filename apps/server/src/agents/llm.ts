/**
 * llm.ts — minimal OpenAI-compatible chat client.
 *
 * Works against OpenRouter (default), Ollama, DeepSeek, or any OpenAI-compatible
 * endpoint: they all speak /chat/completions. Configure via env:
 *   AUTOPOLIS_LLM_BASE_URL  (default https://openrouter.ai/api/v1)
 *   AUTOPOLIS_LLM_API_KEY
 *   AUTOPOLIS_LLM_MODEL     (e.g. deepseek/deepseek-chat-v3-0324:free)
 */
export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Sampling temperature — 0 keeps decisions deterministic (replayable). */
  temperature: number;
  /** Per-attempt request timeout (ms). Under the 15 s agent interval so a slow
   *  call can never overlap the next decision window. */
  timeoutMs: number;
  /** Max attempts per call (1 = no retry). */
  maxAttempts: number;
}

export function llmConfigFromEnv(): LlmConfig {
  return {
    baseUrl: process.env.AUTOPOLIS_LLM_BASE_URL ?? 'https://openrouter.ai/api/v1',
    apiKey: process.env.AUTOPOLIS_LLM_API_KEY ?? '',
    model: process.env.AUTOPOLIS_LLM_MODEL ?? 'deepseek/deepseek-chat-v3-0324:free',
    temperature: Number(process.env.AUTOPOLIS_LLM_TEMPERATURE ?? 0),
    timeoutMs: Number(process.env.AUTOPOLIS_LLM_TIMEOUT_MS ?? 10_000),
    maxAttempts: Math.max(1, Number(process.env.AUTOPOLIS_LLM_MAX_ATTEMPTS ?? 3)),
  };
}

export class LlmError extends Error {}

export interface LlmUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface CompleteJsonOptions {
  /** Called with the response's token usage (when the provider reports it),
   *  so the caller can enforce a budget. */
  onUsage?: (usage: LlmUsage) => void;
  /**
   * An extra user turn appended after the original prompt — used to hand the
   * model its validator errors so a retry is a correction, not a re-roll.
   */
  repair?: string;
}

/**
 * Ask the model for a JSON object; returns the raw content string.
 *
 * Transient failures (429 rate-limit, 5xx, network errors, timeouts) are
 * retried with exponential backoff (up to cfg.maxAttempts); other 4xx fail
 * fast — retrying a bad request or bad credentials never helps.
 */
export async function completeJson(
  cfg: LlmConfig,
  system: string,
  user: string,
  opts: CompleteJsonOptions = {},
): Promise<string> {
  if (!cfg.apiKey) throw new LlmError('no AUTOPOLIS_LLM_API_KEY configured');
  // Structured output is a request, not an assumption: endpoints that reject
  // `response_format` get one silent downgrade instead of a dead pipeline.
  try {
    return await attemptLoop(cfg, system, user, opts, true);
  } catch (err) {
    if (isUnsupportedResponseFormat(err)) {
      console.warn(
        '[autopolis] endpoint rejected response_format — retrying without structured output',
      );
      return await attemptLoop(cfg, system, user, opts, false);
    }
    throw err;
  }
}

/** True when the endpoint refused `response_format` rather than our request. */
function isUnsupportedResponseFormat(err: unknown): boolean {
  if (!(err instanceof LlmError)) return false;
  if (!/LLM HTTP 400/.test(err.message)) return false;
  return /response_format|json_object|json_schema|structured/i.test(err.message);
}

async function attemptLoop(
  cfg: LlmConfig,
  system: string,
  user: string,
  opts: CompleteJsonOptions,
  useResponseFormat: boolean,
): Promise<string> {
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < cfg.maxAttempts; attempt++) {
    if (attempt > 0) {
      // Exponential backoff: 500 ms, 1 s, 2 s, … (capped at 8 s).
      const delay = Math.min(500 * 2 ** (attempt - 1), 8_000);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    try {
      return await completeJsonOnce(cfg, system, user, opts, useResponseFormat);
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
      if (!isTransient(lastErr)) throw lastErr;
      // Transient — loop and retry (unless this was the last attempt).
    }
  }
  throw lastErr ?? new LlmError('LLM request failed');
}

/** True for failures worth retrying: rate-limit, server errors, network/timeout. */
function isTransient(err: Error): boolean {
  if (err instanceof LlmError) {
    // HTTP status is embedded in the message by completeJsonOnce.
    if (/LLM HTTP (429|5\d\d)/.test(err.message)) return true;
    if (/LLM error/.test(err.message)) return false;
    return false;
  }
  // fetch() network errors and AbortError (timeout) are transient.
  return err.name === 'AbortError' || err.name === 'TypeError';
}

async function completeJsonOnce(
  cfg: LlmConfig,
  system: string,
  user: string,
  opts: CompleteJsonOptions,
  useResponseFormat = true,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
  try {
    const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${cfg.apiKey}`,
        // OpenRouter-recommended attribution headers.
        'x-title': 'Autopolis',
        'http-referer': 'https://github.com/sleuthy-sloth/autopolis',
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: cfg.temperature,
        max_tokens: 500,
        ...(useResponseFormat ? { response_format: { type: 'json_object' } } : {}),
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
          // The corrective turn, when the previous reply failed validation.
          ...(opts.repair ? [{ role: 'user', content: opts.repair }] : []),
        ],
      }),
    });
    if (!res.ok) {
      throw new LlmError(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    }
    const data = (await res.json()) as {
      error?: { message?: string };
      model?: string;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      choices?: Array<{ finish_reason?: string; message?: { content?: string } }>;
    };
    if (data.error) {
      throw new LlmError(`LLM error: ${data.error.message ?? JSON.stringify(data.error).slice(0, 300)}`);
    }
    if (data.usage && opts.onUsage) {
      opts.onUsage({
        promptTokens: data.usage.prompt_tokens ?? 0,
        completionTokens: data.usage.completion_tokens ?? 0,
        totalTokens:
          data.usage.total_tokens ??
          (data.usage.prompt_tokens ?? 0) + (data.usage.completion_tokens ?? 0),
      });
    }
    const content = data.choices?.[0]?.message?.content;
    if (!content) {
      throw new LlmError(
        `LLM returned no content (model ${data.model ?? cfg.model}, finish ${data.choices?.[0]?.finish_reason ?? '?'})`,
      );
    }
    return content;
  } finally {
    clearTimeout(timer);
  }
}
