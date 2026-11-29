/**
 * prompt.test.ts — the dominance map must be unambiguous for the model.
 *
 * Tile codes run to 12 (POWER_PLANT 10, WATER_TOWER 11, RAIL 12), so joining
 * a map row without a separator makes it unparseable: is "1011" 10+11 or
 * 1+0+1+1? Rows are now space-separated.
 */
import { describe, expect, it } from 'vitest';
import { TILE_TYPES } from '@autopolis/core';
import { World } from '../src/world';
import { userPrompt } from '../src/agents/prompt';

describe('userPrompt dominance map', () => {
  it('space-separates map codes so two-digit codes stay readable', () => {
    const w = new World(1337);
    for (let i = 0; i < 200; i++) w.step();
    const prompt = userPrompt(w.briefing());
    // The map block: 8 rows of 8 space-separated codes.
    const mapSection = prompt.split('8x8 dominance map')[1];
    expect(mapSection).toBeDefined();
    const rows = mapSection
      .split('\n')
      .slice(1, 9)
      .map((r) => r.trim())
      .filter(Boolean);
    expect(rows).toHaveLength(8);
    for (const row of rows) {
      const codes = row.split(' ');
      expect(codes).toHaveLength(8);
      for (const code of codes) {
        const n = Number(code);
        expect(Number.isInteger(n)).toBe(true);
        expect(n).toBeGreaterThanOrEqual(0);
        expect(n).toBeLessThanOrEqual(12);
      }
    }
    // No row is a bare run of digits with no separator.
    for (const row of rows) {
      expect(row).not.toMatch(/^\d{8,}$/);
    }
  });

  it('renders two-digit codes (10/11/12) as their own tokens', () => {
    // Build a briefing whose map is all rail (12) — the worst case for the
    // old join('') form, which would render "1212121212121212".
    const w = new World(1337);
    for (let i = 0; i < 200; i++) w.step();
    const briefing = w.briefing();
    briefing.map = Array.from({ length: 8 }, () => Array(8).fill(TILE_TYPES.RAIL));
    const prompt = userPrompt(briefing);
    expect(prompt).toContain('12 12 12 12 12 12 12 12');
    expect(prompt).not.toContain('12121212');
  });
});
