import { describe, expect, it } from 'vitest';
import { World } from '../src/world';
import { makeAction, TILE_TYPES, BRIEFING_GRID } from '@autopolis/core';
import { generateCityEvents, districtName, type EventState } from '../src/events';

function worldAt(ticks: number): World {
  const w = new World(1337);
  for (let i = 0; i < ticks; i++) w.step();
  return w;
}

describe('World agent integration', () => {
  it('debits treasury and logs events on applied actions', () => {
    const w = worldAt(130); // city exists, treasury accruing
    const before = w.treasury;
    const r = w.applyAction(
      makeAction({
        agent_id: 'city_planner_01',
        action: 'SET_ZONING',
        coordinates: { from: [30, 30], to: [31, 31] },
        metadata: { zone: 'RESIDENTIAL' },
        reasoning: 'test',
      }),
    );
    expect(r.ok).toBe(true);
    expect(w.treasury).toBeLessThan(before);
    expect(w.events.length).toBeGreaterThan(0);
    expect(w.events[0]).toContain('city_planner_01');
  });

  it('records failed actions without charging', () => {
    const w = worldAt(130);
    const before = w.treasury;
    const r = w.applyAction(
      makeAction({
        agent_id: 'city_planner_01',
        action: 'SET_ZONING',
        coordinates: { from: [0, 0], to: [1, 1] },
        metadata: { zone: 'CASINO' },
      }),
    );
    expect(r.ok).toBe(false);
    expect(w.treasury).toBe(before);
    expect(w.events[0]).toContain('invalid zone');
  });

  it('rejects actions the treasury cannot afford and changes nothing', () => {
    // Fresh world (tick 0): the centre tile is undeveloped land, so the only
    // reason this build can fail is the treasury.
    const w = new World(1337);
    w.treasury = 50; // a structure costs 200
    const r = w.applyAction(
      makeAction({
        agent_id: 'city_planner_01',
        action: 'BUILD_STRUCTURE',
        coordinates: { from: [32, 32], to: [0, 0] },
        metadata: { structure: 'POWER_PLANT' },
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.message).toContain('insufficient treasury');
    expect(w.treasury).toBe(50);
    expect(w.grid.get(32, 32)).not.toBe(TILE_TYPES.POWER_PLANT);
  });

  it('treasury never goes negative on a large zoning', () => {
    const w = worldAt(130);
    w.treasury = 100; // a 10×10 zoning costs 500
    const r = w.applyAction(
      makeAction({
        agent_id: 'city_planner_01',
        action: 'SET_ZONING',
        coordinates: { from: [30, 30], to: [39, 39] },
        metadata: { zone: 'RESIDENTIAL' },
      }),
    );
    expect(r.ok).toBe(false);
    expect(w.treasury).toBe(100);
    expect(w.treasury).toBeGreaterThanOrEqual(0);
  });

  it('applies tax rate changes', () => {
    const w = worldAt(10);
    w.applyAction(
      makeAction({
        agent_id: 'mayor',
        action: 'ADJUST_TAX_RATE',
        coordinates: { from: [0, 0], to: [0, 0] },
        metadata: { tax_rate: 14 },
      }),
    );
    expect(w.taxRate).toBe(14);
  });

  it('infrastructure upgrades extend power range', () => {
    const w = worldAt(130);
    w.applyAction(
      makeAction({
        agent_id: 'city_planner_01',
        action: 'BUILD_STRUCTURE',
        coordinates: { from: [32, 32], to: [0, 0] },
        metadata: { structure: 'POWER_PLANT' },
      }),
    );
    const before = w.briefing().stats.powerCoverage;
    w.applyAction(
      makeAction({
        agent_id: 'city_planner_01',
        action: 'UPGRADE_INFRASTRUCTURE',
        coordinates: { from: [0, 0], to: [0, 0] },
        metadata: { target: 'power' },
      }),
    );
    expect(w.briefing().stats.powerCoverage).toBeGreaterThanOrEqual(before);
  });

  it('builds a valid briefing with a coarse map', () => {
    const w = worldAt(200);
    const b = w.briefing();
    expect(b.map).toHaveLength(BRIEFING_GRID);
    expect(b.map[0]).toHaveLength(BRIEFING_GRID);
    expect(b.width).toBe(64);
    expect(b.height).toBe(64);
    expect(b.tick).toBe(200);
    expect(b.seed).toBe(1337);
    expect(typeof b.treasury).toBe('number');
  });

  it('accrues tax income as population grows', () => {
    const w = new World(1337);
    const start = w.treasury;
    for (let i = 0; i < 300; i++) w.step();
    expect(w.treasury).toBeGreaterThan(start);
  });

  it('clears save metadata when replacing a city with a new seed', () => {
    const w = new World(1337);
    w.lastSavedTick = 42;
    w.lastSavedAt = '2026-09-29T12:00:00Z';
    w.reset();
    expect(w.lastSavedTick).toBeNull();
    expect(w.lastSavedAt).toBeNull();
    expect(w.stateMessage().lastSavedTick).toBeNull();
  });

  it('resets the city ledger on reset', () => {
    const w = worldAt(200);
    w.applyAction(
      makeAction({
        agent_id: 'x',
        action: 'ADJUST_TAX_RATE',
        coordinates: { from: [0, 0], to: [0, 0] },
        metadata: { tax_rate: 20 },
      }),
    );
    w.reset();
    expect(w.treasury).toBe(1000);
    expect(w.taxRate).toBe(9);
    expect(w.events).toHaveLength(0);
  });

  it('agent roads join the road graph', () => {
    const w = worldAt(130);
    w.applyAction(
      makeAction({
        agent_id: 'city_planner_01',
        action: 'EXTEND_ROAD',
        coordinates: { from: [32, 24], to: [32, 30] },
      }),
    );
    // 32,24 is on the inner ring; the corridor connects to it.
    expect(w.grid.get(32, 30)).toBe(TILE_TYPES.ROAD);
  });

  it('god actions flow through the same contract and read as God in the feed', () => {
    const w = worldAt(130);
    w.applyAction(
      makeAction({
        agent_id: 'god',
        action: 'SET_ZONING',
        coordinates: { from: [30, 34], to: [32, 36] },
        metadata: { zone: 'RESIDENTIAL' },
        reasoning: 'god-mode directive',
      }),
    );
    expect(w.grid.get(31, 35)).toBe(TILE_TYPES.RESIDENTIAL);
    expect(w.events[0]).toContain('🏛 God');
  });

  it('logs treasury grants', () => {
    const w = worldAt(10);
    const before = w.treasury;
    w.logEvent('🏛 God: treasury boosted by 1,000¤');
    w.treasury += 1000;
    expect(w.treasury).toBe(before + 1000);
    expect(w.events[0]).toContain('boosted');
  });

  it('sets weather with newsroom flavor', () => {
    const w = worldAt(10);
    expect(w.setWeather('storm')).toBe(true);
    expect(w.weather).toBe('storm');
    expect(w.events[0]).toContain('⛈');
    expect(w.setWeather('blizzard')).toBe(false);
    expect(w.weather).toBe('storm');
  });

  it('disasters destroy buildings, cost treasury, and hit the news', () => {
    const w = worldAt(200); // city with zones
    const before = w.treasury;
    const destroyedBefore = w.grid.types.filter(
      (t) => t === TILE_TYPES.RESIDENTIAL || t === TILE_TYPES.COMMERCIAL || t === TILE_TYPES.INDUSTRIAL,
    ).length;
    expect(w.disaster('fire')).toBe(true);
    const destroyedAfter = w.grid.types.filter(
      (t) => t === TILE_TYPES.RESIDENTIAL || t === TILE_TYPES.COMMERCIAL || t === TILE_TYPES.INDUSTRIAL,
    ).length;
    expect(destroyedAfter).toBeLessThan(destroyedBefore);
    expect(w.treasury).toBeLessThan(before);
    expect(w.events[0]).toContain('🔥');
    expect(w.disaster('tornado')).toBe(false);
  });

  it('records telemetry history across ticks', () => {
    const w = new World(1337);
    for (let i = 0; i < 50; i++) w.step();
    expect(w.history.length).toBe(50);
    expect(w.history[49].tick).toBe(50);
    expect(typeof w.history[10].population).toBe('number');
  });
});

describe('deterministic reset and disasters', () => {
  it('reset(seed) uses the supplied seed', () => {
    const w = new World(1337);
    w.reset(4242);
    expect(w.seed).toBe(4242);
    expect(w.tick).toBe(0);
    expect(w.grid.seed).toBe(4242);
  });

  it('a bare reset advances to the next seed in sequence, never at random', () => {
    const w = new World(1337);
    w.reset();
    expect(w.seed).toBe(1338);
    w.reset();
    expect(w.seed).toBe(1339);
  });

  it('reset with an invalid seed falls back to the deterministic next seed', () => {
    const w = new World(1337);
    w.reset(NaN);
    expect(w.seed).toBe(1338);
    w.reset(-5);
    expect(w.seed).toBe(1339);
    w.reset(1_000_000_000);
    expect(w.seed).toBe(1340);
  });

  it('reset is replayable: same seed in, identical world out', () => {
    const a = new World(1337);
    const b = new World(1337);
    a.reset(4242);
    b.reset(4242);
    expect(a.grid.equals(b.grid)).toBe(true);
    expect(a.seed).toBe(b.seed);
  });

  it('the same disaster on identical worlds destroys the same tiles', () => {
    const a = worldAt(200);
    const b = worldAt(200);
    expect(a.disaster('fire')).toBe(true);
    expect(b.disaster('fire')).toBe(true);
    expect(a.grid.equals(b.grid)).toBe(true);
  });

  it('different disasters on the same tick do not share one damage pattern', () => {
    const a = worldAt(200);
    const b = worldAt(200);
    expect(a.disaster('fire')).toBe(true);
    expect(b.disaster('earthquake')).toBe(true);
    // Same (seed, tick) used to re-seed both from one stream, so fire and
    // earthquake destroyed the identical tiles. The kind salt breaks that.
    expect(a.grid.equals(b.grid)).toBe(false);
  });
});

describe('city events', () => {
  const base: EventState = {
    population: 90,
    powerPlants: 1,
    waterTowers: 1,
    powerCoverage: 0.3,
    waterCoverage: 0.3,
    roadComponents: 2,
    railTiles: 0,
    treasury: 500,
  };

  it('announces population milestones', () => {
    const events = generateCityEvents(base, { ...base, population: 120 });
    expect(events.some((e) => e.includes('Population passes 100'))).toBe(true);
  });

  it('announces new infrastructure and rail launch', () => {
    const events = generateCityEvents(base, { ...base, powerPlants: 2, railTiles: 12 });
    expect(events.some((e) => e.includes('new power plant'))).toBe(true);
    expect(events.some((e) => e.includes('Commuter rail'))).toBe(true);
  });

  it('announces coverage and connectivity breakthroughs', () => {
    const events = generateCityEvents(base, {
      ...base,
      powerCoverage: 0.6,
      waterCoverage: 0.55,
      roadComponents: 1,
    });
    expect(events.some((e) => e.includes('50%'))).toBe(true);
    expect(events.some((e) => e.includes('fully connected'))).toBe(true);
  });

  it('announces treasury thresholds', () => {
    const events = generateCityEvents(base, { ...base, treasury: 2500 });
    expect(events.some((e) => e.includes('2,000'))).toBe(true);
  });

  it('is quiet when nothing notable changes', () => {
    expect(generateCityEvents(base, { ...base, population: 91 })).toHaveLength(0);
  });

  it('names districts by compass from center', () => {
    expect(districtName(32, 32, 64, 64)).toBe('downtown');
    expect(districtName(60, 32, 64, 64)).toBe('the east district');
    expect(districtName(32, 60, 64, 64)).toBe('the south district');
    expect(districtName(2, 2, 64, 64)).toBe('the northwest district');
  });
});

describe('delta messages', () => {
  it('delta after a full state carries only the tiles that changed', () => {
    const world = new World(1337);
    const full = world.stateMessage();
    const base = world.grid.clone();
    // Advance until the grid mutates, then diff.
    let changed = false;
    for (let i = 0; i < 40 && !changed; i++) changed = world.step();
    expect(changed).toBe(true);
    const delta = world.deltaMessage() as {
      type: string;
      baseTick: number;
      tick: number;
      tiles: [number, number, number][];
    };
    expect(delta.type).toBe('world:delta');
    expect(delta.baseTick).toBe((full as { tick: number }).tick);
    expect(delta.tick).toBe(world.tick);
    expect(delta.tiles.length).toBeGreaterThan(0);
    expect(delta.tiles.length).toBeLessThan(4096);
    // Applying the delta to the base reconstructs the current grid.
    const patched = base.clone();
    patched.patch(delta.tiles);
    expect(patched.equals(world.grid)).toBe(true);
  });

  it('a no-change tick produces an empty tile list', () => {
    const world = new World(1337);
    world.stateMessage();
    // Force a tick that does not mutate the grid (step until a quiet tick).
    let delta: { tiles: unknown[] } | null = null;
    for (let i = 0; i < 60; i++) {
      const changed = world.step();
      if (!changed) {
        delta = world.deltaMessage() as { tiles: unknown[] };
        break;
      }
      world.deltaMessage(); // keep the base current while hunting for a quiet tick
    }
    expect(delta).not.toBeNull();
    expect(delta!.tiles).toHaveLength(0);
  });

  it('50 consecutive deltas reconstruct the grid byte-identically', () => {
    // The whole point of delta sync: a client that patches 50 deltas onto its
    // base must end up with exactly the grid a fresh full sync would have
    // delivered. Any drift here shows up as corrupted terrain in the viewport.
    const live = new World(4242);
    for (let i = 0; i < 220; i++) live.step(); // past the first growth waves

    const initial = live.stateMessage() as {
      grid: { types: number[]; elevations: number[] };
    };
    const clientTypes = [...initial.grid.types];
    const clientElevations = [...initial.grid.elevations];

    for (let i = 0; i < 50; i++) {
      live.step();
      const delta = live.deltaMessage() as { type: string; tiles: [number, number, number][] };
      expect(delta.type).toBe('world:delta');
      for (const [index, type, elevation] of delta.tiles) {
        clientTypes[index] = type;
        clientElevations[index] = elevation;
      }
    }

    const full = live.stateMessage() as {
      grid: { types: number[]; elevations: number[] };
    };
    expect(clientTypes).toEqual(full.grid.types);
    expect(clientElevations).toEqual(full.grid.elevations);
  });

  it('delta falls back to a full state when there is no base (fresh world, after reset)', () => {
    const world = new World(1337);
    // No stateMessage sent yet — no base snapshot.
    const first = world.deltaMessage();
    expect(first.type).toBe('world:state');
    // After a reset the base is cleared, so the next delta is a full state.
    world.reset(4242);
    const afterReset = world.deltaMessage();
    expect(afterReset.type).toBe('world:state');
    // Once a full state has been sent, deltas resume.
    world.stateMessage();
    world.step();
    expect(world.deltaMessage().type).toBe('world:delta');
  });

  it('resource diffs are a small subset of the coverage arrays', () => {
    const world = new World(1337);
    world.stateMessage();
    let changed = false;
    for (let i = 0; i < 40 && !changed; i++) changed = world.step();
    expect(changed).toBe(true);
    const delta = world.deltaMessage() as {
      resources: { power: [number, number][]; water: [number, number][] };
    };
    // A power/water change touches a neighbourhood, not the whole grid.
    expect(delta.resources.power.length).toBeLessThan(4096);
    expect(delta.resources.water.length).toBeLessThan(4096);
  });
});
