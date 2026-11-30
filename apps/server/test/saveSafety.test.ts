/**
 * saveSafety — the gate every snapshot path has to walk through.
 * These inputs are the ones that turn into directory traversal when a path is
 * built by string concatenation instead of derived from an integer seed.
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  SEED_MAX,
  checkSeed,
  isSnapshotFileName,
  requireSeed,
  resolveInside,
  savePathFor,
  snapshotFileName,
} from '../src/saveSafety';

describe('checkSeed', () => {
  it('accepts integers in range', () => {
    expect(checkSeed(0)).toEqual({ ok: true, seed: 0 });
    expect(checkSeed(1337)).toEqual({ ok: true, seed: 1337 });
    expect(checkSeed(SEED_MAX)).toEqual({ ok: true, seed: SEED_MAX });
  });

  it('rejects values that are not integers', () => {
    for (const bad of [1.5, NaN, Infinity, -Infinity]) {
      expect(checkSeed(bad).ok, String(bad)).toBe(false);
    }
  });

  it('rejects out-of-range and non-numeric values', () => {
    for (const bad of [-1, SEED_MAX + 1, 2 ** 40, '1337', '1e3', null, undefined, {}, []]) {
      expect(checkSeed(bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it('rejects string seeds even when they coerce cleanly', () => {
    // Number('1337') === 1337, but accepting it would reopen string-shape
    // input ("../../etc/passwd" → NaN, " 12 " → 12) at the path boundary.
    expect(checkSeed('1337' as unknown as number).ok).toBe(false);
  });

  it('names the reason so the WS layer can reply with it', () => {
    expect(checkSeed(NaN)).toMatchObject({ ok: false, reason: 'seed is NaN' });
    expect(checkSeed(-5)).toMatchObject({ ok: false, reason: expect.stringContaining('out of range') });
  });

  it('requireSeed throws with the same wording', () => {
    expect(() => requireSeed('../../etc/passwd')).toThrow(/invalid seed/);
    expect(requireSeed(42)).toBe(42);
  });
});

describe('path containment', () => {
  const dir = mkdtempSync(join(tmpdir(), 'autopolis-safety-'));

  it('derives the filename from the seed rather than taking one', () => {
    expect(snapshotFileName(1337)).toBe('city-1337.json');
    expect(() => snapshotFileName(1.5)).toThrow(/invalid seed/);
  });

  it('keeps the resolved snapshot inside the save dir', () => {
    const path = savePathFor(1337, dir);
    expect(path).toBe(join(resolve(dir), 'city-1337.json'));
    expect(path.startsWith(resolve(dir))).toBe(true);
  });

  it('refuses traversal, absolute paths, and null bytes', () => {
    for (const escape of ['../outside.json', '../../etc/passwd', '/etc/passwd', 'a/../../b.json', 'x\0.json']) {
      expect(() => resolveInside(dir, escape), escape).toThrow();
    }
  });

  it('accepts nested paths that stay inside', () => {
    expect(resolveInside(dir, 'nested', 'city-1.json')).toBe(join(resolve(dir), 'nested', 'city-1.json'));
  });

  it('only recognises filenames it could have produced', () => {
    expect(isSnapshotFileName('city-1337.json')).toBe(true);
    expect(isSnapshotFileName('city-1337.json.tmp')).toBe(false);
    expect(isSnapshotFileName('.env')).toBe(false);
    expect(isSnapshotFileName('../city-1337.json')).toBe(false);
  });

  it('cleans up its temp dir', () => {
    rmSync(dir, { recursive: true, force: true });
  });
});
