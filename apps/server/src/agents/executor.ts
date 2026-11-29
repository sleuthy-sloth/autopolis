/**
 * executor.ts — applies Zod-validated agent actions to the grid.
 *
 * Placement rules are shared with CityDevelopment (isDevelopableType /
 * isPavableType / core-flatten semantics), so agent-built roads and zones obey
 * the same laws as the deterministic city.
 *
 * Safety: every mutating action is affordability-checked BEFORE it touches the
 * grid (two-pass: count the tiles that would change, check the cost against
 * the treasury, then apply). A rejected action leaves no partial mutation
 * behind. When no treasury is supplied (tests, dry runs) the check is skipped.
 */
import {
  SpatialGrid,
  TILE_TYPES,
  isDevelopableType,
  isPavableType,
  ZONE_TYPES,
  STRUCTURE_TYPES,
  type AgentAction,
  type TileType,
} from '@autopolis/core';

export interface ExecutionResult {
  ok: boolean;
  message: string;
  cost: number;
  changed: boolean;
}

export const ACTION_COSTS: Record<string, number> = {
  EXTEND_ROAD: 10, // per tile
  SET_ZONING: 5, // per tile
  BUILD_STRUCTURE: 200,
  UPGRADE_INFRASTRUCTURE: 300,
  ADJUST_TAX_RATE: 0,
};

/** Largest zoning region an action may cover (20×20 tiles). Bounds the cost
 *  of a single SET_ZONING to MAX_ZONE_AREA × 5 = 2,000¤ and keeps one
 *  malicious or mistaken action from scanning an unbounded rectangle. */
export const MAX_ZONE_AREA = 400;

const ZONE_MAP: Record<string, TileType> = {
  RESIDENTIAL: TILE_TYPES.RESIDENTIAL,
  COMMERCIAL: TILE_TYPES.COMMERCIAL,
  INDUSTRIAL: TILE_TYPES.INDUSTRIAL,
};

const STRUCTURE_MAP: Record<string, TileType> = {
  POWER_PLANT: TILE_TYPES.POWER_PLANT,
  WATER_TOWER: TILE_TYPES.WATER_TOWER,
};

export class ActionExecutor {
  /**
   * @param grid the world grid to mutate.
   * @param treasury optional treasury balance. When supplied, actions whose
   *   cost exceeds it are rejected BEFORE any tile is mutated.
   */
  constructor(
    private readonly grid: SpatialGrid,
    private readonly treasury?: number,
  ) {}

  execute(action: AgentAction): ExecutionResult {
    switch (action.action) {
      case 'EXTEND_ROAD':
        return this.extendRoad(action);
      case 'SET_ZONING':
        return this.setZoning(action);
      case 'BUILD_STRUCTURE':
        return this.buildStructure(action);
      case 'UPGRADE_INFRASTRUCTURE':
        return this.upgradeInfrastructure();
      case 'ADJUST_TAX_RATE':
        return this.adjustTaxRate(action);
      default:
        return { ok: false, message: `unknown action ${action.action}`, cost: 0, changed: false };
    }
  }

  /** True when the action's cost is affordable (or no treasury is tracked). */
  private canAfford(cost: number): boolean {
    return this.treasury === undefined || cost <= this.treasury;
  }

  /** Rejection result for an unaffordable action. */
  private insufficient(cost: number, what: string): ExecutionResult {
    return {
      ok: false,
      message: `insufficient treasury: ${what} costs ${cost}¤ but treasury is ${this.treasury}¤`,
      cost: 0,
      changed: false,
    };
  }

  /** Straight (Manhattan) road corridor from → to. */
  private extendRoad(action: AgentAction): ExecutionResult {
    const [[x1, y1], [x2, y2]] = [action.coordinates.from, action.coordinates.to];
    if (!this.inGrid(x1, y1) || !this.inGrid(x2, y2)) {
      return { ok: false, message: `coordinates out of bounds (${x1},${y1})→(${x2},${y2})`, cost: 0, changed: false };
    }
    // Pass 1 — collect the tiles that would actually be paved (no mutation).
    // The corner tile is visited by both legs of the L, so dedupe by index.
    const seen = new Set<number>();
    const tiles: Array<[number, number]> = [];
    const collect = (x: number, y: number): void => {
      const idx = y * this.grid.width + x;
      if (
        !seen.has(idx) &&
        isPavableType(this.grid.get(x, y)) &&
        this.grid.get(x, y) !== TILE_TYPES.ROAD
      ) {
        seen.add(idx);
        tiles.push([x, y]);
      }
    };
    // Walk x then y (Manhattan corridor).
    for (let x = Math.min(x1, x2); x <= Math.max(x1, x2); x++) collect(x, y1);
    for (let y = Math.min(y1, y2); y <= Math.max(y1, y2); y++) collect(x2, y);
    const cost = tiles.length * ACTION_COSTS.EXTEND_ROAD;
    if (!this.canAfford(cost)) {
      return this.insufficient(cost, `road (${x1},${y1})→(${x2},${y2})`);
    }
    // Pass 2 — apply (affordability already established).
    for (const [x, y] of tiles) this.grid.set(x, y, TILE_TYPES.ROAD);
    return {
      ok: true,
      message: `paved ${tiles.length} road tile(s) (${x1},${y1})→(${x2},${y2})`,
      cost,
      changed: tiles.length > 0,
    };
  }

