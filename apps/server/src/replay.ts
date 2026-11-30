/**
 * replay.ts — rebuild a city from its ledger instead of from an LLM.
 *
 * The council's decisions are already recorded (see ledger.ts). Replay walks a
 * fresh world forward one tick at a time and re-applies the recorded action at
 * the exact tick it happened. If the engine is deterministic — and the whole
 * point of the core is that it is — the resulting grid hashes identically to
 * the run that produced the ledger. That turns "trust me, it's deterministic"
 * into an assertion.
 */
import type { AgentAction } from '@autopolis/core';
import type { LedgerEntry } from './ledger';
import type { World } from './world';

export interface ReplayOutcome {
  ticks: number;
  actionsApplied: number;
  actionsSkipped: number;
}

/** Group entries by the tick they belong to, preserving file order. */
export function groupEntriesByTick(entries: readonly LedgerEntry[]): Map<number, LedgerEntry[]> {
  const byTick = new Map<number, LedgerEntry[]>();
  for (const entry of entries) {
    const bucket = byTick.get(entry.tick);
    if (bucket) bucket.push(entry);
    else byTick.set(entry.tick, [entry]);
  }
  return byTick;
}

/**
 * Step `world` to `untilTick`, re-applying the ledger on the way.
 *
 * Only *applied* actions are replayed: the ledger also records rejects, and
 * re-running those would make replay stricter than the original run rather
 * than equal to it. Several entries can share a tick (the council is three
 * agents), so each tick drains its whole bucket in recorded order.
 */
export function replayOnto(
  world: World,
  entries: readonly LedgerEntry[],
  untilTick: number,
): ReplayOutcome {
  const byTick = groupEntriesByTick(entries);
  let actionsApplied = 0;
  let actionsSkipped = 0;

  while (world.tick < untilTick) {
    world.step();
    for (const entry of byTick.get(world.tick) ?? []) {
      if (!entry.applied) {
        actionsSkipped += 1;
        continue;
      }
      const action: AgentAction = { ...entry.action, agent_id: entry.agentId };
      const result = world.applyAction(action);
      if (result.ok) actionsApplied += 1;
      else actionsSkipped += 1;
    }
  }

  return { ticks: world.tick, actionsApplied, actionsSkipped };
}
