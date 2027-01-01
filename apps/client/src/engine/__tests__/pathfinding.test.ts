/**
 * pathfinding.test.ts — the client routing layer.
 *
 * jsdom has no Worker, so every test here exercises the synchronous fallback
 * PathService ships with; the role→finder mapping it uses is the same one the
 * A* worker imports, which is what keeps the two from drifting apart.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { SpatialGrid, TILE_TYPES, type GridPoint } from '@autopolis/core';
import { pathForRole } from '../pathForRole';
import { PathService } from '../pathService';
import { CityLife } from '../entities';

function roadGrid(): SpatialGrid {
  const g = new SpatialGrid(12, 12);
  for (let x = 1; x <= 10; x++) g.set(x, 6, TILE_TYPES.ROAD);
  g.set(3, 3, TILE_TYPES.RESIDENTIAL);
  g.set(9, 9, TILE_TYPES.COMMERCIAL);
  g.set(2, 2, TILE_TYPES.WATER);
  g.set(3, 2, TILE_TYPES.WATER);
  return g;
}

describe('pathForRole', () => {
  it('routes cars on roads and citizens over terrain', () => {
    const grid = roadGrid();
    const car = pathForRole(grid, 'car', { x: 1, y: 6 }, { x: 10, y: 6 });
    expect(car).not.toBeNull();
    expect(car!.every(p => grid.get(p.x, p.y) === TILE_TYPES.ROAD)).toBe(true);

    const citizen = pathForRole(grid, 'citizen', { x: 3, y: 3 }, { x: 9, y: 9 });
    expect(citizen).not.toBeNull();
    expect(citizen![0]).toEqual({ x: 3, y: 3 });
    expect(citizen![citizen!.length - 1]).toEqual({ x: 9, y: 9 });
  });

  it('answers null when the role cannot make the trip', () => {
    const grid = roadGrid();
    // The water tiles connect to nothing else — no shipping route.
    expect(pathForRole(grid, 'ship', { x: 2, y: 2 }, { x: 9, y: 9 })).toBeNull();
    // No rails at all.
    expect(pathForRole(grid, 'train', { x: 1, y: 6 }, { x: 10, y: 6 })).toBeNull();
  });
});

describe('PathService (sync fallback)', () => {
  it('resolves routes and reports that no worker is backing it', async () => {
    const service = new PathService();
    expect(service.workerBacked).toBe(false); // jsdom
    service.setGrid(roadGrid());
    const outcome = service.request('car', { x: 1, y: 6 }, { x: 10, y: 6 });
    expect(outcome).not.toBe('defer');
    const path = await (outcome as Promise<GridPoint[] | null>);
    expect(path![0]).toEqual({ x: 1, y: 6 });
    expect(path![path!.length - 1]).toEqual({ x: 10, y: 6 });
  });

  it('defers once the per-frame budget is spent, then resumes next frame', async () => {
    const service = new PathService({ syncPathsPerFrame: 1 });
    service.setGrid(roadGrid());
    const first = service.request('citizen', { x: 3, y: 3 }, { x: 9, y: 9 });
    expect(first).not.toBe('defer');
    expect(service.request('citizen', { x: 3, y: 3 }, { x: 4, y: 3 })).toBe('defer');
    service.beginFrame(); // new frame — budget restored
    const third = service.request('citizen', { x: 3, y: 3 }, { x: 4, y: 3 });
    expect(third).not.toBe('defer');
    await Promise.all([first, third].map(o => o as Promise<GridPoint[] | null>));
  });

  it('defers rather than computing before any world is known', () => {
    const service = new PathService();
    expect(service.request('citizen', { x: 0, y: 0 }, { x: 1, y: 1 })).toBe('defer');
  });
});

describe('CityLife on the sync path fallback', () => {
  it('spawns walkers once their routes resolve', async () => {
    const grid = new SpatialGrid(20, 20);
    for (let x = 2; x <= 17; x++) grid.set(x, 9, TILE_TYPES.RESIDENTIAL);
    for (let x = 2; x <= 17; x++) grid.set(x, 11, TILE_TYPES.COMMERCIAL);
    const life = new CityLife(new THREE.Scene(), grid);
    // Pending citizens become walkers once their A* route resolves.
    for (let i = 0; i < 8; i++) life.update(0.016);
    await new Promise(resolve => setTimeout(resolve, 0));
    const report = life.report();
    expect(report.citizens).toBeGreaterThan(0);
  });
});
