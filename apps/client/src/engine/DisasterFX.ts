/**
 * DisasterFX — the visual payoff for god-mode disasters.
 *
 * Disasters used to land silently: tiles just changed type. Now each kind
 * reads on screen for a few seconds after the new grid arrives:
 *   fire       — a warm point light blooms at the damage site, embers spit
 *                upward, and a column of smoke rises and thins out.
 *   earthquake — the camera shakes (decaying, ~0.8s) as if the ground moved.
 *   flood      — a translucent blue surge ring expands from the damage site
 *                and fades, like water rushing in.
 *
 * The damage site is found by diffing the grid the scene is replacing
 * against the new one: tiles that were built (road/rail/zone/plant/tower)
 * and are now grass were destroyed. Normal development never reverts a
 * built tile to grass, so the diff is a clean disaster signal.
 */
import * as THREE from 'three';
import { SpatialGrid, TILE_TYPES, type TileType } from '@autopolis/core';

export type DisasterKind = 'fire' | 'earthquake' | 'flood';

/** Tile types that count as "built" — if one becomes grass, it was destroyed. */
const BUILT_TYPES: Set<TileType> = new Set([
  TILE_TYPES.ROAD,
  TILE_TYPES.RAIL,
  TILE_TYPES.RESIDENTIAL,
  TILE_TYPES.COMMERCIAL,
  TILE_TYPES.INDUSTRIAL,
  TILE_TYPES.POWER_PLANT,
  TILE_TYPES.WATER_TOWER,
]);

/**
 * Tiles that were built in `oldGrid` and are grass in `newGrid` — the
 * disaster's damage footprint, in tile coordinates. Empty when nothing
 * was destroyed (a normal development tick).
 */
export function findDisasterDamage(
  oldGrid: SpatialGrid,
  newGrid: SpatialGrid,
): { x: number; y: number }[] {
  const damaged: { x: number; y: number }[] = [];
  const w = Math.min(oldGrid.width, newGrid.width);
  const h = Math.min(oldGrid.height, newGrid.height);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (BUILT_TYPES.has(oldGrid.get(x, y)) && newGrid.get(x, y) === TILE_TYPES.GRASS) {
        damaged.push({ x, y });
      }
    }
  }
  return damaged;
}

/** Soft radial-gradient sprite for smoke/ember particles. */
function makeSoftTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  // getContext('2d') is null in jsdom (no canvas package) — the texture is
  // still valid, just blank; the particle lifecycle works either way.
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.4, 'rgba(255,255,255,0.6)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

interface ParticleBurst {
  points: THREE.Points;
  velocities: Float32Array;
  life: number;
  maxLife: number;
  baseSize: number;
  gravity: number;
}

const FIRE_LIGHT_DURATION = 3.0;
const SMOKE_DURATION = 3.5;
const EMBER_DURATION = 1.6;
const QUAKE_DURATION = 0.9;
const FLOOD_RING_DURATION = 2.2;

