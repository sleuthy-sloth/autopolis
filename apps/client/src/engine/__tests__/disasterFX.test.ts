import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { SpatialGrid, TILE_TYPES, type TileType } from '@autopolis/core';
import { DisasterFX, findDisasterDamage } from '../DisasterFX';

function gridWith(tiles: [number, number, TileType][]): SpatialGrid {
  const g = new SpatialGrid(8, 8);
  for (const [x, y, type] of tiles) g.set(x, y, type);
  return g;
}

describe('findDisasterDamage', () => {
  it('is empty when nothing changed', () => {
    const a = gridWith([[2, 2, TILE_TYPES.RESIDENTIAL]]);
    const b = gridWith([[2, 2, TILE_TYPES.RESIDENTIAL]]);
    expect(findDisasterDamage(a, b)).toEqual([]);
  });

  it('is empty for normal development (grass becoming road or zone)', () => {
    const a = gridWith([]);
    const b = gridWith([
      [2, 2, TILE_TYPES.ROAD],
      [3, 3, TILE_TYPES.RESIDENTIAL],
    ]);
    expect(findDisasterDamage(a, b)).toEqual([]);
  });

  it('finds built tiles that became grass', () => {
    const a = gridWith([
      [2, 2, TILE_TYPES.RESIDENTIAL],
      [3, 2, TILE_TYPES.COMMERCIAL],
      [4, 2, TILE_TYPES.ROAD],
      [5, 5, TILE_TYPES.GRASS],
    ]);
    const b = gridWith([
      [2, 2, TILE_TYPES.GRASS],
      [3, 2, TILE_TYPES.GRASS],
      [4, 2, TILE_TYPES.ROAD],
      [5, 5, TILE_TYPES.GRASS],
    ]);
    expect(findDisasterDamage(a, b)).toEqual([
      { x: 2, y: 2 },
      { x: 3, y: 2 },
    ]);
  });

  it('ignores grass that stays grass and non-built types becoming grass', () => {
    const a = gridWith([
      [1, 1, TILE_TYPES.GRASS],
      [2, 2, TILE_TYPES.FOREST],
      [3, 3, TILE_TYPES.SAND],
    ]);
    const b = gridWith([
      [1, 1, TILE_TYPES.GRASS],
      [2, 2, TILE_TYPES.GRASS],
      [3, 3, TILE_TYPES.GRASS],
    ]);
    expect(findDisasterDamage(a, b)).toEqual([]);
  });
});

describe('DisasterFX', () => {
  it('fire adds a light and particles, then cleans them up', () => {
    const scene = new THREE.Scene();
    const fx = new DisasterFX(scene);
    fx.trigger('fire', new THREE.Vector3(0, 0.5, 0));
    // A point light plus two particle bursts (embers + smoke).
    expect(scene.children.filter((c) => c instanceof THREE.PointLight)).toHaveLength(1);
    expect(scene.children.filter((c) => c instanceof THREE.Points)).toHaveLength(2);
    // Advance past the longest effect; everything is removed.
    fx.update(4);
    expect(scene.children.filter((c) => c instanceof THREE.PointLight)).toHaveLength(0);
    expect(scene.children.filter((c) => c instanceof THREE.Points)).toHaveLength(0);
    fx.dispose();
  });

  it('earthquake returns a decaying shake offset, then zero', () => {
    const scene = new THREE.Scene();
    const fx = new DisasterFX(scene);
    fx.trigger('earthquake', new THREE.Vector3(0, 0, 0));
    const first = fx.update(0.1);
    expect(first.length()).toBeGreaterThan(0);
    const later = fx.update(0.4);
    expect(later.length()).toBeLessThanOrEqual(first.length());
    fx.update(1);
    expect(fx.update(0.1).length()).toBe(0);
    fx.dispose();
  });

  it('flood adds an expanding ring, then removes it', () => {
    const scene = new THREE.Scene();
    const fx = new DisasterFX(scene);
    fx.trigger('flood', new THREE.Vector3(1, 0.3, -1));
    const rings = scene.children.filter((c) => c instanceof THREE.Mesh);
    expect(rings).toHaveLength(1);
    const before = (rings[0] as THREE.Mesh).scale.x;
    fx.update(0.5);
    expect((rings[0] as THREE.Mesh).scale.x).toBeGreaterThan(before);
    fx.update(2.5);
    expect(scene.children.filter((c) => c instanceof THREE.Mesh)).toHaveLength(0);
    fx.dispose();
  });

  it('dispose clears everything even mid-effect', () => {
    const scene = new THREE.Scene();
    const fx = new DisasterFX(scene);
    fx.trigger('fire', new THREE.Vector3(0, 0.5, 0));
    fx.trigger('flood', new THREE.Vector3(0, 0.3, 0));
    fx.trigger('earthquake', new THREE.Vector3(0, 0, 0));
    fx.dispose();
    expect(scene.children).toHaveLength(0);
  });
});
