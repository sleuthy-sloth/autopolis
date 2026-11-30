/**
 * World — server-authoritative simulation state.
 *
 * Phase 2/2.5: deterministic city development on a slow schedule.
 * Phase 3: agents (LLM or mock) issue Zod-validated actions via applyAction,
 * which the executor applies to the grid. Treasury, tax rate, and a rolling
 * event log (the newsfeed) live here.
 */
import {
  SpatialGrid,
  generateTerrain,
  CityDevelopment,
  RoadGraph,
  ResourceGrids,
  computeCityStats,
  RESOURCE_MAX_RANGE,
  TILE_TYPES,
  buildBriefing,
  type AgentAction,
  type CityBriefing,
  type CityStats,
  type SerializedGrid,
} from '@autopolis/core';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { ActionExecutor, type ExecutionResult } from './agents/executor';
import { ledgerEntry, type LedgerEntry } from './ledger';
import { generateCityEvents, stateOf, districtName, type EventState } from './events';
import { mulberry32 } from '@autopolis/core';

const STARTING_TREASURY = 1000;
const EVENT_LOG_CAP = 20;
const HISTORY_CAP = 360; // ~6 minutes at 1 Hz

// Snapshot paths are never assembled here — saveSafety owns that (integer
// seeds + containment check) and snapshotVersion owns the schema migrations.
import { SAVE_DIR, savePathFor, checkSeed } from './saveSafety';
import { SAVE_FILE_VERSION, SnapshotVersionError, migrateSnapshot } from './snapshotVersion';
export { SAVE_DIR, savePathFor } from './saveSafety';
export { SAVE_FILE_VERSION } from './snapshotVersion';

/** Full disk snapshot of the city — plain JSON, no class instances. */
export interface WorldSaveData {
  /** Snapshot schema version — migrated on read, see snapshotVersion.ts. */
  version: number;
  /** ISO timestamp of the write (human audit). */
  savedAt: string;
  /** World tick when the snapshot was written (client "last saved" readout). */
  savedTick: number;
  seed: number;
  tick: number;
  treasury: number;
  taxRate: number;
  weather: Weather;
  events: string[];
  history: HistoryPoint[];
  grid: SerializedGrid;
  powerRange: number;
  waterRange: number;
}

export type Weather = 'clear' | 'rain' | 'storm';

export interface HistoryPoint {
  tick: number;
  population: number;
  treasury: number;
  taxRate: number;
  powerCoverage: number;
  waterCoverage: number;
  roadTiles: number;
  railTiles: number;
}

export class World {
  readonly grid: SpatialGrid;
  seed: number;
  tick = 0;
  stats: CityStats;
  treasury = STARTING_TREASURY;
  taxRate = 9;
  events: string[] = [];
  weather: Weather = 'clear';
  history: HistoryPoint[] = [];
  /** Tick of the last successful save in this process — null until first save. */
  lastSavedTick: number | null = null;
  /** ISO timestamp of the last successful save (audit trail). */
  lastSavedAt: string | null = null;
  private dev: CityDevelopment;
  private roadGraph: RoadGraph;
  private resources: ResourceGrids;
  private eventState: EventState | null = null;

  /**
   * The grid + resource coverage as last sent to clients. Delta messages
   * diff against this snapshot, so a client that has received every
   * message since its full sync can reconstruct the world from a few
   * changed tiles instead of the whole grid. Cleared on reset; a full
   * state message re-establishes it.
   */
  private lastSentTypes: Uint8Array | null = null;
  private lastSentElevations: Float32Array | null = null;
  private lastSentPower: Float32Array | null = null;
  private lastSentWater: Float32Array | null = null;
  private lastSentTick = -1;

  constructor(seed: number, width = 64, height = 64) {
    this.seed = seed;
    this.grid = new SpatialGrid(width, height);
    generateTerrain(this.grid, { seed });
    this.dev = new CityDevelopment(seed);
    this.resources = new ResourceGrids(this.grid, { powerRange: 14, waterRange: 14 });
    this.roadGraph = RoadGraph.fromGrid(this.grid);
    this.stats = computeCityStats(this.grid, this.resources, this.roadGraph);
  }

  /**
   * Advance one tick. Returns true if the world state changed (grid mutated) —
   * callers broadcast a full state message only then.
   */
  step(): boolean {
    this.tick++;
    const changed = this.dev.step(this.grid, this.tick);
    if (changed) this.refresh();
    // Tax income: population × rate, tick by tick.
    this.treasury += Math.floor((this.stats.population * this.taxRate) / 200);
    this.observe();
    this.history.push({
      tick: this.tick,
      population: this.stats.population,
      treasury: this.treasury,
      taxRate: this.taxRate,
      powerCoverage: this.stats.powerCoverage,
      waterCoverage: this.stats.waterCoverage,
      roadTiles: this.stats.infrastructure.roadTiles,
      railTiles: this.stats.infrastructure.railTiles,
    });
    if (this.history.length > HISTORY_CAP) this.history.shift();
    return changed;
  }

