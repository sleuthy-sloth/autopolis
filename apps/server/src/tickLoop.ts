/**
 * tickLoop.ts — the engine clock.
 *
 * A plain `setInterval` cannot be re-timed without tearing it down, so the
 * loop reschedules itself through `setTimeout` and reads the interval fresh
 * on every scheduling decision: changing speed takes effect on the *next*
 * tick, mid-flight ticks are never cut short, and pausing simply stops
 * scheduling (no timer, no drift) instead of running a do-nothing interval.
 *
 * The loop owns timing only. What a tick does — and anything async inside it —
 * belongs to the caller, keeping the 1 Hz contract in AGENTS.md §2.3 intact.
 */
import { DEFAULT_SIM_SPEED, isSimSpeed, tickIntervalMs, type SimSpeed } from '@autopolis/core';

export interface TickLoopOptions {
  /** Called once per tick. Long/async work must not be awaited here. */
  onTick: () => void;
  /** Where to start. Defaults to 1x. */
  speed?: SimSpeed;
  /** Injectable for tests; default timers behave like setTimeout/clearTimeout. */
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
  /** Notified whenever the speed actually changes (for broadcasts/logging). */
  onSpeedChange?: (speed: SimSpeed, previous: SimSpeed) => void;
  /**
   * Called when a tick throws. The loop always survives a bad tick — one
   * unhandled throw inside a timer would take the whole engine down, and a
   * simulation that dies because of a single bad turn is worse than one that
   * logs and keeps its clock.
   */
  onError?: (err: unknown) => void;
}

export interface TickLoop {
  /** Current speed; 0 means paused. */
  speed: () => SimSpeed;
  /** Switch speed. Takes effect after the in-flight tick. */
  setSpeed: (speed: SimSpeed) => SimSpeed;
  start: () => void;
  /** Stop entirely — for shutdown and tests. */
  stop: () => void;
  running: () => boolean;
}

export function createTickLoop(options: TickLoopOptions): TickLoop {
  const setTimeoutFn = options.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimeoutFn = options.clearTimeoutFn ?? ((h) => clearTimeout(h as NodeJS.Timeout));
  let speed: SimSpeed = options.speed ?? DEFAULT_SIM_SPEED;
  let handle: unknown = null;
  let started = false;

  const clear = (): void => {
    if (handle !== null) {
      clearTimeoutFn(handle);
      handle = null;
    }
  };

  /** Schedule the next tick — or nothing at all when paused/stopped. */
  const schedule = (): void => {
    if (!started) return;
    const ms = tickIntervalMs(speed);
    if (ms <= 0) return; // paused: no timer until resumed
    handle = setTimeoutFn(() => {
      handle = null;
      // Schedule first in a finally: a throwing tick must not stop the clock.
      try {
        options.onTick();
      } catch (err) {
        if (options.onError) options.onError(err);
        else console.error('[autopolis] tick failed:', err);
      }
      schedule();
    }, ms);
  };

  return {
    speed: () => speed,
    setSpeed: (next) => {
      const previous = speed;
      const applied = isSimSpeed(next) ? next : previous;
      if (applied === previous) return applied;
      speed = applied;
      // Re-time immediately: a slower speed should lengthen the wait now, and
      // pausing should cancel the pending tick rather than fire one more.
      clear();
      options.onSpeedChange?.(applied, previous);
      schedule();
      return applied;
    },
    start: () => {
      if (started) return;
      started = true;
      schedule();
    },
    stop: () => {
      started = false;
      clear();
    },
    running: () => started && tickIntervalMs(speed) > 0,
  };
}
