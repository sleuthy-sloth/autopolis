import * as THREE from 'three';
import { SpatialGrid, TILE_TYPES } from '@autopolis/core';
import { tileHeight } from './structures';

/** Shared by the visible mesh and moving entities. Water corners stay submerged. */
export function terrainCornerHeight(
  grid: SpatialGrid,
  x: number,
  y: number,
): number {
  let count = 0,
    sum = 0,
    street = false,
    water = false;
  for (const dx of [-1, 0])
    for (const dy of [-1, 0]) {
      const nx = x + dx,
        ny = y + dy;
      if (!grid.inBounds(nx, ny)) continue;
      const type = grid.get(nx, ny);
      sum += tileHeight(type, grid.getElevation(nx, ny));
      street ||= type >= TILE_TYPES.ROAD;
      water ||= type === TILE_TYPES.WATER;
      count++;
    }
  return water ? 0.06 : street ? 0.18 : count ? sum / count : 0.06;
}

/** Exact triangle-fan interpolation in uncentered grid coordinates. */
export function terrainHeightAt(
  grid: SpatialGrid,
  x: number,
  y: number,
): number {
  const tx = Math.max(0, Math.min(grid.width - 1, Math.floor(x + 0.5)));
  const ty = Math.max(0, Math.min(grid.height - 1, Math.floor(y + 0.5)));
  const u = Math.max(-0.5, Math.min(0.5, x - tx));
  const v = Math.max(-0.5, Math.min(0.5, y - ty));
  const center = tileHeight(grid.get(tx, ty), grid.getElevation(tx, ty));
  let edge: number, weight: number;
  if (Math.abs(u) > Math.abs(v)) {
    const cx = tx + (u > 0 ? 1 : 0);
    const along = v / Math.abs(u) / 2 + 0.5;
    edge =
      terrainCornerHeight(grid, cx, ty) * (1 - along) +
      terrainCornerHeight(grid, cx, ty + 1) * along;
    weight = Math.abs(u) * 2;
  } else if (Math.abs(v) > 0) {
    const cy = ty + (v > 0 ? 1 : 0);
    const along = u / Math.abs(v) / 2 + 0.5;
    edge =
      terrainCornerHeight(grid, tx, cy) * (1 - along) +
      terrainCornerHeight(grid, tx + 1, cy) * along;
    weight = Math.abs(v) * 2;
  } else return center;
  return center * (1 - weight) + edge * weight;
}

/** Continuous triangle surface: natural colors and heights meet at shared corners.
 * Developed plots remain crisp, and the picking grid retains authoritative tile IDs. */
type Vertex = { x: number; y: number; z: number; color: THREE.Color };

/**
 * Numeric key for a vertex position, shared by the normal smoothing and the
 * incremental patch. A vertex's grid position is recoverable from its x/z
 * (centers sit on integer tiles, corners on half-integers), and coincident
 * vertices are bit-identical, so the doubled grid coords group them exactly
 * with no per-vertex string allocation. The key uses x/z only — a skirt
 * bottom and its top corner share a key, so callers must filter by the
 * vertex normal (top vertices have normal.y > 0) before smoothing.
 */
function vertexKey(grid: SpatialGrid, px: number, pz: number): number {
  const stride = grid.height * 2 + 2;
  const gx2 = Math.round((px + grid.width / 2) * 2) + 1;
  const gz2 = Math.round((pz + grid.height / 2) * 2) + 1;
  return gx2 * stride + gz2;
}

function tileCorner(
  grid: SpatialGrid,
  colors: THREE.Color[],
  x: number,
  y: number,
): Vertex {
  const color = new THREE.Color(0, 0, 0);
  let count = 0;
  for (const dx of [-1, 0])
    for (const dy of [-1, 0]) {
      const nx = x + dx,
        ny = y + dy;
      if (!grid.inBounds(nx, ny)) continue;
      color.add(colors[grid.index(nx, ny)]);
      count++;
    }
  return {
    x: x - grid.width / 2 - 0.5,
    y: terrainCornerHeight(grid, x, y),
    z: y - grid.height / 2 - 0.5,
    color: color.multiplyScalar(1 / count),
  };
}

