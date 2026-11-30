/**
 * saveSafety.ts — the only place in the codebase allowed to turn a value into
 * a snapshot path.
 *
 * Snapshots live in `AUTOPOLIS_SAVE_DIR` as `city-<seed>.json` and a seed is
 * always an integer (see AGENTS.md §2.6). The dangerous inputs — `../`,
 * absolute paths, null bytes, floats, `NaN`, 2^40, or a free-form slug — must
 * be rejected *before* anything touches the filesystem, and the joined path is
 * re-checked to land inside the save dir. Two independent gates, because the
 * second one is what saves us the day a caller passes a filename by mistake.
 */
import { basename, relative, resolve, sep } from 'node:path';

/** Seeds are unsigned integers below one billion (matches World.reset). */
export const SEED_MIN = 0;
export const SEED_MAX = 999_999_999;

/** Snapshot directory — `data/` under cwd by default. */
export const SAVE_DIR = resolve(process.env.AUTOPOLIS_SAVE_DIR ?? 'data');

export type SeedCheck = { ok: true; seed: number } | { ok: false; reason: string };

/**
 * Validate anything a client or an env var can hand us as a seed.
 * Only finite integers in [SEED_MIN, SEED_MAX] survive; strings are rejected
 * outright rather than coerced, because `Number('1e9')` and
 * `Number(' 1337 ')` are exactly the kind of surprise that becomes a path.
 */
export function checkSeed(value: unknown): SeedCheck {
  if (typeof value !== 'number') {
    return { ok: false, reason: 'seed must be a number' };
  }
  if (!Number.isInteger(value)) {
    return { ok: false, reason: Number.isNaN(value) ? 'seed is NaN' : 'seed must be an integer' };
  }
  if (value < SEED_MIN || value > SEED_MAX) {
    return { ok: false, reason: `seed out of range (${SEED_MIN}..${SEED_MAX})` };
  }
  return { ok: true, seed: value };
}

/** Throwing variant for startup/bootstrap paths where there is no reply channel. */
export function requireSeed(value: unknown): number {
  const check = checkSeed(value);
  if (!check.ok) throw new Error(`invalid seed: ${check.reason}`);
  return check.seed;
}

/**
 * Join `segments` onto `dir` and prove the result is still inside `dir`.
 * Throws rather than returning a half-sanitised path: a caller that ignores
 * the failure would be back to trusting input.
 */
export function resolveInside(dir: string, ...segments: string[]): string {
  const base = resolve(dir);
  const target = resolve(base, ...segments);
  if (target === base || target.startsWith(base + sep)) {
    // A NUL byte would be truncated by the syscall boundary and silently open
    // a different file than the one we just checked.
    if (target.includes('\0')) throw new Error('path contains a null byte');
    return target;
  }
  throw new Error(`resolved path escapes the save directory (${relative(base, target)})`);
}

/** Filename for a seed's snapshot. The name is derived here, never supplied. */
export function snapshotFileName(seed: number): string {
  return `city-${requireSeed(seed)}.json`;
}

/** Absolute snapshot path for a seed, verified to sit inside `dir`. */
export function savePathFor(seed: number, dir: string = SAVE_DIR): string {
  return resolveInside(dir, snapshotFileName(seed));
}

/** Filename for a seed's append-only action ledger (Phase 4 replay source). */
export function ledgerFileName(seed: number): string {
  return `city-${requireSeed(seed)}.actions.jsonl`;
}

/**
 * Absolute ledger path for a seed, verified to sit inside `dir`.
 * Same two gates as the snapshot path: derived filename, containment check.
 */
export function ledgerPathFor(seed: number, dir: string = SAVE_DIR): string {
  return resolveInside(dir, ledgerFileName(seed));
}

/**
 * Is this filename one we could have written? Used when scanning the save dir
 * so a stray `city-<seed>.json.tmp` or a hand-edited file is not mistaken for
 * a snapshot.
 */
export function isSnapshotFileName(name: string): boolean {
  if (basename(name) !== name || name.includes('\0')) return false;
  const match = /^city-(\d{1,10})\.json$/.exec(name);
  if (!match) return false;
  return checkSeed(Number(match[1])).ok;
}