  /**
   * Reseed the world (god-mode "New Seed"). Deterministic: the new seed is
   * either the one supplied by the caller (the viewport sends the seed it
   * generated, so client and server agree) or, when none is supplied, the
   * next seed in sequence from the current one — never Math.random(), so a
   * reset is replayable from the same starting state.
   */
  reset(seed?: number): void {
    const check = checkSeed(seed);
    this.seed = check.ok ? check.seed : (this.seed + 1) % 1_000_000_000;
    this.tick = 0;
    this.lastSavedTick = null;
    this.lastSavedAt = null;
    // The world is new — no client has this grid, so drop the delta base.
    this.lastSentTypes = null;
    this.lastSentElevations = null;
    this.lastSentPower = null;
    this.lastSentWater = null;
    this.lastSentTick = -1;
    this.grid.fill(TILE_TYPES.GRASS);
    this.grid.elevations.fill(0);
    generateTerrain(this.grid, { seed: this.seed });
    this.dev = new CityDevelopment(this.seed);
    this.treasury = STARTING_TREASURY;
    this.taxRate = 9;
    this.events = [];
    this.weather = 'clear';
    this.history = [];
    this.eventState = null;
    this.refresh();
  }

  /**
   * Plain JSON-safe snapshot of the full city state: grid, city ledger,
   * newsroom, telemetry, and resource ranges. Nothing class-typed survives.
   */
  serialize(): WorldSaveData {
    return {
      version: SAVE_FILE_VERSION,
      savedAt: this.lastSavedAt ?? '',
      savedTick: this.lastSavedTick ?? 0,
      seed: this.seed,
      tick: this.tick,
      treasury: this.treasury,
      taxRate: this.taxRate,
      weather: this.weather,
      events: [...this.events],
      history: this.history.map((h) => ({ ...h })),
      grid: this.grid.serialize(),
      powerRange: this.resources.powerRange,
      waterRange: this.resources.waterRange,
    };
  }

  /** Persist the city to data/city-<seed>.json (atomic tmp+rename). */
  save(): boolean {
    const path = savePathFor(this.seed);
    try {
      mkdirSync(SAVE_DIR, { recursive: true });
      const data = {
        ...this.serialize(),
        savedAt: new Date().toISOString(),
        savedTick: this.tick,
      };
      const tmp = `${path}.tmp`;
      writeFileSync(tmp, JSON.stringify(data, null, 2));
      renameSync(tmp, path); // never leave a truncated snapshot behind
      this.lastSavedTick = this.tick;
      this.lastSavedAt = data.savedAt;
      this.pushEvent(`💾 City snapshot saved — tick ${this.tick.toLocaleString()}.`);
      return true;
    } catch (err) {
      console.error(`[autopolis] save to ${path} failed:`, err);
      return false;
    }
  }

  /** Reload the city from its snapshot file (current seed). No-op when absent/corrupt. */
  load(): boolean {
    const path = savePathFor(this.seed);
    let data: WorldSaveData;
    try {
      data = parseSaveFile(path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error(`[autopolis] load from ${path} failed:`, err);
      }
      return false;
    }
    World.adopt(this, data);
    this.pushEvent(`🗂 City loaded from snapshot — tick ${this.tick.toLocaleString()}.`);
    return true;
  }

  /** Startup path: build a World from a snapshot file, or null when absent/unreadable. */
  static loadFromFile(path: string): World | null {
    let data: WorldSaveData;
    try {
      data = parseSaveFile(path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error(`[autopolis] load from ${path} failed:`, err);
      }
      return null;
    }
    const world = new World(data.seed, data.grid.width, data.grid.height);
    World.adopt(world, data);
    return world;
  }

