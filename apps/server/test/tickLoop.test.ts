/**
 * tickLoop — the part of speed control that has to be right without waiting
 * real seconds to observe it. Fake timers + injected callbacks let us count
 * ticks per wall-clock window instead of trusting the arithmetic.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTickLoop } from '../src/tickLoop';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('tick loop', () => {
  it('runs one tick per second at 1x', () => {
    let count = 0;
    const loop = createTickLoop({ onTick: () => { count += 1; } });
    loop.start();
    vi.advanceTimersByTime(5000);
    expect(count).toBe(5);
    expect(loop.running()).toBe(true);
    loop.stop();
  });

  it('fires proportionally faster at 2x and 5x from the same world', () => {
    for (const [speed, expected] of [[2, 10], [5, 25]] as const) {
      let count = 0;
      const loop = createTickLoop({ onTick: () => { count += 1; }, speed });
      loop.start();
      vi.advanceTimersByTime(5000);
      expect(count, `speed ${speed}`).toBe(expected);
      loop.stop();
    }
  });

  it('pauses and resumes without losing the pending rhythm', () => {
    let count = 0;
    const loop = createTickLoop({ onTick: () => { count += 1; } });
    loop.start();
    vi.advanceTimersByTime(1000);
    expect(count).toBe(1);

    loop.setSpeed(0);
    expect(loop.running()).toBe(false);
    vi.advanceTimersByTime(10_000); // a decade of paused wall clock
    expect(count).toBe(1); // nothing ran while paused

    loop.setSpeed(5);
    vi.advanceTimersByTime(1000);
    expect(count).toBe(6); // resumed, now five per second
    loop.stop();
  });

  it('reports speed changes once, with the old value', () => {
    const changes: Array<[number, number]> = [];
    const loop = createTickLoop({
      onTick: () => {},
      onSpeedChange: (next, previous) => changes.push([next, previous]),
    });
    loop.setSpeed(2);
    loop.setSpeed(2); // no-op: already there
    loop.setSpeed(0);
    expect(changes).toEqual([[2, 1], [0, 2]]);
    expect(loop.speed()).toBe(0);
  });

  it('ignores speeds outside the contract instead of melting the CPU', () => {
    const loop = createTickLoop({ onTick: () => {} });
    expect(loop.setSpeed(1000 as 1)).toBe(1);
    expect(loop.speed()).toBe(1);
  });

  it('keeps ticking when a tick throws instead of taking the engine down', () => {
    let count = 0;
    const errors: unknown[] = [];
    const loop = createTickLoop({
      onTick: () => {
        count += 1;
        if (count === 1) throw new Error('a bad tick, like a caught agent failure');
      },
      onError: (err) => errors.push(err),
    });
    expect(() => {
      loop.start();
      vi.advanceTimersByTime(3000);
    }).not.toThrow();
    expect(count).toBe(3);
    expect(errors).toHaveLength(1);
    loop.stop();
    vi.advanceTimersByTime(3000);
    expect(count).toBe(3); // stopped really means stopped
  });

  it('uses injected timers, so the unit under test is the loop not the clock', () => {
    const scheduled: number[] = [];
    const pending: { fire: (() => void) | null } = { fire: null };
    let count = 0;
    const loop = createTickLoop({
      onTick: () => { count += 1; },
      setTimeoutFn: (fn, ms) => { scheduled.push(ms); pending.fire = fn; return 1; },
      clearTimeoutFn: () => { pending.fire = null; },
    });
    loop.start();
    pending.fire?.();
    pending.fire?.();
    expect(count).toBe(2);
    expect(scheduled).toEqual([1000, 1000, 1000]); // one pending + one per fired tick
    loop.setSpeed(5);
    expect(scheduled.at(-1)).toBe(200);
  });
});
