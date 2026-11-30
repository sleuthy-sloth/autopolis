/**
 * snapshotVersion — schema migrations and rejections for saved cities.
 * A save file is untrusted input: it may be a pre-versioning file, a future
 * file from a newer engine, or plain garbage someone dropped in data/.
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { World, parseSaveFile } from '../src/world';
import {
  LEGACY_VERSION,
  SAVE_FILE_VERSION,
  SnapshotVersionError,
  migrateSnapshot,
} from '../src/snapshotVersion';

/** A minimal but shape-valid snapshot: 2x2 grid, no optional extras. */
function rawSave(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: SAVE_FILE_VERSION,
    savedAt: '2026-01-01T00:00:00.000Z',
    savedTick: 5,
    seed: 1337,
    tick: 5,
    treasury: 1000,
    taxRate: 9,
    weather: 'clear',
    events: [],
    history: [],
    grid: {
      width: 2,
      height: 2,
      seed: 1337,
      biome: 'island',
      types: [1, 2, 3, 4],
      elevations: [0, 0.1, 0.2, 0.3],
    },
    powerRange: 8,
    waterRange: 8,
    ...overrides,
  };
}

/** Write `data` as JSON to a temp file and return its path. */
function tempSaveFile(name: string, data: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'autopolis-snapshot-'));
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(data, null, 2));
  // The dir is intentionally left behind on failure so the dump can be read;
  // tests that pass clean it up themselves.
  cleanupDirs.push(dir);
  return path;
}
const cleanupDirs: string[] = [];
function cleanup(): void {
  while (cleanupDirs.length) rmSync(cleanupDirs.pop() as string, { recursive: true, force: true });
}

describe('migrateSnapshot', () => {
  it('upgrades an unversioned legacy save to the current version', () => {
    const legacy = rawSave();
    delete legacy.version;
    const migrated = migrateSnapshot(legacy);
    expect(migrated.version).toBe(SAVE_FILE_VERSION);
    expect(migrated.seed).toBe(1337);
    expect(migrated.grid.types).toEqual([1, 2, 3, 4]);
    expect(LEGACY_VERSION).toBeLessThan(SAVE_FILE_VERSION);
  });

  it('passes a current-version save through untouched', () => {
    expect(migrateSnapshot(rawSave())).toMatchObject({ version: SAVE_FILE_VERSION, tick: 5 });
  });

  it('rejects a future version by name instead of failing later', () => {
    try {
      migrateSnapshot(rawSave({ version: SAVE_FILE_VERSION + 1 }));
      expect.unreachable('a future save should never load');
    } catch (err) {
      expect(err).toBeInstanceOf(SnapshotVersionError);
      expect((err as SnapshotVersionError).code).toBe('future-version');
      expect((err as SnapshotVersionError).found).toBe(SAVE_FILE_VERSION + 1);
      expect((err as Error).message).toContain('upgrade autopolis');
    }
  });

  it('rejects non-objects and non-JSON payloads', () => {
    for (const bad of [null, 42, 'nope', []]) {
      expect(() => migrateSnapshot(bad), JSON.stringify(bad)).toThrow(SnapshotVersionError);
    }
  });

  it('rejects saves missing grid, seed, or tick', () => {
    const noGrid = rawSave();
    delete noGrid.grid;
    const noSeed = rawSave();
    delete noSeed.seed;
    try {
      migrateSnapshot(noGrid);
      expect.unreachable('missing grid');
    } catch (err) {
      expect((err as SnapshotVersionError).code).toBe('missing-fields');
    }
    expect(() => migrateSnapshot(noSeed)).toThrow(SnapshotVersionError);
  });

  it('rejects a grid whose arrays do not match its dimensions', () => {
    const short = rawSave();
    (short.grid as Record<string, unknown>).types = [1, 2, 3];
    expect(() => migrateSnapshot(short)).toThrow(/must hold 4 tiles/);
    expect(() => migrateSnapshot(rawSave({ grid: { width: 0, height: 2, types: [], elevations: [] } }))).toThrow(
      /invalid grid dimensions/,
    );
  });

  it('rejects a version field that is not a version number', () => {
    expect(() => migrateSnapshot(rawSave({ version: 'one' }))).toThrow(SnapshotVersionError);
    expect(() => migrateSnapshot(rawSave({ version: -1 }))).toThrow(SnapshotVersionError);
  });
});

describe('parseSaveFile', () => {
  it('reads a legacy (unversioned) file from disk and adopts it', () => {
    const world = new World(1337);
    for (let i = 0; i < 5; i++) world.step();
    const legacy = world.serialize() as unknown as Record<string, unknown>;
    delete legacy.version; // exactly what a pre-versioning engine wrote
    const path = tempSaveFile('city-1337.json', legacy);

    const loaded = World.loadFromFile(path);
    expect(loaded).not.toBeNull();
    expect(loaded?.seed).toBe(1337);
    expect(loaded?.tick).toBe(world.tick);
    cleanup();
  });

  it('turns corrupt JSON into a coded error rather than a SyntaxError', () => {
    const dir = mkdtempSync(join(tmpdir(), 'autopolis-corrupt-'));
    const path = join(dir, 'city-1337.json');
    writeFileSync(path, '{ not json at all');
    try {
      parseSaveFile(path);
      expect.unreachable('corrupt file should not parse');
    } catch (err) {
      expect(err).toBeInstanceOf(SnapshotVersionError);
      expect((err as SnapshotVersionError).code).toBe('not-a-snapshot');
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it('still loads current-version saves written by serialize()', () => {
    const world = new World(99);
    for (let i = 0; i < 3; i++) world.step();
    const path = tempSaveFile('city-99.json', world.serialize());
    const parsed = parseSaveFile(path);
    expect(parsed.version).toBe(SAVE_FILE_VERSION);
    expect(parsed.tick).toBe(world.tick);
    cleanup();
  });
});
