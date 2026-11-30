/**
 * hash.ts — a stable fingerprint of everything the simulation can change.
 *
 * Replay and parity claims are worthless without an oracle: "the city looks
 * the same" is not a check. `gridHash` folds dimensions, seed, every tile code
 * and every elevation into one FNV-1a digest, so two grids either agree byte
 * for byte or hash differently — no sampling, no "close enough".
 *
 * Elevations are quantised before folding: they are floats produced by value
 * noise, and comparing a float computed on another host invites off-by-an-epsilon
 * failures that have nothing to do with determinism.
 */
import { SpatialGrid } from './grid';

/** Elevations are folded at this precision (1/1000 of a tile height). */
const ELEVATION_SCALE = 1000;

/**
 * FNV-1a 32-bit digest of the grid's full state, as 8 hex chars.
 * Pure and allocation-free — safe to call every tick if we ever want to.
 */
export function gridHash(grid: SpatialGrid): string {
  let hash = 0x811c9dc5; // FNV offset basis
  const fold = (value: number): void => {
    // Four bytes, low to high. >>> 0 keeps arithmetic in unsigned space.
    hash ^= value & 0xff;
    hash = Math.imul(hash, 0x01000193) >>> 0;
    hash ^= (value >>> 8) & 0xff;
    hash = Math.imul(hash, 0x01000193) >>> 0;
    hash ^= (value >>> 16) & 0xff;
    hash = Math.imul(hash, 0x01000193) >>> 0;
    hash ^= (value >>> 24) & 0xff;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  };

  fold(grid.width);
  fold(grid.height);
  fold(grid.seed);
  for (let i = 0; i < grid.types.length; i++) {
    fold(grid.types[i]);
    fold(Math.round(grid.elevations[i] * ELEVATION_SCALE));
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