  /** Zone the inclusive region from→to. */
  private setZoning(action: AgentAction): ExecutionResult {
    const zone = String(action.metadata.zone ?? '').toUpperCase();
    if (!ZONE_TYPES.includes(zone as (typeof ZONE_TYPES)[number])) {
      return { ok: false, message: `invalid zone '${zone}' (use ${ZONE_TYPES.join('/')})`, cost: 0, changed: false };
    }
    const type = ZONE_MAP[zone];
    const [[x1, y1], [x2, y2]] = [action.coordinates.from, action.coordinates.to];
    // Endpoints must be on the grid (consistent with EXTEND_ROAD) — an
    // unbounded rectangle is rejected outright, not scanned tile by tile.
    if (!this.inGrid(x1, y1) || !this.inGrid(x2, y2)) {
      return { ok: false, message: `coordinates out of bounds (${x1},${y1})→(${x2},${y2})`, cost: 0, changed: false };
    }
    const area = (Math.abs(x2 - x1) + 1) * (Math.abs(y2 - y1) + 1);
    if (area > MAX_ZONE_AREA) {
      return {
        ok: false,
        message: `zoning region too large: ${area} tiles (max ${MAX_ZONE_AREA})`,
        cost: 0,
        changed: false,
      };
    }
    // Pass 1 — collect the tiles that would actually change (no mutation).
    const tiles: Array<[number, number]> = [];
    for (let y = Math.min(y1, y2); y <= Math.max(y1, y2); y++) {
      for (let x = Math.min(x1, x2); x <= Math.max(x1, x2); x++) {
        if (isDevelopableType(this.grid.get(x, y))) tiles.push([x, y]);
      }
    }
    const cost = tiles.length * ACTION_COSTS.SET_ZONING;
    if (!this.canAfford(cost)) {
      return this.insufficient(cost, `${zone} zoning (${x1},${y1})→(${x2},${y2})`);
    }
    // Pass 2 — apply (affordability already established).
    for (const [x, y] of tiles) this.grid.set(x, y, type);
    return {
      ok: true,
      message: `zoned ${tiles.length} tile(s) as ${zone} (${x1},${y1})→(${x2},${y2})`,
      cost,
      changed: tiles.length > 0,
    };
  }

  /** Build a structure at `from` (core-flatten semantics: not water/road/rail). */
  private buildStructure(action: AgentAction): ExecutionResult {
    const structure = String(action.metadata.structure ?? '').toUpperCase();
    if (!STRUCTURE_TYPES.includes(structure as (typeof STRUCTURE_TYPES)[number])) {
      return { ok: false, message: `invalid structure '${structure}'`, cost: 0, changed: false };
    }
    const [x, y] = action.coordinates.from;
    if (!this.inGrid(x, y)) return { ok: false, message: 'out of bounds', cost: 0, changed: false };
    const cur = this.grid.get(x, y);
    if (cur === TILE_TYPES.WATER || cur === TILE_TYPES.ROAD || cur === TILE_TYPES.RAIL) {
      return { ok: false, message: `cannot build on ${cur === TILE_TYPES.WATER ? 'water' : 'transport'} at (${x},${y})`, cost: 0, changed: false };
    }
    const cost = ACTION_COSTS.BUILD_STRUCTURE;
    if (!this.canAfford(cost)) {
      return this.insufficient(cost, `${structure.toLowerCase()} at (${x},${y})`);
    }
    this.grid.set(x, y, STRUCTURE_MAP[structure]);
    return {
      ok: true,
      message: `built ${structure.toLowerCase()} at (${x},${y})`,
      cost,
      changed: true,
    };
  }

  /** Infrastructure upgrades are validated + applied by World (the target
   *  decides which resource range grows); here we only enforce affordability. */
  private upgradeInfrastructure(): ExecutionResult {
    const cost = ACTION_COSTS.UPGRADE_INFRASTRUCTURE;
    if (!this.canAfford(cost)) {
      return this.insufficient(cost, 'infrastructure upgrade');
    }
    return { ok: true, message: 'infrastructure upgrade queued', cost, changed: false };
  }

  private adjustTaxRate(action: AgentAction): ExecutionResult {
    const rate = Number(action.metadata.tax_rate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 30) {
      return { ok: false, message: `invalid tax_rate ${action.metadata.tax_rate} (0-30)`, cost: 0, changed: false };
    }
    return { ok: true, message: `tax rate set to ${rate}%`, cost: 0, changed: true };
  }

  private inGrid(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.grid.width && y < this.grid.height;
  }
}
