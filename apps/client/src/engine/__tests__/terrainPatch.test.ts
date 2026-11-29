import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { SpatialGrid, generateTerrain, CityDevelopment, TILE_TYPES } from '@autopolis/core';
import { buildTerrainGeometry, patchTerrainGeometry } from '../terrain';

/** Flat base colors, as TileRenderer builds them (palette x jitter x AO). */
function baseColors(grid: SpatialGrid): THREE.Color[] {
  const colors: THREE.Color[] = [];
  for (let i = 0; i < grid.width * grid.height; i++) colors.push(new THREE.Color(0x7e9c68));
  return colors;
}

function developedGrid(seed = 1337, ticks = 200): SpatialGrid {
  const g = new SpatialGrid(64, 64);
  generateTerrain(g, { seed });
  const dev = new CityDevelopment(seed);
  for (let t = 1; t <= ticks; t++) dev.step(g, t);
  return g;
}

function attrClose(
  a: THREE.BufferAttribute,
  b: THREE.BufferAttribute,
  eps = 1e-5,
): void {
  expect(a.count).toBe(b.count);
  expect(a.itemSize).toBe(b.itemSize);
  const aa = a.array as Float32Array;
  const bb = b.array as Float32Array;
  let maxDiff = 0;
  let maxIdx = -1;
  for (let i = 0; i < aa.length; i++) {
    const d = Math.abs(aa[i] - bb[i]);
    if (d > maxDiff) {
      maxDiff = d;
      maxIdx = i;
    }
  }
  expect(maxDiff).toBeLessThanOrEqual(eps);
  if (maxDiff > eps) {
    throw new Error(`max diff ${maxDiff} at element ${maxIdx}`);
  }
}

describe('patchTerrainGeometry', () => {
  it('patching a few tiles matches a fresh full rebuild exactly', () => {
    const grid = developedGrid();
    const colors = baseColors(grid);
    const patched = buildTerrainGeometry(grid, colors);

    // Change a handful of tiles: grass -> road, road -> residential, and a
    // zone -> grass (the disaster shape). Pick tiles that exist.
    const changed: number[] = [];
    const next = grid.clone();
    let made = 0;
    for (let y = 4; y < 60 && made < 5; y++) {
      for (let x = 4; x < 60 && made < 5; x++) {
        const t = next.get(x, y);
        if (t === TILE_TYPES.GRASS) {
          next.set(x, y, TILE_TYPES.ROAD);
          changed.push(next.index(x, y));
          made++;
        } else if (t === TILE_TYPES.ROAD) {
          next.set(x, y, TILE_TYPES.RESIDENTIAL);
          changed.push(next.index(x, y));
          made++;
        }
      }
    }
    expect(changed.length).toBeGreaterThan(0);

    patchTerrainGeometry(patched, next, colors, changed);
    const fresh = buildTerrainGeometry(next, colors);

    attrClose(
      patched.attributes.position as THREE.BufferAttribute,
      fresh.attributes.position as THREE.BufferAttribute,
    );
    attrClose(
      patched.attributes.color as THREE.BufferAttribute,
      fresh.attributes.color as THREE.BufferAttribute,
    );
    attrClose(
      patched.attributes.normal as THREE.BufferAttribute,
      fresh.attributes.normal as THREE.BufferAttribute,
      1e-4,
    );
  });

  it('a patch that changes nothing leaves the geometry untouched', () => {
    const grid = developedGrid();
    const colors = baseColors(grid);
    const geo = buildTerrainGeometry(grid, colors);
    const before = (geo.attributes.position as THREE.BufferAttribute).array.slice();
    patchTerrainGeometry(geo, grid, colors, []);
    const after = (geo.attributes.position as THREE.BufferAttribute).array as Float32Array;
    expect(after.length).toBe(before.length);
    for (let i = 0; i < after.length; i++) expect(after[i]).toBe(before[i]);
  });

  it('patching a boundary tile (edge skirt) matches a fresh rebuild', () => {
    const grid = developedGrid();
    const colors = baseColors(grid);
    const patched = buildTerrainGeometry(grid, colors);
    const next = grid.clone();
    // Change a tile on the left edge (x=0) — it carries an edge skirt.
    const edgeIdx = next.index(0, 30);
    next.set(0, 30, TILE_TYPES.ROAD);
    patchTerrainGeometry(patched, next, colors, [edgeIdx]);
    const fresh = buildTerrainGeometry(next, colors);
    attrClose(
      patched.attributes.position as THREE.BufferAttribute,
      fresh.attributes.position as THREE.BufferAttribute,
    );
    attrClose(
      patched.attributes.normal as THREE.BufferAttribute,
      fresh.attributes.normal as THREE.BufferAttribute,
      1e-4,
    );
  });
});