  /**
   * Overwrite `target`'s state from a parsed snapshot: grid contents, city
   * ledger, newsroom, telemetry, resource ranges. Derived state (road graph,
   * stats, event cursor) is rebuilt — it is never trusted from disk.
   */
  private static adopt(target: World, data: WorldSaveData): void {
    target.seed = data.seed;
    target.tick = data.tick;
    target.treasury = Number.isFinite(data.treasury) ? data.treasury : STARTING_TREASURY;
    target.taxRate = Number.isFinite(data.taxRate) ? Math.min(30, Math.max(0, data.taxRate)) : 9;
    target.weather = data.weather === 'rain' || data.weather === 'storm' ? data.weather : 'clear';
    target.events = Array.isArray(data.events) ? [...data.events] : [];
    target.history = Array.isArray(data.history) ? data.history.map((h) => ({ ...h })) : [];
    target.lastSavedTick = data.savedTick ?? null;
    target.lastSavedAt = data.savedAt ?? null;

    const g = data.grid;
    target.grid.fill(TILE_TYPES.GRASS);
    target.grid.elevations.fill(0);
    target.grid.seed = g.seed;
    target.grid.biome = g.biome || 'island';
    target.grid.types.set(g.types);
    target.grid.elevations.set(g.elevations);
    target.dev = new CityDevelopment(target.seed); // development is (seed, tick, grid) — pure
    target.resources.powerRange = Number.isFinite(data.powerRange) ? data.powerRange : RESOURCE_MAX_RANGE;
    target.resources.waterRange = Number.isFinite(data.waterRange) ? data.waterRange : RESOURCE_MAX_RANGE;
    target.refresh();
    target.observe(); // restore the newsroom cursor without emitting headlines
  }

  /**
   * Optional sink for every validated action and its outcome — Phase 4's
   * action ledger. Set by the engine; the World itself owns no I/O, so tests
   * can drive a world with recording switched off or pointed at a recorder
   * they inspect directly.
   */
  recorder?: (entry: LedgerEntry) => void;

  /**
   * Validate + apply an agent action. Returns the execution result; on success
   * the treasury is debited, the event log updated, and derived state refreshed
   * if the grid changed. Failures are recorded too (agents should see them).
   */
  applyAction(action: AgentAction): ExecutionResult {
    // The executor enforces affordability against the live treasury BEFORE
    // mutating the grid, so a rejected action leaves no partial mutation and
    // the treasury can never go negative from an action.
    const result = new ActionExecutor(this.grid, this.treasury).execute(action);
    if (result.ok) {
      if (action.action === 'ADJUST_TAX_RATE') {
        this.taxRate = Number(action.metadata.tax_rate);
      } else if (action.action === 'UPGRADE_INFRASTRUCTURE') {
        const target = String(action.metadata.target ?? '').toLowerCase();
        if (target === 'power') {
          this.resources.powerRange = Math.min(30, this.resources.powerRange + 3);
          result.message = `power grid range extended to ${this.resources.powerRange}`;
        } else if (target === 'water') {
          this.resources.waterRange = Math.min(30, this.resources.waterRange + 3);
          result.message = `water network range extended to ${this.resources.waterRange}`;
        } else {
          return { ok: false, message: `invalid upgrade target '${target}'`, cost: 0, changed: false };
        }
        this.resources.recompute(this.grid);
        this.stats = computeCityStats(this.grid, this.resources, this.roadGraph);
      }
      this.treasury -= result.cost;
      if (result.changed) this.refresh();
    }
    const where = this.districtFor(action);
    // Recorded after the executor has had its say: the ledger stores what the
    // city actually did, including the rejects — replay must not invent a
    // success that never happened.
    this.recorder?.(ledgerEntry({ tick: this.tick, agentId: action.agent_id, action, rationale: action.reasoning, applied: result.ok }));
    this.pushEvent(
      `${action.agent_id === 'god' ? '🏛 God' : action.agent_id}: ${result.message}${where}${result.ok && result.cost > 0 ? ` (−${result.cost}¤)` : ''}`,
    );
    this.observe();
    return result;
  }

  /** Public event injection (god-mode commands etc.). */
  logEvent(text: string): void {
    this.pushEvent(text);
  }

  /** Set the global weather; affects viewport rendering + flavor events. */
  setWeather(weather: string): boolean {
    if (weather !== 'clear' && weather !== 'rain' && weather !== 'storm') return false;
    this.weather = weather;
    this.pushEvent(
      weather === 'clear' ? '☀️ The skies clear over Autopolis.' : weather === 'rain' ? '🌧 Rain moves in.' : '⛈ A storm front hits the city!',
    );
    return true;
  }

