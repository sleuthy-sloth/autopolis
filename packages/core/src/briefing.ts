/**
 * briefing.ts — the compressed city view that agents reason over.
 *
 * A 4,096-cell grid would blow an LLM context window; instead agents get a
 * coarse 8×8 dominance map + aggregate stats + treasury + recent events.
 * Same seed ⇒ same briefing, so agent runs stay replayable.
 */
import { SpatialGrid } from './grid';
import { TILE_NAMES, TILE_TYPES } from './tiles';
import type { CityStats } from './resources';

export const BRIEFING_GRID = 8;

/** How many hotspots a briefing carries — enough to aim, few enough to read. */
export const MAX_HOTSPOTS = 3;

/** Coverage fraction at or above which a tile counts as served. */
const SERVED = 0.5;

export type HotspotKind = 'unpowered_residential' | 'water_gap' | 'road_dead_end';

export interface Hotspot {
  /** Exact full-grid coordinates — the agent aims at these, not a block. */
  x: number;
  y: number;
  kind: HotspotKind;
  /** 0..1, how pressing this is compared with the other hotspots. */
  severity: number;
  /** One short human sentence; also what reaches the prompt. */
  note: string;
}

/** Optional resource coverage grids, used to find what the city is missing. */
export interface Coverage {
  power: ArrayLike<number>;
  water: ArrayLike<number>;
}

export interface CityBriefing {
  tick: number;
  seed: number;
  biome: string;
  width: number;
  height: number;
  stats: CityStats;
  treasury: number;
  taxRate: number;
  /** BRIEFING_GRID × BRIEFING_GRID dominance map: tile code per block. */
  map: number[][];
  /** Exact-coordinate problems to aim at, worst first. Empty when all is well. */
  hotspots: Hotspot[];
  recentEvents: string[];
}

/** Coarse dominance map: the most common tile code in each block. */
function dominanceMap(grid: SpatialGrid): number[][] {
  const { width, height } = grid;
  const bs = Math.max(1, Math.ceil(width / BRIEFING_GRID));
  const map: number[][] = [];
  for (let by = 0; by < BRIEFING_GRID; by++) {
    const row: number[] = [];
    for (let bx = 0; bx < BRIEFING_GRID; bx++) {
      const counts = new Map<number, number>();
      for (let y = by * bs; y < Math.min((by + 1) * bs, height); y++) {
        for (let x = bx * bs; x < Math.min((bx + 1) * bs, width); x++) {
          const t = grid.get(x, y);
          counts.set(t, (counts.get(t) ?? 0) + 1);
        }
      }
      let best = 0;
      let bestCount = -1;
      for (const [code, count] of counts) {
        if (count > bestCount) {
          best = code;
          bestCount = count;
        }
      }
      row.push(best);
    }
    map.push(row);
  }
  return map;
}

export function buildBriefing(
  grid: SpatialGrid,
  stats: CityStats,
  treasury: number,
  taxRate: number,
  recentEvents: string[],
  tick: number,
  coverage?: Coverage,
): CityBriefing {
  return {
    tick,
    seed: grid.seed,
    biome: grid.biome,
    width: grid.width,
    height: grid.height,
    stats,
    treasury,
    taxRate,
    map: dominanceMap(grid),
    hotspots: findHotspots(grid, coverage),
    recentEvents: recentEvents.slice(-5),
  };
}

/**
 * The city's worst problems, at exact coordinates.
 *
 * The 8×8 map tells an agent *roughly* where the city is; hotspots tell it
 * which cell to act on. Clusters are grouped into briefing blocks so three
 * neighbouring unlit houses read as one problem, and the reported point is the
 * centroid of the tiles actually affected — never a block corner the agent has
 * to convert back.
 */
export function findHotspots(grid: SpatialGrid, coverage?: Coverage): Hotspot[] {
  const found: Hotspot[] = [];

  if (coverage) {
    for (const cluster of unservedClusters(grid, TILE_TYPES.RESIDENTIAL, coverage.power)) {
      found.push({
        ...cluster,
        kind: 'unpowered_residential',
        note: `${cluster.count} homes without power`,
      });
    }
    for (const cluster of unservedClusters(grid, TILE_TYPES.RESIDENTIAL, coverage.water)) {
      found.push({
        ...cluster,
        kind: 'water_gap',
        note: `${cluster.count} homes without water`,
      });
    }
  }

  for (const tip of roadDeadEnds(grid, MAX_HOTSPOTS)) {
    found.push({ ...tip, kind: 'road_dead_end', note: 'a road that leads nowhere' });
  }

  return found.sort((a, b) => b.severity - a.severity).slice(0, MAX_HOTSPOTS);
}

/** Worst unserved clusters of one tile type: { centroid, count, severity }. */
function unservedClusters(
  grid: SpatialGrid,
  type: number,
  field: ArrayLike<number>,
): Array<{ x: number; y: number; count: number; severity: number }> {
  const { width, height } = grid;
  const bs = Math.max(1, Math.ceil(width / BRIEFING_GRID));
  const blocks = new Map<string, { sx: number; sy: number; count: number }>();

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (grid.get(x, y) !== type) continue;
      if (field[i] >= SERVED) continue;
      const key = `${Math.floor(x / bs)},${Math.floor(y / bs)}`;
      const block = blocks.get(key) ?? { sx: 0, sy: 0, count: 0 };
      block.sx += x;
      block.sy += y;
      block.count += 1;
      blocks.set(key, block);
    }
  }

  const clusters = [...blocks.values()].map((b) => ({
    x: Math.round(b.sx / b.count),
    y: Math.round(b.sy / b.count),
    count: b.count,
    severity: 0,
  }));
  if (clusters.length === 0) return [];
  const worst = Math.max(...clusters.map((c) => c.count));
  // Severity is relative to the worst cluster and capped low enough that a
  // dead-end road never outranks a district in the dark.
  return clusters
    .map((c) => ({ ...c, severity: Math.min(0.9, 0.5 + 0.4 * (c.count / worst)) }))
    .sort((a, b) => b.count - a.count);
}

/** Road tiles with exactly one road/rail neighbour: the network's frayed ends. */
function roadDeadEnds(grid: SpatialGrid, limit: number): Array<{ x: number; y: number; severity: number }> {
  const { width, height } = grid;
  const passable = new Set<number>([TILE_TYPES.ROAD, TILE_TYPES.RAIL]);
  const ends: Array<{ x: number; y: number; severity: number }> = [];
  for (let y = 0; y < height && ends.length < limit; y++) {
    for (let x = 0; x < width && ends.length < limit; x++) {
      if (!passable.has(grid.get(x, y))) continue;
      let neighbours = 0;
      if (x > 0 && passable.has(grid.get(x - 1, y))) neighbours += 1;
      if (x + 1 < width && passable.has(grid.get(x + 1, y))) neighbours += 1;
      if (y > 0 && passable.has(grid.get(x, y - 1))) neighbours += 1;
      if (y + 1 < height && passable.has(grid.get(x, y + 1))) neighbours += 1;
      if (neighbours === 1) ends.push({ x, y, severity: 0.25 });
    }
  }
  return ends;
}

/** Human-readable legend line for the map (name:code). */
export function briefingLegend(): string {
  return Object.entries(TILE_NAMES)
    .map(([code, name]) => `${name}:${code}`)
    .join(' ');
}
