/**
 * pathForRole.ts — the one place that knows which core pathfinder serves
 * which fleet. Shared by the main-thread fallback and the A* worker, so a
 * role can never drift between the two (a citizen routed on roads in one
 * and over terrain in the other would be a invisible simulation split).
 */
import {
  findRailPath,
  findRoadPath,
  findTerrainPath,
  findWaterPath,
  type GridPoint,
  type SpatialGrid,
} from '@autopolis/core';

export type PathRole = 'citizen' | 'car' | 'ship' | 'train';

/** Walkable route for a fleet role, or null when no route exists. */
export function pathForRole(
  grid: SpatialGrid,
  role: PathRole,
  from: GridPoint,
  to: GridPoint,
): GridPoint[] | null {
  const result =
    role === 'car'
      ? findRoadPath(grid, from, to)
      : role === 'ship'
        ? findWaterPath(grid, from, to)
        : role === 'train'
          ? findRailPath(grid, from, to)
          : findTerrainPath(grid, from, to);
  return result.found && result.path.length >= 2 ? result.path : null;
}