  /**
   * Natural disaster — deterministic damage from (seed, tick): zones burn in
   * fires, quakes topple buildings, floods claim the waterfront. Treasury takes
   * the hit; the newsroom reports it.
   */
  disaster(kind: string): boolean {
    if (kind !== 'earthquake' && kind !== 'flood' && kind !== 'fire') return false;
    const { width, height } = this.grid;
    const cx = width / 2;
    const cy = height / 2;
    const destroyed = new Set<number>();
    // Mix the kind into the stream: (seed ^ tick) alone made a fire and an
    // earthquake on the same tick draw the identical damage pattern.
    const kindSalt = kind === 'fire' ? 0xf17e : kind === 'earthquake' ? 0xea97 : 0xf100;
    const rng = mulberry32((this.seed ^ this.tick ^ kindSalt) >>> 0);
    const targets = kind === 'flood' ? this.coastalZoneTiles() : null;
    const budget = kind === 'fire' ? 30 : kind === 'earthquake' ? 24 : 20;

    for (let attempt = 0; attempt < budget * 6 && destroyed.size < budget; attempt++) {
      let x: number;
      let y: number;
      if (targets && targets.length > 0) {
        const t = targets[Math.floor(rng() * targets.length)];
        x = t[0];
        y = t[1];
      } else {
        x = Math.floor(rng() * width);
        y = Math.floor(rng() * height);
      }
      const type = this.grid.get(x, y);
      const isBuilding =
        type === TILE_TYPES.RESIDENTIAL ||
        type === TILE_TYPES.COMMERCIAL ||
        type === TILE_TYPES.INDUSTRIAL ||
        type === TILE_TYPES.POWER_PLANT ||
        type === TILE_TYPES.WATER_TOWER;
      const isRoad = type === TILE_TYPES.ROAD || type === TILE_TYPES.RAIL;
      if (!isBuilding && !(kind === 'earthquake' && isRoad)) continue;
      if (kind === 'fire' && Math.hypot(x - cx, y - cy) < 6) continue; // downtown firebreak
      this.grid.set(x, y, TILE_TYPES.GRASS);
      this.grid.setElevation(x, y, this.grid.getElevation(x, y) * 0.5);
      destroyed.add(y * width + x);
    }

    if (destroyed.size === 0) {
      this.pushEvent(`⚠️ The ${kind} passes with little damage.`);
      return false;
    }
    this.treasury = Math.max(0, this.treasury - destroyed.size * 15);
    const headline =
      kind === 'fire'
        ? `🔥 A fire sweeps the city — ${destroyed.size} structure(s) lost!`
        : kind === 'earthquake'
          ? `🌋 Earthquake! ${destroyed.size} buildings damaged.`
          : `🌊 Flooding claims ${destroyed.size} waterfront lot(s)!`;
    this.pushEvent(headline);
    this.refresh();
    this.observe();
    return true;
  }

