/**
 * ledger.ts — the append-only record of every action the city accepted.
 *
 * Two jobs, one file. Recording: after `World.applyAction` validates an action
 * against the laws the deterministic city also obeys, the outcome is appended
 * as one JSON line. Replaying: reading those lines back lets an engine rebuild
 * the same city without an LLM in the loop at all.
 *
 * Why a sidecar `.jsonl` rather than an array inside `city-<seed>.json`:
 * snapshots are rewritten wholesale on every save, so embedding the ledger
 * means the save file grows without bound and a crash mid-write can take the
 * history with it. Append-only lines keep each write O(1), and a torn last
 * line costs exactly one action rather than the whole record.
 */
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AgentAction } from '@autopolis/core';
import { SAVE_DIR, ledgerPathFor } from './saveSafety';

/** Bump when the entry shape changes; readers refuse higher versions. */
export const LEDGER_VERSION = 1;

export interface LedgerEntry {
  v: number;
  tick: number;
  agentId: string;
  action: AgentAction;
  rationale: string;
  /** Whether the executor applied it — replay must not invent successes. */
  applied: boolean;
}

export function ledgerEntry(input: {
  tick: number;
  agentId: string;
  action: AgentAction;
  rationale?: string;
  applied: boolean;
}): LedgerEntry {
  return {
    v: LEDGER_VERSION,
    tick: input.tick,
    agentId: input.agentId,
    action: input.action,
    rationale: input.rationale ?? '',
    applied: input.applied,
  };
}

export class ActionLedger {
  /**
   * Writes are chained, never concurrent: two appends racing each other can
   * interleave half-lines. A promise queue costs nothing at 1 Hz and keeps the
   * file strictly append-ordered.
   */
  private queue: Promise<unknown> = Promise.resolve();
  private ready = false;

  constructor(readonly path: string) {}

  /** Ledger living next to the snapshots for `seed` (Phase 1 (path rules apply). */
  static forSeed(seed: number, dir: string = SAVE_DIR): ActionLedger {
    return new ActionLedger(ledgerPathFor(seed, dir));
  }

  /** Fire-and-forget append; errors are logged, never thrown into the tick. */
  append(entry: LedgerEntry): Promise<void> {
    const line = `${JSON.stringify(entry)}\n`;
    this.queue = this.queue
      .then(() => this.mkdirOnce())
      .then(() => appendFile(this.path, line, 'utf8'))
      .catch((err) => {
        // Losing a ledger line must not lose the city: say so and continue.
        console.error(`[autopolis] ledger append to ${this.path} failed:`, err);
      });
    return this.queue as Promise<void>;
  }

  private async mkdirOnce(): Promise<void> {
    if (this.ready) return;
    await mkdir(dirname(this.path), { recursive: true });
    this.ready = true;
  }

  /**
   * Read back every usable line. Blank and corrupt lines are skipped rather
   * than aborting the read: one bad line is a truncated append, and throwing
   * would make the whole replay unavailable.
   */
  async read(): Promise<LedgerEntry[]> {
    if (!existsSync(this.path)) return [];
    const raw = await readFile(this.path, 'utf8');
    return parseLedgerText(raw);
  }
}

/** Parse JSONL text into entries, skipping what cannot be trusted. */
/**
 * Synchronous read for startup: replay is wired up before the tick loop
 * exists, and a top-level await isn't worth contorting the engine for.
 */
export function readLedgerSync(path: string): LedgerEntry[] {
  if (!existsSync(path)) return [];
  return parseLedgerText(readFileSync(path, 'utf8'));
}

export function parseLedgerText(raw: string): LedgerEntry[] {
  const entries: LedgerEntry[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      entries.push(parseLedgerLine(trimmed));
    } catch {
      console.debug('[autopolis] skipping unreadable ledger line:', trimmed.slice(0, 80));
    }
  }
  return entries;
}

function parseLedgerLine(line: string): LedgerEntry {
  const parsed = JSON.parse(line) as Partial<LedgerEntry>;
  if (
    !parsed ||
    typeof parsed.tick !== 'number' ||
    typeof parsed.agentId !== 'string' ||
    !parsed.action ||
    typeof parsed.action !== 'object' ||
    typeof parsed.action.action !== 'string'
  ) {
    throw new Error('ledger line is missing required fields');
  }
  const version = typeof parsed.v === 'number' ? parsed.v : 0;
  if (version > LEDGER_VERSION) {
    throw new Error(`ledger entry version ${version} is newer than this engine (reads up to ${LEDGER_VERSION})`);
  }
  return {
    v: LEDGER_VERSION,
    tick: parsed.tick,
    agentId: parsed.agentId,
    action: parsed.action as AgentAction,
    rationale: typeof parsed.rationale === 'string' ? parsed.rationale : '',
    applied: parsed.applied === true,
  };
}
