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
import { retryPrompt, systemPrompt, userPrompt } from '../src/agents/prompt';
import { PERSONAS } from '../src/agents/personas';
import { CouncilLog } from '../src/agents/councilLog';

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


describe('persona mandates in the system prompt', () => {
  it('tells each persona what it is accountable for', () => {
    for (const persona of PERSONAS) {
      const prompt = systemPrompt(persona.agentId, persona);
      expect(prompt).toContain(persona.title);
      expect(prompt).toContain(persona.agentId);
      for (const priority of persona.priorities) expect(prompt).toContain(priority);
    }
  });

  it('still works without a persona (legacy single-agent callers)', () => {
    expect(systemPrompt('city_planner_01')).toContain('City Planner agent');
  });
});

describe('hotspots in the user prompt', () => {
  it('names exact coordinates instead of leaving the model to convert blocks', () => {
    const w = new World(1337);
    for (let i = 0; i < 240; i++) w.step();
    const prompt = userPrompt(w.briefing());
    expect(prompt).toContain('HOTSPOTS');
    for (const hotspot of w.briefing().hotspots) {
      expect(prompt).toContain(`(${hotspot.x},${hotspot.y})`);
      expect(prompt).toContain(hotspot.kind);
    }
  });

  it('says so plainly when there is nothing to fix', () => {
    const w = new World(1337);
    const prompt = userPrompt(w.briefing());
    if (w.briefing().hotspots.length === 0) expect(prompt).toContain('HOTSPOTS: none');
  });
});

describe('council log in the user prompt', () => {
  it('shows the other members what was just decided', () => {
    const w = new World(1337);
    const log = new CouncilLog();
    log.record({
      tick: 130,
      agentId: 'mayor_01',
      persona: 'Mayor',
      rationale: 'Treasury first.',
      summary: 'ADJUST_TAX_RATE (0,0) [tax_rate=11]',
      applied: true,
    });
    const prompt = userPrompt(w.briefing(), log.toPromptLines());
    expect(prompt).toContain('COUNCIL LOG');
    expect(prompt).toContain('t130 Mayor');
    expect(prompt).toContain('ADJUST_TAX_RATE');
  });

  it('omits the section entirely before anything has happened', () => {
    expect(userPrompt(new World(1).briefing(), [])).not.toContain('COUNCIL LOG');
  });
});

describe('retryPrompt', () => {
  it('quotes the validator errors and the rejected coordinates back', () => {
    const prompt = retryPrompt({
      issues: [{ path: 'coordinates.from', message: 'expected array, received string' }],
      coordinates: { from: [99, -3] },
      width: 64,
      height: 64,
    });
    expect(prompt).toContain('REJECTED');
    expect(prompt).toContain('coordinates.from: expected array, received string');
    expect(prompt).toContain('from=[99, -3]');
    expect(prompt).toContain('0-63');
  });

  it('still tells the model the bounds when no coordinates arrived', () => {
    const prompt = retryPrompt({ issues: [{ path: '(root)', message: 'missing' }], width: 32, height: 32 });
    expect(prompt).toContain('VALIDATOR ERRORS');
    expect(prompt).toContain('0-31');
    expect(prompt).not.toContain('REJECTED COORDINATES');
  });
});

});
