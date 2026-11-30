/**
 * simSpeed.ts — the simulation speed contract shared by engine and viewport.
 *
 * Speed multiplies how often the authoritative 1 Hz tick fires; it never
 * changes what a tick does. `0` means paused: the tick loop stops scheduling
 * but the world keeps its state, so resuming continues the same city instead
 * of starting a new one.
 *
 * The list is deliberately small and closed. A speed that is not one of these
 * is not "interpreted" — the caller rejects it, because a speed of 200 is a
 * typo or an attack, not a request to melt the LLM budget.
 */
export const SIM_SPEEDS = [0, 1, 2, 5] as const;

export type SimSpeed = (typeof SIM_SPEEDS)[number];

/** Wall-clock length of one tick at 1x. */
export const BASE_TICK_MS = 1000;

export const DEFAULT_SIM_SPEED: SimSpeed = 1;

/** Is this one of the speeds the protocol actually offers? */
export function isSimSpeed(value: unknown): value is SimSpeed {
  return SIM_SPEEDS.includes(value as SimSpeed);
}

/**
 * Coerce anything into a valid speed: known values pass, everything else
 * falls back to the default. Used where a missing speed should keep the city
 * running (client state), not where a bad request must be refused.
 */
export function normalizeSpeed(value: unknown): SimSpeed {
  return isSimSpeed(value) ? value : DEFAULT_SIM_SPEED;
}

/**
 * Milliseconds between ticks at this speed. `0` for paused — callers must
 * treat a non-positive result as "do not schedule" rather than "schedule
 * immediately".
 */
export function tickIntervalMs(speed: SimSpeed): number {
  if (!isSimSpeed(speed) || speed === 0) return 0;
  return Math.round(BASE_TICK_MS / speed);
}

/** Human label for HUD buttons (kept here so both sides label alike). */
export const SPEED_LABELS: Record<SimSpeed, string> = {
  0: '⏸',
  1: '1x',
  2: '2x',
  5: '5x',
};