/**
 * All triangles for one tile, as flat position/color arrays, in the same
 * order buildTerrainGeometry emits them (4 top triangles, then the outer
 * edge skirts for boundary tiles). The vertex count per tile is fixed by
 * its position, never by its type — so a patch can rewrite a tile's
 * triangles in place without moving any other tile's vertices.
 */
function tileTriangles(
  grid: SpatialGrid,
  colors: THREE.Color[],
  x: number,
  y: number,
): { positions: number[]; colors: number[] } {
  const positions: number[] = [];
  const shades: number[] = [];
  const type = grid.get(x, y);
  const elevation = grid.getElevation(x, y);
  const center: Vertex = {
    x: x - grid.width / 2,
    y: tileHeight(type, elevation),
    z: y - grid.height / 2,
    color: colors[grid.index(x, y)],
  };
  const vertices = [
    tileCorner(grid, colors, x, y),
    tileCorner(grid, colors, x, y + 1),
    tileCorner(grid, colors, x + 1, y + 1),
    tileCorner(grid, colors, x + 1, y),
  ];
  if (type >= TILE_TYPES.ROAD) for (const v of vertices) v.color = center.color;
  const emit = (a: Vertex, b: Vertex, c: Vertex) => {
    for (const v of [a, b, c]) {
      positions.push(v.x, v.y, v.z);
      shades.push(v.color.r, v.color.g, v.color.b);
    }
  };
  for (let i = 0; i < 4; i++) emit(center, vertices[i], vertices[(i + 1) % 4]);
  // Close the outer edge so the city reads as a solid miniature landscape.
  for (const [side, boundary] of [
    [0, x === 0],
    [1, y === grid.height - 1],
    [2, x === grid.width - 1],
    [3, y === 0],
  ] as const) {
    if (!boundary) continue;
    const a = vertices[side],
      b = vertices[(side + 1) % 4];
    const bottomA = {
      ...a,
      y: -0.08,
      color: a.color.clone().multiplyScalar(0.65),
    };
    const bottomB = {
      ...b,
      y: -0.08,
      color: b.color.clone().multiplyScalar(0.65),
    };
    emit(a, bottomA, b);
    emit(b, bottomA, bottomB);
  }
  return { positions, colors: shades };
}

