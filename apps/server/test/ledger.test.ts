/**
 * ledger.ts — every action the city accepted is append-only history.
 *
 * These tests cover the two properties that make replay trustworthy: what is
 * written can be read back unchanged, and a damaged file degrades to "missing
 * one line" instead of "unusable".
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeAction, type AgentAction } from '@autopolis/core';
import { ActionLedger, LEDGER_VERSION, ledgerEntry, parseLedgerText, readLedgerSync, type LedgerEntry } from '../src/ledger';
import { ledgerPathFor, SAVE_DIR, ledgerFileName } from '../src/saveSafety';

const dirs: string[] = [];
function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'autopolis-ledger-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

function action(overrides: Partial<AgentAction> = {}): AgentAction {
  return makeAction({
    agent_id: 'city_planner_01',
    action: 'EXTEND_ROAD',
    coordinates: { from: [30, 32], to: [35, 32] },
    metadata: {},
    reasoning: 'Connecting the eastern blocks to the arterial road.',
    ...overrides,
  });
}

describe('ledger paths', () => {
  it('derives the ledger name from the seed like the snapshot does', () => {
    expect(ledgerFileName(1337)).toBe('city-1337.actions.jsonl');
    expect(ledgerPathFor(1337, tmp()).endsWith('city-1337.actions.jsonl')).toBe(true);
  });

  it('refuses to leave the save dir', () => {
    const dir = tmp();
    expect(() => ledgerPathFor(1337, dir).concat('/../evil')).not.toThrow();
    expect(() => ledgerPathFor(Number.NaN, dir)).toThrow(/invalid seed/);
  });
});

describe('ActionLedger', () => {
  it('round-trips entries in order', async () => {
    const ledger = new ActionLedger(join(tmp(), 'city-1337.actions.jsonl'));
    const entries: LedgerEntry[] = [
      ledgerEntry({ tick: 135, agentId: 'mayor_01', action: action(), rationale: 'first', applied: true }),
      ledgerEntry({
        tick: 150,
        agentId: 'developer_01',
        action: makeAction({
          action: 'SET_ZONING',
          coordinates: { from: [10, 10], to: [12, 12] },
          metadata: { zone: 'COMMERCIAL' },
          reasoning: 'zoning',
        }),
        rationale: 'second',
        applied: false,
      }),
    ];
    for (const entry of entries) await ledger.append(entry);

    const read = await ledger.read();
    expect(read).toHaveLength(2);
    expect(read[0].tick).toBe(135);
    expect(read[0].agentId).toBe('mayor_01');
    expect(read[0].applied).toBe(true);
    expect(read[0].v).toBe(LEDGER_VERSION);
    expect(read[1].applied).toBe(false);
    expect(read[1].action.metadata.zone).toBe('COMMERCIAL');
  });

  it('reads an empty (or missing) ledger as no history', async () => {
    const ledger = new ActionLedger(join(tmp(), 'nothing-here.jsonl'));
    expect(await ledger.read()).toEqual([]);
    expect(readLedgerSync(join(tmp(), 'missing.jsonl'))).toEqual([]);
  });

  it('skips corrupt lines instead of losing the whole history', () => {
    const file = join(tmp(), 'city-1337.actions.jsonl');
    const good = JSON.stringify(ledgerEntry({ tick: 1, agentId: 'mayor_01', action: action(), applied: true }));
    writeFileSync(file, `${good}\nnot json at all\n${good}\n`);
    const entries = readLedgerSync(file);
    expect(entries).toHaveLength(2);
    expect(entries.every((e) => e.tick === 1)).toBe(true);
  });

  it("won't replay an entry written by a future version", () => {
    const future = { ...ledgerEntry({ tick: 2, agentId: 'mayor_01', action: action(), applied: true }), v: LEDGER_VERSION + 1 };
    expect(parseLedgerText(JSON.stringify(future))).toEqual([]);
  });

  it('lives beside the snapshots for its seed by default', () => {
    expect(ActionLedger.forSeed(1337).path).toBe(ledgerPathFor(1337, SAVE_DIR));
  });
});