  /** Zone tiles adjacent to water (flood targets). */
  private coastalZoneTiles(): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    this.grid.forEach((x, y, type) => {
      const isZone =
        type === TILE_TYPES.RESIDENTIAL ||
        type === TILE_TYPES.COMMERCIAL ||
        type === TILE_TYPES.INDUSTRIAL;
      if (
        isZone &&
        (this.grid.get(x + 1, y) === TILE_TYPES.WATER ||
          this.grid.get(x - 1, y) === TILE_TYPES.WATER ||
          this.grid.get(x, y + 1) === TILE_TYPES.WATER ||
          this.grid.get(x, y - 1) === TILE_TYPES.WATER)
      ) {
        out.push([x, y]);
      }
    });
    return out;
  }

  /** Emit news headlines when notable state transitions occur. */
  private observe(): void {
    const next = stateOf(this.stats, this.railTiles(), this.treasury);
    if (this.eventState) {
      for (const headline of generateCityEvents(this.eventState, next)) {
        this.pushEvent(headline);
      }
    }
    this.eventState = next;
  }

  private railTiles(): number {
    return this.stats.infrastructure.railTiles;
  }

  private districtFor(action: AgentAction): string {
    // District context only makes sense for grid-located actions.
    if (action.action !== 'EXTEND_ROAD' && action.action !== 'SET_ZONING' && action.action !== 'BUILD_STRUCTURE') {
      return '';
    }
    const [x, y] = action.coordinates.from;
    if (x < 0 || y < 0 || x >= this.grid.width || y >= this.grid.height) return '';
    return ` in ${districtName(x, y, this.grid.width, this.grid.height)}`;
  }

  /** Compressed agent-facing view of the city. */
  briefing(): CityBriefing {
    // Resource grids go in so the briefing can name *where* the city is
    // unserved — coverage percentages alone can't be acted on.
    return buildBriefing(
      this.grid,
      this.stats,
      this.treasury,
      this.taxRate,
      this.events,
      this.tick,
      { power: this.resources.power, water: this.resources.water },
    );
  }

  /** Rebuild derived state (road graph, resource grids, stats) from the grid. */
  private refresh(): void {
    this.roadGraph = RoadGraph.fromGrid(this.grid);
    this.resources.recompute(this.grid);
    this.stats = computeCityStats(this.grid, this.resources, this.roadGraph);
  }

  private pushEvent(text: string): void {
    this.events.unshift(`t${this.tick} ${text}`);
    if (this.events.length > EVENT_LOG_CAP) this.events.length = EVENT_LOG_CAP;
  }

  /** Full client-sync payload — grid + stats + resource coverage + city ledger. */
  stateMessage(): Record<string, unknown> {
    this.snapshotLastSent();
    return {
      type: 'world:state',
      tick: this.tick,
      grid: this.grid.serialize(),
      stats: this.stats,
      city: { treasury: this.treasury, taxRate: this.taxRate, weather: this.weather },
      events: this.events.slice(0, 8),
      history: this.history.slice(-HISTORY_CAP),
      resources: {
        power: Array.from(this.resources.power),
        water: Array.from(this.resources.water),
      },
      lastSavedTick: this.lastSavedTick,
    };
  }

  /**
   * Incremental client-sync payload — only the tiles and resource cells
   * that changed since the last message was sent. A client that received
   * the full state (or the previous delta) at `baseTick` patches its grid
   * with `tiles` and its coverage arrays with `resources`, and is then
   * current at `tick`. Falls back to a full state when there is no base
   * snapshot yet (no client has ever been synced).
   */
  deltaMessage(): Record<string, unknown> {
    if (
      this.lastSentTypes === null ||
      this.lastSentElevations === null ||
      this.lastSentPower === null ||
      this.lastSentWater === null
    ) {
      return this.stateMessage();
    }
    const baseTick = this.lastSentTick;
    const tiles: [number, number, number][] = [];
    const { types, elevations } = this.grid;
    for (let i = 0; i < types.length; i++) {
      if (types[i] !== this.lastSentTypes[i] || elevations[i] !== this.lastSentElevations[i]) {
        tiles.push([i, types[i], elevations[i]]);
      }
    }
    const power: [number, number][] = [];
    const water: [number, number][] = [];
    for (let i = 0; i < this.resources.power.length; i++) {
      if (this.resources.power[i] !== this.lastSentPower[i]) {
        power.push([i, this.resources.power[i]]);
      }
      if (this.resources.water[i] !== this.lastSentWater[i]) {
        water.push([i, this.resources.water[i]]);
      }
    }
    this.snapshotLastSent();
    return {
      type: 'world:delta',
      tick: this.tick,
      baseTick,
      tiles,
      resources: { power, water },
      stats: this.stats,
      city: { treasury: this.treasury, taxRate: this.taxRate, weather: this.weather },
      events: this.events.slice(0, 8),
      history: this.history.slice(-HISTORY_CAP),
      lastSavedTick: this.lastSavedTick,
    };
  }

  /** Record the current grid + coverage as the last state sent to clients. */
  private snapshotLastSent(): void {
    this.lastSentTypes = new Uint8Array(this.grid.types);
    this.lastSentElevations = new Float32Array(this.grid.elevations);
    this.lastSentPower = new Float32Array(this.resources.power);
    this.lastSentWater = new Float32Array(this.resources.water);
    this.lastSentTick = this.tick;
  }

  health(): Record<string, unknown> {
    return {
      ok: true,
      service: 'autopolis-core',
      tick: this.tick,
      grid: { width: this.grid.width, height: this.grid.height, seed: this.seed, biome: this.grid.biome },
      city: { treasury: this.treasury, taxRate: this.taxRate, weather: this.weather },
      stats: {
        population: this.stats.population,
        zones: this.stats.zones,
        powerCoverage: this.stats.powerCoverage,
        waterCoverage: this.stats.waterCoverage,
        roadComponents: this.stats.roadComponents,
      },
      persistence: { lastSavedTick: this.lastSavedTick, savePath: savePathFor(this.seed) },
    };
  }
}

/**
 * Read + validate a snapshot file: JSON parse, schema migration, shape check.
 * Throws `SnapshotVersionError` (with a code) for anything we refuse, so the
 * caller can log or reply with the real reason instead of guessing.
 */
export function parseSaveFile(path: string): WorldSaveData {
  const raw = readFileSync(path, 'utf8');
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new SnapshotVersionError('not-a-snapshot', 'snapshot is not valid JSON');
  }
  try {
    return migrateSnapshot(json);
  } catch (err) {
    if (err instanceof SnapshotVersionError) throw err;
    throw new SnapshotVersionError('not-a-snapshot', `snapshot could not be read: ${String(err)}`);
  }
}
