/**
 * entities.test.ts — CityLife path-cache ownership.
 *
 * Regression test for the train path-cache bug: `pathFor` used to hand out
 * the cached array itself, and trains reverse their path in place when they
 * reach the end of the line (`tr.path.reverse()` in stepTrains). That mutated
 * the cache, so the next train (or walker) looking up the same route got the
 * reversed path — and reversing it back flipped the cache again. The fix:
 * `pathFor` returns a copy, so the cache owns its arrays and callers own
 * theirs.
 *
 * Runs on the synchronous path-service fallback (jsdom has no Worker), which
 * is the same role→finder mapping the A* worker uses.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { SpatialGrid, TILE_TYPES, type GridPoint } from '@autopolis/core';
import { CityLife } from '../entities';

type PathFor = (
  role: 'train',
  from: GridPoint,
  to: GridPoint,
) => Promise<GridPoint[] | null | undefined>;

function railGrid(): SpatialGrid {
  const g = new SpatialGrid(20, 20);
  for (let y = 8; y <= 10; y++) {
    for (let x = 2; x <= 17; x++) g.set(x, y, TILE_TYPES.RAIL);
  }
  return g;
}

describe('CityLife path cache', () => {
  it('hands out a copy, so reversing one train path never corrupts the cache', async () => {
    const life = new CityLife(new THREE.Scene(), railGrid());
    const pathFor = (life as unknown as { pathFor: PathFor }).pathFor.bind(life);
    const from = { x: 2, y: 9 };
    const to = { x: 17, y: 9 };

    // First lookup computes + caches; second is a cache hit.
    const first = await pathFor('train', from, to);
    const second = await pathFor('train', from, to);
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    // Same route, but independent arrays — not the same object.
    expect(second).not.toBe(first);
    expect(second).toEqual(first);

    // A train reaching the end reverses its own path in place.
    first!.reverse();

    // The second train's path is untouched, and a fresh cache lookup still
    // returns the original (uncorrupted) route.
    expect(second![0]).toEqual(from);
    expect(second![second!.length - 1]).toEqual(to);
    const third = await pathFor('train', from, to);
    expect(third).not.toBeNull();
    expect(third![0]).toEqual(from);
    expect(third![third!.length - 1]).toEqual(to);
    expect(third).toEqual(second);
  });

  it('answers null when no route exists for the role', async () => {
    const life = new CityLife(new THREE.Scene(), railGrid());
    const pathFor = (life as unknown as { pathFor: PathFor }).pathFor.bind(life);
    const reachable = await pathFor('train', { x: 2, y: 9 }, { x: 17, y: 9 });
    expect(reachable).not.toBeNull();
    // Rails do not reach (5,5) — a train cannot route there.
    const nowhere = await pathFor('train', { x: 2, y: 9 }, { x: 5, y: 5 });
    expect(nowhere).toBeNull();
  });
});