export function buildTerrainGeometry(
  grid: SpatialGrid,
  colors: THREE.Color[],
): THREE.BufferGeometry {
  const positions: number[] = [];
  const tileIndices: number[] = [];
  const shades: number[] = [];
  // Per-tile vertex range: [startVertex, vertexCount] at 2*tileIndex.
  // Recorded so a patch can rewrite one tile's triangles in place.
  const tileVertexRanges = new Int32Array(grid.width * grid.height * 2);
  grid.forEach((x, y) => {
    const tileIndex = grid.index(x, y);
    const startVertex = positions.length / 3;
    const tris = tileTriangles(grid, colors, x, y);
    positions.push(...tris.positions);
    shades.push(...tris.colors);
    const vertexCount = tris.positions.length / 3;
    for (let t = 0; t < vertexCount / 3; t++) tileIndices.push(tileIndex);
    tileVertexRanges[tileIndex * 2] = startVertex;
    tileVertexRanges[tileIndex * 2 + 1] = vertexCount;
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(positions, 3),
  );
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(shades, 3));
  geometry.userData.tileIndices = tileIndices;
  geometry.userData.tileVertexRanges = tileVertexRanges;
  // Position key -> triangle indices at that position. Built once so a
  // patch can re-smooth the normals of exactly the vertices a tile change
  // touches, without rescanning the whole mesh.
  const positionToTriangles = new Map<number, number[]>();
  for (let t = 0; t < tileIndices.length; t++) {
    for (let v = 0; v < 3; v++) {
      const vi = t * 3 + v;
      const key = vertexKey(grid, positions[vi * 3], positions[vi * 3 + 2]);
      let list = positionToTriangles.get(key);
      if (!list) {
        list = [];
        positionToTriangles.set(key, list);
      }
      if (!list.includes(t)) list.push(t);
    }
  }
  geometry.userData.positionToTriangles = positionToTriangles;
  geometry.computeVertexNormals();
  smoothTerrainNormals(geometry, grid, positions);
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * Average surface normals across coincident vertices, preserving hard outer
 * skirts. Extracted so the incremental patch can re-smooth just the
 * vertices a tile change touches, using the same rule as a full rebuild.
 * The epsilon excludes the near-horizontal edge-skirt faces: a skirt's
 * face normal is horizontal (y ~= 0, sign set by float noise), so a plain
 * `y <= 0` test would include or exclude it depending on rounding and
 * the patch would disagree with a full rebuild at boundary corners.
 */
const NORMAL_UP_EPSILON = 1e-6;

function smoothTerrainNormals(
  geometry: THREE.BufferGeometry,
  grid: SpatialGrid,
  positions: number[],
): void {
  const normals = geometry.attributes.normal;
  const sums = new Map<number, THREE.Vector3>();
  for (let i = 0; i < positions.length / 3; i++) {
    if (normals.getY(i) <= NORMAL_UP_EPSILON) continue;
    const key = vertexKey(grid, positions[i * 3], positions[i * 3 + 2]);
    let sum = sums.get(key);
    if (!sum) {
      sum = new THREE.Vector3();
      sums.set(key, sum);
    }
    sum.x += normals.getX(i);
    sum.y += normals.getY(i);
    sum.z += normals.getZ(i);
  }
  for (let i = 0; i < positions.length / 3; i++) {
    if (normals.getY(i) <= NORMAL_UP_EPSILON) continue;
    const key = vertexKey(grid, positions[i * 3], positions[i * 3 + 2]);
    const sum = sums.get(key)!;
    const len = Math.hypot(sum.x, sum.y, sum.z) || 1;
    normals.setXYZ(i, sum.x / len, sum.y / len, sum.z / len);
  }
}

/**
 * Incrementally update a terrain geometry for a few changed tiles, instead
 * of rebuilding the whole mesh. Rewrites the affected tiles' triangles
 * (each changed tile plus its 8 neighbours, whose shared corners can move)
 * in place, then re-smooths the normals of exactly the positions those
 * tiles touch. The vertex count per tile never changes, so no other tile's
 * vertices move. A full rebuild is still the right call for a new world
 * (reset) — this is for the small per-tick deltas.
 */
export function patchTerrainGeometry(
  geometry: THREE.BufferGeometry,
  grid: SpatialGrid,
  colors: THREE.Color[],
  changedTileIndices: number[],
): void {
  const tileVertexRanges = geometry.userData.tileVertexRanges as Int32Array | undefined;
  const positionToTriangles = geometry.userData.positionToTriangles as
    | Map<number, number[]>
    | undefined;
  if (!tileVertexRanges || !positionToTriangles) return;
  const posAttr = geometry.attributes.position as THREE.BufferAttribute;
  const colorAttr = geometry.attributes.color as THREE.BufferAttribute;
  const normalAttr = geometry.attributes.normal as THREE.BufferAttribute;
  const positions = posAttr.array as Float32Array;

  // Affected tiles: each changed tile plus its 8 neighbours (a corner's
  // height blends its 4 surrounding tiles, so a neighbour's triangles can
  // move when this tile changes).
  const affected = new Set<number>();
  for (const idx of changedTileIndices) {
    const x = idx % grid.width;
    const y = Math.floor(idx / grid.width);
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx,
          ny = y + dy;
        if (grid.inBounds(nx, ny)) affected.add(grid.index(nx, ny));
      }
  }

  // Rewrite the affected tiles' triangles in place.
  for (const tileIndex of affected) {
    const x = tileIndex % grid.width;
    const y = Math.floor(tileIndex / grid.width);
    const tris = tileTriangles(grid, colors, x, y);
    const startVertex = tileVertexRanges[tileIndex * 2];
    const vertexCount = tileVertexRanges[tileIndex * 2 + 1];
    if (tris.positions.length / 3 !== vertexCount) continue; // safety: never shift neighbours
    for (let v = 0; v < vertexCount; v++) {
      posAttr.setXYZ(startVertex + v, tris.positions[v * 3], tris.positions[v * 3 + 1], tris.positions[v * 3 + 2]);
      colorAttr.setXYZ(startVertex + v, tris.colors[v * 3], tris.colors[v * 3 + 1], tris.colors[v * 3 + 2]);
    }
  }

  // Re-smooth the normals of the positions the change touches. This must
  // cover every vertex in the AFFECTED tiles, not just the changed ones:
  // a neighbour tile's center normal moves when a corner it shares with a
  // changed tile moves, even though the neighbour's own type never changed.
  // The position->triangles map is complete (it holds every triangle at a
  // position, including ones outside the affected set), so recomputing a
  // position that did not actually move just returns its old normal.
  const touchedKeys = new Set<number>();
  for (const tileIndex of affected) {
    const startVertex = tileVertexRanges[tileIndex * 2];
    const vertexCount = tileVertexRanges[tileIndex * 2 + 1];
    for (let v = 0; v < vertexCount; v++) {
      const vi = startVertex + v;
      if (normalAttr.getY(vi) <= NORMAL_UP_EPSILON) continue; // skirt bottoms keep their own normal
      touchedKeys.add(vertexKey(grid, positions[vi * 3], positions[vi * 3 + 2]));
    }
  }
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const face = new THREE.Vector3();
  for (const key of touchedKeys) {
    const tris = positionToTriangles.get(key);
    if (!tris || tris.length === 0) continue;
    const sum = new THREE.Vector3();
    for (const t of tris) {
      const a = t * 3;
      e1.set(
        positions[(a + 1) * 3] - positions[a * 3],
        positions[(a + 1) * 3 + 1] - positions[a * 3 + 1],
        positions[(a + 1) * 3 + 2] - positions[a * 3 + 2],
      );
      e2.set(
        positions[(a + 2) * 3] - positions[a * 3],
        positions[(a + 2) * 3 + 1] - positions[a * 3 + 1],
        positions[(a + 2) * 3 + 2] - positions[a * 3 + 2],
      );
      face.crossVectors(e1, e2);
      if (face.lengthSq() === 0) continue;
      face.normalize();
      // Only upward-facing triangles contribute to a top vertex's normal.
      // The epsilon matches the full rebuild: skirt faces are horizontal
      // (y ~= 0) and must not pollute the average either way.
      if (face.y <= NORMAL_UP_EPSILON) continue;
      sum.add(face);
    }
    if (sum.lengthSq() === 0) continue;
    sum.normalize();
    // Write the smoothed normal to every top vertex at this position.
    for (const t of tris) {
      for (let v = 0; v < 3; v++) {
        const vi = t * 3 + v;
        if (normalAttr.getY(vi) <= NORMAL_UP_EPSILON) continue;
        if (vertexKey(grid, positions[vi * 3], positions[vi * 3 + 2]) !== key) continue;
        normalAttr.setXYZ(vi, sum.x, sum.y, sum.z);
      }
    }
  }

  posAttr.needsUpdate = true;
  colorAttr.needsUpdate = true;
  normalAttr.needsUpdate = true;
  geometry.computeBoundingSphere();
}