export class DisasterFX {
  private readonly scene: THREE.Scene;
  private readonly softTexture: THREE.CanvasTexture;
  private fireLight: THREE.PointLight | null = null;
  private fireLightLife = 0;
  private bursts: ParticleBurst[] = [];
  private quakeLife = 0;
  private floodRing: THREE.Mesh | null = null;
  private floodRingLife = 0;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.softTexture = makeSoftTexture();
  }

  /** Start the effect for a disaster at `center` (world coords, y = ground). */
  trigger(kind: DisasterKind, center: THREE.Vector3): void {
    if (kind === 'fire') this.triggerFire(center);
    else if (kind === 'earthquake') this.triggerQuake();
    else this.triggerFlood(center);
  }

  private triggerFire(center: THREE.Vector3): void {
    // Warm light that blooms over the damage, then dies over ~3s.
    this.clearFireLight();
    const light = new THREE.PointLight(0xff6a2a, 60, 22, 1.8);
    light.position.copy(center).add(new THREE.Vector3(0, 2.5, 0));
    this.scene.add(light);
    this.fireLight = light;
    this.fireLightLife = FIRE_LIGHT_DURATION;

    // Embers: fast, bright, short-lived. Smoke: slow, grey, lingering.
    this.spawnBurst(center, 26, {
      color: 0xffa040,
      size: 0.55,
      speed: 3.2,
      spread: 1.1,
      life: EMBER_DURATION,
      gravity: 1.5,
      opacity: 0.95,
    });
    this.spawnBurst(center, 34, {
      color: 0x8a8a86,
      size: 1.6,
      speed: 1.4,
      spread: 1.6,
      life: SMOKE_DURATION,
      gravity: -0.6,
      opacity: 0.5,
    });
  }

  private triggerQuake(): void {
    this.quakeLife = QUAKE_DURATION;
  }

  private triggerFlood(center: THREE.Vector3): void {
    this.clearFloodRing();
    const geo = new THREE.RingGeometry(0.4, 1.0, 48);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x3d9db8,
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(geo, mat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.copy(center).add(new THREE.Vector3(0, 0.35, 0));
    this.scene.add(ring);
    this.floodRing = ring;
    this.floodRingLife = FLOOD_RING_DURATION;
  }

  private spawnBurst(
    center: THREE.Vector3,
    count: number,
    opts: {
      color: number;
      size: number;
      speed: number;
      spread: number;
      life: number;
      gravity: number;
      opacity: number;
    },
  ): void {
    const positions = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * opts.spread;
      positions[i * 3] = center.x + Math.cos(a) * r;
      positions[i * 3 + 1] = center.y + Math.random() * 0.4;
      positions[i * 3 + 2] = center.z + Math.sin(a) * r;
      velocities[i * 3] = Math.cos(a) * 0.4;
      velocities[i * 3 + 1] = opts.speed * (0.6 + Math.random() * 0.7);
      velocities[i * 3 + 2] = Math.sin(a) * 0.4;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: opts.color,
      size: opts.size,
      map: this.softTexture,
      transparent: true,
      opacity: opts.opacity,
      depthWrite: false,
    });
    const points = new THREE.Points(geo, mat);
    this.scene.add(points);
    this.bursts.push({
      points,
      velocities,
      life: opts.life,
      maxLife: opts.life,
      baseSize: opts.size,
      gravity: opts.gravity,
    });
  }

  /**
   * Advance all live effects. Returns the camera-shake offset for this
   * frame (zero when no quake is running) — the caller adds it to the
   * camera before rendering and subtracts it right after, so the
   * OrbitControls state is never disturbed.
   */
  update(dt: number): THREE.Vector3 {
    // Fire light: decay to nothing, then remove.
    if (this.fireLight) {
      this.fireLightLife -= dt;
      const t = Math.max(0, this.fireLightLife / FIRE_LIGHT_DURATION);
      this.fireLight.intensity = 60 * t * t;
      if (this.fireLightLife <= 0) this.clearFireLight();
    }

    // Particles: rise, drift, fade, and grow (smoke) or shrink (embers).
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i];
      b.life -= dt;
      if (b.life <= 0) {
        this.scene.remove(b.points);
        b.points.geometry.dispose();
        (b.points.material as THREE.Material).dispose();
        this.bursts.splice(i, 1);
        continue;
      }
      const attr = b.points.geometry.getAttribute('position') as THREE.BufferAttribute;
      const arr = attr.array as Float32Array;
      for (let j = 0; j < arr.length / 3; j++) {
        arr[j * 3] += b.velocities[j * 3] * dt;
        arr[j * 3 + 1] += b.velocities[j * 3 + 1] * dt;
        arr[j * 3 + 2] += b.velocities[j * 3 + 2] * dt;
        b.velocities[j * 3 + 1] -= b.gravity * dt;
      }
      attr.needsUpdate = true;
      const mat = b.points.material as THREE.PointsMaterial;
      const t = b.life / b.maxLife;
      mat.opacity = Math.max(0, t * 0.9);
      // Smoke grows as it rises; embers shrink as they burn out.
      mat.size = b.baseSize * (b.gravity < 0 ? 1 + (1 - t) * 1.6 : 0.4 + t * 0.6);
    }

    // Flood ring: expand and fade.
    if (this.floodRing) {
      this.floodRingLife -= dt;
      const t = Math.max(0, this.floodRingLife / FLOOD_RING_DURATION);
      const s = 1 + (1 - t) * 14;
      this.floodRing.scale.set(s, s, s);
      (this.floodRing.material as THREE.MeshBasicMaterial).opacity = 0.55 * t;
      if (this.floodRingLife <= 0) this.clearFloodRing();
    }

    // Quake: random offset, amplitude decaying to zero.
    if (this.quakeLife > 0) {
      this.quakeLife -= dt;
      const t = Math.max(0, this.quakeLife / QUAKE_DURATION);
      const amp = 0.55 * t * t;
      return new THREE.Vector3(
        (Math.random() - 0.5) * amp,
        (Math.random() - 0.5) * amp * 0.6,
        (Math.random() - 0.5) * amp,
      );
    }
    return new THREE.Vector3(0, 0, 0);
  }

  private clearFireLight(): void {
    if (!this.fireLight) return;
    this.scene.remove(this.fireLight);
    this.fireLight.dispose();
    this.fireLight = null;
  }

  private clearFloodRing(): void {
    if (!this.floodRing) return;
    this.scene.remove(this.floodRing);
    this.floodRing.geometry.dispose();
    (this.floodRing.material as THREE.Material).dispose();
    this.floodRing = null;
  }

  dispose(): void {
    this.clearFireLight();
    this.clearFloodRing();
    for (const b of this.bursts) {
      this.scene.remove(b.points);
      b.points.geometry.dispose();
      (b.points.material as THREE.Material).dispose();
    }
    this.bursts = [];
    this.softTexture.dispose();
  }
}
