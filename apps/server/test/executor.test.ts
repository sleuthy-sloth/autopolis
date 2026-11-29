import { describe, expect, it } from 'vitest';
import { SpatialGrid, TILE_TYPES, makeAction } from '@autopolis/core';
import { ActionExecutor } from '../src/agents/executor';

function emptyGrid(): SpatialGrid {
  return new SpatialGrid(20, 20);
}

describe('ActionExecutor', () => {
  it('paves a Manhattan road corridor and charges per tile', () => {
    const g = emptyGrid();
    const ex = new ActionExecutor(g);
    const r = ex.execute(
      makeAction({
        agent_id: 'p',
        action: 'EXTEND_ROAD',
        coordinates: { from: [5, 5], to: [9, 7] },
      }),
    );
    expect(r.ok).toBe(true);
    expect(r.cost).toBe(70); // 5 horizontal + 2 vertical tiles × 10
    expect(g.get(5, 5)).toBe(TILE_TYPES.ROAD);
    expect(g.get(9, 7)).toBe(TILE_TYPES.ROAD);
    expect(g.get(9, 6)).toBe(TILE_TYPES.ROAD); // vertical leg
  });

  it('rejects out-of-bounds roads', () => {
    const ex = new ActionExecutor(emptyGrid());
    const r = ex.execute(
      makeAction({
        agent_id: 'p',
        action: 'EXTEND_ROAD',
        coordinates: { from: [5, 5], to: [99, 7] },
      }),
    );
    expect(r.ok).toBe(false);
  });

  it('zones only developable tiles', () => {
    const g = emptyGrid();
    g.set(6, 6, TILE_TYPES.WATER);
    g.set(7, 6, TILE_TYPES.FOREST);
    const ex = new ActionExecutor(g);
    const r = ex.execute(
      makeAction({
        agent_id: 'p',
        action: 'SET_ZONING',
        coordinates: { from: [5, 5], to: [8, 8] },
        metadata: { zone: 'RESIDENTIAL' },
      }),
    );
    expect(r.ok).toBe(true);
    expect(g.get(5, 5)).toBe(TILE_TYPES.RESIDENTIAL);
    expect(g.get(7, 6)).toBe(TILE_TYPES.RESIDENTIAL); // forest cleared
    expect(g.get(6, 6)).toBe(TILE_TYPES.WATER); // water untouched
    expect(r.cost).toBe(75); // 15 zoned tiles × 5 (16 in region − 1 water)
  });

  it('rejects unknown zones', () => {
    const ex = new ActionExecutor(emptyGrid());
    const r = ex.execute(
      makeAction({
        agent_id: 'p',
        action: 'SET_ZONING',
        coordinates: { from: [0, 0], to: [1, 1] },
        metadata: { zone: 'CASINO' },
      }),
    );
    expect(r.ok).toBe(false);
  });

  it('builds structures on land but not water or roads', () => {
    const g = emptyGrid();
    g.set(3, 3, TILE_TYPES.WATER);
    const ex = new ActionExecutor(g);
    const ok = ex.execute(
      makeAction({
        agent_id: 'p',
        action: 'BUILD_STRUCTURE',
        coordinates: { from: [5, 5], to: [0, 0] },
        metadata: { structure: 'POWER_PLANT' },
      }),
    );
    expect(ok.ok).toBe(true);
    expect(g.get(5, 5)).toBe(TILE_TYPES.POWER_PLANT);
    const bad = ex.execute(
      makeAction({
        agent_id: 'p',
        action: 'BUILD_STRUCTURE',
        coordinates: { from: [3, 3], to: [0, 0] },
        metadata: { structure: 'WATER_TOWER' },
      }),
    );
    expect(bad.ok).toBe(false);
  });

  it('validates tax rate bounds', () => {
    const ex = new ActionExecutor(emptyGrid());
    expect(
      ex.execute(
        makeAction({
          agent_id: 'p',
          action: 'ADJUST_TAX_RATE',
          coordinates: { from: [0, 0], to: [0, 0] },
          metadata: { tax_rate: 12 },
        }),
      ).ok,
    ).toBe(true);
    expect(
      ex.execute(
        makeAction({
          agent_id: 'p',
          action: 'ADJUST_TAX_RATE',
          coordinates: { from: [0, 0], to: [0, 0] },
          metadata: { tax_rate: 99 },
        }),
      ).ok,
    ).toBe(false);
  });

  it('rejects zoning regions larger than the area cap', () => {
    const g = new SpatialGrid(30, 30);
    const ex = new ActionExecutor(g);
    const r = ex.execute(
      makeAction({
        agent_id: 'p',
        action: 'SET_ZONING',
        coordinates: { from: [0, 0], to: [20, 20] }, // 21×21 = 441 tiles > 400
        metadata: { zone: 'RESIDENTIAL' },
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.message).toContain('too large');
    // Nothing was zoned — the rejection happens before any mutation.
    expect(g.get(0, 0)).toBe(TILE_TYPES.GRASS);
    expect(g.get(10, 10)).toBe(TILE_TYPES.GRASS);
  });

  it('rejects zoning with out-of-bounds endpoints', () => {
    const ex = new ActionExecutor(emptyGrid()); // 20×20
    const r = ex.execute(
      makeAction({
        agent_id: 'p',
        action: 'SET_ZONING',
        coordinates: { from: [0, 0], to: [25, 25] },
        metadata: { zone: 'RESIDENTIAL' },
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.message).toContain('out of bounds');
  });

  it('rejects a structure the treasury cannot afford and changes nothing', () => {
    const g = emptyGrid();
    const ex = new ActionExecutor(g, 100); // structure costs 200
    const r = ex.execute(
      makeAction({
        agent_id: 'p',
        action: 'BUILD_STRUCTURE',
        coordinates: { from: [5, 5], to: [0, 0] },
        metadata: { structure: 'POWER_PLANT' },
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.message).toContain('insufficient treasury');
    expect(g.get(5, 5)).toBe(TILE_TYPES.GRASS);
  });

  it('rejects a road the treasury cannot afford and paves nothing', () => {
    const g = emptyGrid();
    const ex = new ActionExecutor(g, 50); // 5-tile road costs 50+; use a longer one
    const r = ex.execute(
      makeAction({
        agent_id: 'p',
        action: 'EXTEND_ROAD',
        coordinates: { from: [2, 2], to: [12, 2] },
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.message).toContain('insufficient treasury');
    expect(g.get(2, 2)).toBe(TILE_TYPES.GRASS);
    expect(g.get(12, 2)).toBe(TILE_TYPES.GRASS);
  });

  it('rejects a zoning the treasury cannot afford and zones nothing', () => {
    const g = emptyGrid();
    const ex = new ActionExecutor(g, 40); // 3×3 region costs 45
    const r = ex.execute(
      makeAction({
        agent_id: 'p',
        action: 'SET_ZONING',
        coordinates: { from: [5, 5], to: [7, 7] },
        metadata: { zone: 'RESIDENTIAL' },
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.message).toContain('insufficient treasury');
    expect(g.get(5, 5)).toBe(TILE_TYPES.GRASS);
    expect(g.get(7, 7)).toBe(TILE_TYPES.GRASS);
  });

  it('allows an affordable action when a treasury is supplied', () => {
    const g = emptyGrid();
    const ex = new ActionExecutor(g, 500);
    const r = ex.execute(
      makeAction({
        agent_id: 'p',
        action: 'BUILD_STRUCTURE',
        coordinates: { from: [5, 5], to: [0, 0] },
        metadata: { structure: 'POWER_PLANT' },
      }),
    );
    expect(r.ok).toBe(true);
    expect(r.cost).toBe(200);
    expect(g.get(5, 5)).toBe(TILE_TYPES.POWER_PLANT);
  });
});
