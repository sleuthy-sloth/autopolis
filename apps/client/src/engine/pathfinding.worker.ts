/**
 * pathfinding.worker.ts — A* off the render thread.
 *
 * Protocol (from PathService):
 *   → { type: 'grid', grid }            — replace the worker's world copy
 *   → { type: 'path', id, role, from, to }
 *   ← { id, path: GridPoint[] | null }  — one reply per request, in order
 *
 * The worker builds its own SpatialGrid from the serialized snapshot, so a
 * route lookup never touches main-thread state. A request that arrives
 * before any grid still gets a reply (null) — a dropped reply would hang
 * the requester forever.
 */
import { SpatialGrid } from '@autopolis/core';
import { pathForRole, type PathRole } from './pathForRole';

interface PathRequestMessage {
  type: 'path';
  id: number;
  role: PathRole;
  from: { x: number; y: number };
  to: { x: number; y: number };
}

interface GridMessage {
  type: 'grid';
  grid: Parameters<typeof SpatialGrid.deserialize>[0];
}

type Incoming = PathRequestMessage | GridMessage;

let world: SpatialGrid | null = null;

const ctx = self as unknown as {
  onmessage: ((ev: MessageEvent<Incoming>) => void) | null;
  postMessage: (msg: { id: number; path: unknown }) => void;
};

ctx.onmessage = (ev: MessageEvent<Incoming>) => {
  const msg = ev.data;
  if (msg.type === 'grid') {
    world = SpatialGrid.deserialize(msg.grid);
    return;
  }
  const path = world ? pathForRole(world, msg.role, msg.from, msg.to) : null;
  ctx.postMessage({ id: msg.id, path });
};
