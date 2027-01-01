/**
 * pathService.ts — A* routing for CityLife, off the render thread when the
 * environment allows.
 *
 * Worker-backed mode (real browsers): requests post to pathfinding.worker.ts
 * and resolve from its replies. Requests are capped — a burst frame must not
 * balloon the message queue — and capped requests come back as 'defer' so the
 * caller can requeue them for a later frame.
 *
 * Synchronous fallback (jsdom tests, workerless environments, runtime worker
 * failure): the same per-frame budget CityLife used to enforce on itself —
 * A* on the main thread is bounded so a frame never runs long. 'defer' is
 * returned when the frame budget is spent; callers requeue.
 *
 * Both modes share pathForRole, so a role routes identically either way.
 */
import { SpatialGrid, type GridPoint } from '@autopolis/core';
import { pathForRole, type PathRole } from './pathForRole';

/** 'defer' = not this frame; the caller requeues the request. */
export type PathOutcome = Promise<GridPoint[] | null> | 'defer';

export interface PathServiceOptions {
  /** Main-thread A* computations allowed per frame (sync fallback only). */
  syncPathsPerFrame?: number;
  /** Requests (in flight + queued) allowed before the worker defers. */
  maxOutstanding?: number;
}

const DEFAULT_SYNC_BUDGET = 8;
const DEFAULT_MAX_OUTSTANDING = 96;

export class PathService {
  /** True when the service was constructed with a live worker. */
  readonly workerBacked: boolean;
  private worker: Worker | null = null;
  private grid: SpatialGrid | null = null;
  private readonly syncPathsPerFrame: number;
  private readonly maxOutstanding: number;
  private budgetUsed = 0;
  private nextId = 1;
  private pending = new Map<number, (path: GridPoint[] | null) => void>();

  constructor(options: PathServiceOptions = {}) {
    this.syncPathsPerFrame = options.syncPathsPerFrame ?? DEFAULT_SYNC_BUDGET;
    this.maxOutstanding = options.maxOutstanding ?? DEFAULT_MAX_OUTSTANDING;
    let worker: Worker | null = null;
    try {
      // Vite bundles this URL into a dedicated worker chunk. Environments
      // without module workers (jsdom, ancient browsers) throw here and the
      // constructor falls through to main-thread routing.
      worker = new Worker(new URL('./pathfinding.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      worker = null;
    }
    if (worker) {
      this.worker = worker;
      this.workerBacked = true;
      worker.onmessage = (ev: MessageEvent<{ id: number; path: GridPoint[] | null }>) => {
        const { id, path } = ev.data;
        const resolve = this.pending.get(id);
        this.pending.delete(id);
        resolve?.(path ?? null);
      };
      worker.onerror = () => {
        // Worker died (uncaught error, module load failure). Fail over:
        // nothing may hang — every waiting caller gets a main-thread answer.
        const waiting = [...this.pending.values()];
        this.pending.clear();
        this.worker = null;
        for (const resolve of waiting) resolve(null);
      };
    } else {
      this.workerBacked = false;
    }
  }

  /** Reset the per-frame main-thread budget (sync fallback only). */
  beginFrame(): void {
    this.budgetUsed = 0;
  }

  /** Hand the service a (possibly new) world. */
  setGrid(grid: SpatialGrid): void {
    this.grid = grid;
    // The worker keeps its own copy — ship the authoritative snapshot over.
    this.worker?.postMessage({ type: 'grid', grid: grid.serialize() });
  }

  /**
   * Resolve a route. Worker mode returns a promise for the worker's reply
   * (or 'defer' when the outstanding cap is hit). Sync mode runs A* inline
   * under the frame budget.
   */
  request(role: PathRole, from: GridPoint, to: GridPoint): PathOutcome {
    if (this.worker) {
      // The worker answers in posting order anyway (it is single-threaded),
      // so every accepted request posts immediately — no client-side queue
      // to keep warm. Only the outstanding cap can defer a request.
      if (this.pending.size >= this.maxOutstanding) return 'defer';
      const id = this.nextId++;
      return new Promise<GridPoint[] | null>((resolve) => {
        this.pending.set(id, resolve);
        this.worker!.postMessage({ type: 'path', id, role, from, to });
      });
    }
    if (!this.grid || this.budgetUsed >= this.syncPathsPerFrame) return 'defer';
    this.budgetUsed++;
    return Promise.resolve(pathForRole(this.grid, role, from, to));
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    // Resolve rather than hang — callers hold generation guards and drop
    // stale answers anyway.
    for (const resolve of this.pending.values()) resolve(null);
    this.pending.clear();
  }
}
