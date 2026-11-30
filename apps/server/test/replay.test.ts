/**
 * replay.ts — the claim "this engine is deterministic" as an assertion.
 *
 * Phase 4's promise: a run recorded to the ledger can be rebuilt tick for tick
 * without asking an LLM (or even the mock) for a single decision. The test that
 * matters is the 30-tick parity below: same seed, same recorded actions, same
 * final grid hash.
 */
import { describe, expect, it } from 'vitest';
import { gridHash, makeAction } from '@autopolis/core';
import { World } from '../src/world';
import { replayOnto, groupEntriesByTick } from '../src/replay';
import { LEDGER_VERSION, ledgerEntry, type LedgerEntry } from '../src/ledger';
import { AgentRunner } from '../src/agents/runner';
import { mockCouncil } from '../src/agents/mock';
import { personaForAgentId } from '../src/agents/personas';
import { CouncilLog } from '../src/agents/councilLog';

/** Run the real council for `turns` ticks and record everything it did. */
async function recordRun(seed: number, startTick: number, turns: number): Promise<{
  world: World;
  entries: LedgerEntry[];
  until: number;
}> {
  const world = new World(seed);
  const entries: LedgerEntry[] = [];
  world.recorder = (entry) => entries.push(entry);

  for (let i = 0; i < startTick; i++) world.step(); // reach the point where agents exist

  const council = new CouncilLog();
  const runner = new AgentRunner(
    mockCouncil().map((mock) => ({
      agentId: mock.agentId,
      persona: personaForAgentId(mock.agentId),
      decide: (b) => mock.decide(b),
      intervalTicks: 15,
      minTick: 120,
    })),
    council,
  );

  for (let turn = 0; turn < turns; turn++) {
    const due = runner.due(world);
    if (due) await runner.run(world, due);
    world.step();
  }
  return { world, entries, until: world.tick };
}

describe('replay parity', () => {
  it('rebuilds a 30-tick council run to an identical grid hash', async () => {
    const { world, entries, until } = await recordRun(1337, 120, 30);
    // Sanity: the run must actually have decided something, or the test below
    // would pass even if replay did nothing at all.
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.some((e) => e.applied)).toBe(true);

    const replayed = new World(1337);
    const outcome = replayOnto(replayed, entries, until);

    expect(replayed.tick).toBe(until);
    expect(outcome.actionsApplied).toBeGreaterThan(0);
    expect(gridHash(replayed.grid)).toBe(gridHash(world.grid));
  });

  it('does not reproduce the city when the ledger is withheld', async () => {
    const { world, until } = await recordRun(1337, 120, 30);
    const untouched = new World(1337);
    replayOnto(untouched, [], until);
    expect(gridHash(untouched.grid)).not.toBe(gridHash(world.grid));
  });

  it('skips actions the city rejected rather than inventing a success', () => {
    const entries: LedgerEntry[] = [
      ledgerEntry({
        tick: 5,
        agentId: 'city_planner_01',
        action: {
          agent_id: 'city_planner_01',
          action: 'SET_ZONING',
          coordinates: { from: [1, 1], to: [3, 3] },
          metadata: { zone: 'CASINO' }, // not a zone — the executor will refuse
          reasoning: 'bad idea',
        },
        applied: false,
      }),
    ];
    const world = new World(7);
    const outcome = replayOnto(world, entries, 10);
    expect(outcome.actionsApplied).toBe(0);
    expect(outcome.actionsSkipped).toBe(1);
  });

  it('groups several agents onto their own ticks', () => {
    const at = (tick: number, agentId: string): LedgerEntry => ({
      v: LEDGER_VERSION,
      tick,
      agentId,
      action: makeAction({ agent_id: agentId, action: 'ADJUST_TAX_RATE' }),
      rationale: '',
      applied: true,
    });
    const grouped = groupEntriesByTick([at(1, 'mayor_01'), at(2, 'developer_01'), at(2, 'city_planner_01')]);
    expect(grouped.get(1)).toHaveLength(1);
    expect(grouped.get(2)).toHaveLength(2);
  });
});
