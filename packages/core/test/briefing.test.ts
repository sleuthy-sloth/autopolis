/**
 * briefing.ts hotspots — turning "coverage is 60%" into "go here".
 *
 * The 8x8 dominance map is deliberately coarse; agents could not aim at it
 * without arithmetic they kept getting wrong. Hotspots carry exact coordinates
 * so a model can copy them straight into its action.
 */
import { describe, expect, it } from 'vitest';
import {
  BRIEFING_GRID,
  MAX_HOTSPOTS,
  SpatialGrid,
  TILE_TYPES,
  buildBriefing,
  findHotspots,
  type CityStats,
} from '@autopolis/core';

const SIZE = 16; // small enough to reason about, still multi-block at 8x8

function stats(overrides: Partial<CityStats> = {}): CityStats {
  return {
    zones: { residential: 0, commercial: 0, industrial: 0 },
    infrastructure: { roadTiles: 0, railTiles: 0, powerPlants: 0, waterTowers: 0, roadComponents: 1 },
    population: 0,
    powerCoverage: 0,
    waterCoverage: 0,
    roadComponents: 1,
    ...overrides,
  } as CityStats;
}

/** All-zero coverage: nothing on this grid is served. */
function unserved(size = SIZE) {
  return { power: new Float32Array(size * size), water: new Float32Array(size * size) };
}

describe('findHotspots', () => {
  it('finds nothing when the grid is empty', () => {
    expect(findHotspots(new SpatialGrid(SIZE, SIZE), unserved())).toEqual([]);
  });

  it('reports unpowered homes at the centroid of the affected tiles', () => {
    // 32 wide ⇒ briefing blocks are 4x4, so this 3x3 patch is one cluster.
    const grid = new SpatialGrid(32, 32);
    for (let y = 8; y <= 10; y++) for (let x = 8; x <= 10; x++) grid.set(x, y, TILE_TYPES.RESIDENTIAL);

    const hotspots = findHotspots(grid, unserved(32));
    const cluster = hotspots.find((h) => h.kind === 'unpowered_residential');
    expect(cluster).toBeDefined();
    expect([cluster!.x, cluster!.y]).toEqual([9, 9]);
    expect(cluster!.note).toContain('9 homes');
    expect(cluster!.severity).toBeGreaterThan(0);
    expect(cluster!.severity).toBeLessThanOrEqual(0.9);
  });

  it('ignores homes that already have power', () => {
    const grid = new SpatialGrid(SIZE, SIZE);
    grid.set(3, 3, TILE_TYPES.RESIDENTIAL);
    const coverage = unserved();
    coverage.power[3 * SIZE + 3] = 1;
    expect(findHotspots(grid, coverage).some((h) => h.kind === 'unpowered_residential')).toBe(false);
  });

  it('separates power gaps from water gaps on the same tiles', () => {
    const grid = new SpatialGrid(SIZE, SIZE);
    for (let y = 5; y <= 6; y++) for (let x = 5; x <= 6; x++) grid.set(x, y, TILE_TYPES.RESIDENTIAL);
    const coverage = unserved();
    coverage.power.fill(1); // power is fine everywhere
    const hotspots = findHotspots(grid, coverage);
    expect(hotspots.some((h) => h.kind === 'unpowered_residential')).toBe(false);
    expect(hotspots.some((h) => h.kind === 'water_gap')).toBe(true);
  });

  it('spots a road that leads nowhere', () => {
    const grid = new SpatialGrid(SIZE, SIZE);
    for (let x = 2; x <= 6; x++) grid.set(x, 8, TILE_TYPES.ROAD);
    const tip = findHotspots(grid, unserved()).find((h) => h.kind === 'road_dead_end');
    // Both ends of the road qualify; the scan order puts (2,8) first.
    expect(tip).toBeDefined();
    expect(tip!.y).toBe(8);
    expect([2, 6]).toContain(tip!.x);
    expect(tip!.note).toContain('road');
  });

  it('never returns more than the cap, worst first', () => {
    const grid = new SpatialGrid(SIZE, SIZE);
    // Residential in every briefing block, plus plenty of roads.
    for (let by = 0; by < BRIEFING_GRID; by++) {
      for (let bx = 0; bx < BRIEFING_GRID; bx++) {
        const x = bx * 2;
        const y = by * 2;
        grid.set(x, y, TILE_TYPES.RESIDENTIAL);
        grid.set(x, y + 1, TILE_TYPES.ROAD);
      }
    }
    const hotspots = findHotspots(grid, unserved());
    expect(hotspots.length).toBeLessThanOrEqual(MAX_HOTSPOTS);
    for (let i = 1; i < hotspots.length; i++) {
      expect(hotspots[i - 1].severity).toBeGreaterThanOrEqual(hotspots[i].severity);
    }
  });

  it('is deterministic for the same grid', () => {
    const grid = new SpatialGrid(SIZE, SIZE);
    grid.set(4, 4, TILE_TYPES.RESIDENTIAL);
    expect(findHotspots(grid, unserved())).toEqual(findHotspots(grid, unserved()));
  });
});

describe('buildBriefing', () => {
  it('carries hotspots computed with coverage, and none without it', () => {
    const grid = new SpatialGrid(SIZE, SIZE);
    grid.set(7, 7, TILE_TYPES.RESIDENTIAL);
    const withCoverage = buildBriefing(grid, stats(), 1000, 9, [], 10, unserved());
    expect(withCoverage.hotspots.length).toBeGreaterThan(0);
    const without = buildBriefing(grid, stats(), 1000, 9, [], 10);
    expect(without.hotspots.every((h) => h.kind !== 'unpowered_residential')).toBe(true);
  });
});
