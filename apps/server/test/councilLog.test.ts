/**
 * councilLog.ts — the bounded memory the council shares.
 *
 * Unbounded logs grow every prompt forever; empty logs make the personas
 * strangers to each other. These tests pin the cap, the ordering, and the
 * fact that a *rejected* decision still reaches the next speaker.
 */
import { describe, expect, it } from 'vitest';
import {
  COUNCIL_LOG_CAP,
  CouncilLog,
  RATIONALE_MAX,
  truncateRationale,
  type CouncilEntry,
} from '../src/agents/councilLog';

function entry(tick: number, overrides: Partial<CouncilEntry> = {}): CouncilEntry {
  return {
    tick,
    agentId: 'city_planner_01',
    persona: 'City Planner',
    rationale: 'Powering the eastern district.',
    summary: 'BUILD_STRUCTURE (30,32) [structure=POWER_PLANT]',
    applied: true,
    ...overrides,
  };
}

describe('truncateRationale', () => {
  it('collapses whitespace but keeps short text whole', () => {
    expect(truncateRationale('  fixing   the\ngrid ')).toBe('fixing the grid');
  });

  it('cuts long rationales to the prompt budget with an ellipsis', () => {
    const long = 'x'.repeat(500);
    const cut = truncateRationale(long);
    expect(cut).toHaveLength(RATIONALE_MAX);
    expect(cut.endsWith('…')).toBe(true);
  });
});

describe('CouncilLog', () => {
  it('keeps only the newest entries, oldest first', () => {
    const log = new CouncilLog();
    for (let tick = 1; tick <= COUNCIL_LOG_CAP + 4; tick++) log.record(entry(tick));
    expect(log.length).toBe(COUNCIL_LOG_CAP);
    const ticks = log.list().map((e) => e.tick);
    expect(ticks).toEqual([5, 6, 7, 8, 9]);
  });

  it('trims rationales as they are recorded', () => {
    const log = new CouncilLog();
    log.record(entry(1, { rationale: 'y'.repeat(400) }));
    expect(log.list()[0].rationale).toHaveLength(RATIONALE_MAX);
  });

  it('records rejected decisions too — knowing a failure is the point', () => {
    const log = new CouncilLog();
    log.record(entry(3, { applied: false, summary: 'invalid action: bad zone', rationale: '' }));
    expect(log.toPromptLines()[0]).toContain('REJECTED');
    expect(log.toPromptLines()[0]).toContain('invalid action');
  });

  it('renders one prompt line per entry with persona, summary and rationale', () => {
    const log = new CouncilLog();
    log.record(entry(12, { persona: 'Mayor', agentId: 'mayor_01' }));
    const lines = log.toPromptLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe(
      't12 Mayor (mayor_01): BUILD_STRUCTURE (30,32) [structure=POWER_PLANT] — "Powering the eastern district."',
    );
  });

  it('has nothing to say before anything happens', () => {
    expect(new CouncilLog().toPromptLines()).toEqual([]);
  });

  it('can be cleared (a new city starts with no memory)', () => {
    const log = new CouncilLog();
    log.record(entry(1));
    log.clear();
    expect(log.length).toBe(0);
  });
});
