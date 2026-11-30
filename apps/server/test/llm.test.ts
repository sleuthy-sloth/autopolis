/**
 * llm.test.ts — completeJson retry, temperature, timeout and usage reporting.
 *
 * The agent pipeline's LLM client used to fail on the first 429/5xx, sampled
 * at temperature 0.7 (breaking replayability), and waited up to 60 s — four
 * decision intervals — before giving up. Now it retries transient failures
 * with exponential backoff, defaults to temperature 0, times out in 10 s, and
 * reports token usage so the caller can enforce a budget.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { completeJson, LlmError, type LlmConfig } from '../src/agents/llm';

function cfg(overrides: Partial<LlmConfig> = {}): LlmConfig {
  return {
    baseUrl: 'https://llm.test/v1',
    apiKey: 'test-key',
    model: 'test-model',
    temperature: 0,
    timeoutMs: 10_000,
    maxAttempts: 3,
    ...overrides,
  };
}

function okResponse(body: Record<string, unknown>) {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
    json: async () => body,
  };
}

function errResponse(status: number, text = 'error') {
  return {
    ok: false,
    status,
    text: async () => text,
    json: async () => ({}),
  };
}

function chatBody(content: string, usage?: Record<string, number>) {
  return {
    model: 'test-model',
    usage,
    choices: [{ finish_reason: 'stop', message: { content } }],
  };
}

describe('completeJson', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('sends temperature 0 by default (deterministic decisions)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(chatBody('{}')));
    vi.stubGlobal('fetch', fetchMock);
    const p = completeJson(cfg(), 'sys', 'user');
    await vi.runAllTimersAsync();
    await expect(p).resolves.toBe('{}');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string) as Record<string, unknown>;
    expect(body.temperature).toBe(0);
  });

  it('retries a 429 once, then succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(errResponse(429, 'rate limited'))
      .mockResolvedValueOnce(okResponse(chatBody('{"a":1}')));
    vi.stubGlobal('fetch', fetchMock);
    const p = completeJson(cfg(), 'sys', 'user');
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toBe('{"a":1}');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries a 500, then succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(errResponse(500, 'boom'))
      .mockResolvedValueOnce(okResponse(chatBody('{}')));
    vi.stubGlobal('fetch', fetchMock);
    const p = completeJson(cfg(), 'sys', 'user');
    await vi.advanceTimersByTimeAsync(500);
    await expect(p).resolves.toBe('{}');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('fails fast on a 400 (no retry for a bad request)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(errResponse(400, 'bad request'));
    vi.stubGlobal('fetch', fetchMock);
    let err: unknown;
    try {
      await completeJson(cfg(), 'sys', 'user');
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(LlmError);
    expect((err as Error).message).toContain('LLM HTTP 400');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives up after maxAttempts on persistent 500s', async () => {
    const fetchMock = vi.fn().mockResolvedValue(errResponse(500, 'boom'));
    vi.stubGlobal('fetch', fetchMock);
    const p = completeJson(cfg({ maxAttempts: 3 }), 'sys', 'user');
    // Attach the rejection handler BEFORE advancing timers, so the eventual
    // rejection is never unhandled.
    const assertion = expect(p).rejects.toThrow('LLM HTTP 500');
    // Backoff: 500 ms then 1 s. Advance past both.
    await vi.advanceTimersByTimeAsync(500);
    await vi.advanceTimersByTimeAsync(1_000);
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('reports token usage through onUsage', async () => {
    const usage = { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 };
    const fetchMock = vi.fn().mockResolvedValue(okResponse(chatBody('{}', usage)));
    vi.stubGlobal('fetch', fetchMock);
    const seen: Array<{ totalTokens: number }> = [];
    const p = completeJson(cfg(), 'sys', 'user', {
      onUsage: (u) => seen.push(u),
    });
    await vi.runAllTimersAsync();
    await expect(p).resolves.toBe('{}');
    expect(seen).toEqual([
      { promptTokens: 120, completionTokens: 40, totalTokens: 160 },
    ]);
  });

  it('throws when no API key is configured (no fetch attempted)', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(completeJson(cfg({ apiKey: '' }), 'sys', 'user')).rejects.toThrow(
      'no AUTOPOLIS_LLM_API_KEY configured',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });


describe('completeJson structured output', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks for JSON, and drops the request when the endpoint refuses it', async () => {
    // Some OpenAI-compatible servers 400 on `response_format`. Rather than
    // dying, the client retries once without it.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(errResponse(400, 'Unsupported parameter: response_format'))
      .mockResolvedValueOnce(okResponse(chatBody('{"ok":true}')));
    vi.stubGlobal('fetch', fetchMock);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const p = completeJson(cfg(), 'sys', 'user');
    await vi.runAllTimersAsync();
    await expect(p).resolves.toBe('{"ok":true}');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const first = JSON.parse(fetchMock.mock.calls[0][1].body as string) as Record<string, unknown>;
    const second = JSON.parse(fetchMock.mock.calls[1][1].body as string) as Record<string, unknown>;
    expect(first.response_format).toEqual({ type: 'json_object' });
    expect(second.response_format).toBeUndefined();
    expect(warn).toHaveBeenCalled();
  });

  it('still fails fast on an unrelated 400', async () => {
    const fetchMock = vi.fn().mockResolvedValue(errResponse(400, 'invalid api key'));
    vi.stubGlobal('fetch', fetchMock);
    await expect(completeJson(cfg(), 'sys', 'user')).rejects.toBeInstanceOf(LlmError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('appends the repair turn as an extra user message', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(chatBody('{"fixed":1}')));
    vi.stubGlobal('fetch', fetchMock);
    const p = completeJson(cfg(), 'sys', 'user', { repair: 'fix your coordinates' });
    await vi.runAllTimersAsync();
    await expect(p).resolves.toBe('{"fixed":1}');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.messages.map((m) => m.role)).toEqual(['system', 'user', 'user']);
    expect(body.messages[2].content).toBe('fix your coordinates');
  });
});

});
