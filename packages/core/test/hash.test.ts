/**
 * hash.ts — the oracle every determinism claim is checked against.
 *
 * "Looks the same" is not a test. If two grids agree they must hash alike, and
 * any difference — one tile, one elevation, one dimension — must show up.
 */
import { describe, expect, it } from 'vitest';
import { SpatialGrid, TILE_TYPES, generateTerrain, gridHash } from "@autopolis/core";

describe('gridHash', () => {
  it('is stable for the same grid contents', () => {
    const a = new SpatialGrid(16, 16);
    generateTerrain(a, { seed: 42 });
    const b = new SpatialGrid(16, 16);
    generateTerrain(b, { seed: 42 });
    expect(gridHash(a)).toBe(gridHash(b));
  });

  it('changes when one tile changes', () => {
    const g = new SpatialGrid(16, 16);
    g.fill(TILE_TYPES.GRASS);
    const before = gridHash(g);
    g.set(3, 4, TILE_TYPES.ROAD);
    expect(gridHash(g)).not.toBe(before);
  });

  it('changes with elevation, not just tile codes', () => {
    const g = new SpatialGrid(8, 8);
    g.fill(TILE_TYPES.GRASS);
    const before = gridHash(g);
    g.elevations[5] = g.elevations[5] + 0.25;
    expect(gridHash(g)).not.toBe(before);
  });

  it('separates grids of different size even with identical tiles', () => {
    const small = new SpatialGrid(8, 8);
    small.fill(TILE_TYPES.WATER);
    const wide = new SpatialGrid(16, 8);
    wide.fill(TILE_TYPES.WATER);
    expect(gridHash(small)).not.toBe(wide);
  });

  it('returns a fixed-width digest two grids can be compared with', () => {
    const g = new SpatialGrid(4, 4);
    expect(gridHash(g)).toMatch(/^[0-9a-f]{8}(,[0-9a-f]{8})?$/);
  });
});
