import { describe, expect, it } from 'vitest';
import {
  BASE_TICK_MS,
  DEFAULT_SIM_SPEED,
  SIM_SPEEDS,
  SPEED_LABELS,
  isSimSpeed,
  normalizeSpeed,
  tickIntervalMs,
} from '../src/simSpeed';

describe('sim speed contract', () => {
  it('offers pause plus three multipliers', () => {
    expect(SIM_SPEEDS).toEqual([0, 1, 2, 5]);
    expect(Object.keys(SPEED_LABELS)).toHaveLength(SIM_SPEEDS.length);
  });

  it('recognises only its own speeds', () => {
    expect(isSimSpeed(0)).toBe(true);
    expect(isSimSpeed(5)).toBe(true);
    for (const bad of [3, 4, -1, 1.5, NaN, '5', null, undefined, {}]) {
      expect(isSimSpeed(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('normalises junk back to the default rather than trusting it', () => {
    expect(normalizeSpeed(2)).toBe(2);
    expect(normalizeSpeed('5')).toBe(DEFAULT_SIM_SPEED);
    expect(normalizeSpeed(undefined)).toBe(DEFAULT_SIM_SPEED);
    expect(normalizeSpeed(1000)).toBe(DEFAULT_SIM_SPEED);
  });

  it('scales the tick interval, and paused means "do not schedule"', () => {
    expect(tickIntervalMs(1)).toBe(BASE_TICK_MS);
    expect(tickIntervalMs(2)).toBe(500);
    expect(tickIntervalMs(5)).toBe(200);
    expect(tickIntervalMs(0)).toBe(0);
  });
});
