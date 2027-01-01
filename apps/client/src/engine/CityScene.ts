/**
 * CityScene — Three.js viewport for Autopolis.
 *
 * Performance strategy: the entire tile grid is ONE InstancedMesh (one draw call
 * for 4k+ tiles), with per-instance color and transforms. Depth comes from a
 * baked per-face vertex shade (top lit, sides dark) multiplied by per-instance
 * ambient occlusion (crevices next to taller neighbors) — fully instanced, zero
 * per-frame cost. A real shadow map grounds buildings, cars, and people.
 *
 * CityScene wires three owned subsystems: TileRenderer (tiles + overlays +
 * selection/hover), WeatherSystem (sky, fog, lights, rain, water animation),
 * and InputHandler (pointer/raycast, click selection, resize).
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SpatialGrid, type TileType } from '@autopolis/core';
import { CityLife } from './entities';
import { buildStructures, tileHeight, type Structures } from './structures';
import { TileRenderer } from './TileRenderer';
import { WeatherSystem } from './WeatherSystem';
import { InputHandler } from './InputHandler';
import { DisasterFX, findDisasterDamage, type DisasterKind } from './DisasterFX';

export type Weather = 'clear' | 'rain' | 'storm';

export interface TileSelection {
  x: number;
  y: number;
  type: TileType;
  name: string;
  elevation: number;
}

export interface SceneStats {
  fps: number;
  tiles: number;
}

/** Resource coverage visualization mode. */
export type OverlayMode = 'none' | 'power' | 'water';

export interface OverlayResources {
  power: number[];
  water: number[];
}

export interface SceneCallbacks {
  onSelection?: (selection: TileSelection | null) => void;
  onStats?: (stats: SceneStats) => void;
  /** Visible population/traffic counts after a grid rebuild. */
  onLife?: (life: { citizens: number; cars: number; ships: number; trains: number }) => void;
}

export { rainCount } from './WeatherSystem';

const MAX_DEVICE_PIXEL_RATIO = 2;

/** Seconds a camera fly-to takes (story focus). */
const FOCUS_FLIGHT_S = 0.9;
/** Seconds the tile keeps pulsing after the camera arrives. */
const FOCUS_PULSE_S = 1.6;
/** Pulse frequency — full expand/contract cycles per second. */
const FOCUS_PULSE_HZ = 1.4;

export class CityScene {
  private readonly container: HTMLElement;
  private grid: SpatialGrid;
  private readonly callbacks: SceneCallbacks;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private structures: Structures;
  private cityLife: CityLife;
  private readonly tileRenderer: TileRenderer;
  private readonly weatherSystem: WeatherSystem;
  private readonly inputHandler: InputHandler;
  private readonly disasterFX: DisasterFX;
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  private readonly timer = new THREE.Timer();
  private selection: TileSelection | null = null;
  /** In-flight camera fly-to (story focus): lerp the orbit target. */
  private focusTween: { from: THREE.Vector3; to: THREE.Vector3; t: number } | null = null;
  /** Tile the selection ring pulses on while a story focus is fresh. */
  private focusPulseUntil = -1;
  private frames = 0;
  private fpsWindow = 0;
  private disposed = false;
  /**
   * Last pointer/camera the hover raycast ran with. The raycast against
   * the terrain mesh is the per-frame hot spot, but the hovered tile only
   * changes when the pointer or the camera moves — when both are still,
   * the raycast is skipped. (OrbitControls moves the camera while the
   * user drags, so orbiting still re-raycasts every frame, as it should.)
   */
  private lastHoverPointer = new THREE.Vector2(-2, -2);
  private lastHoverCameraPos = new THREE.Vector3();
  private lastHoverCameraQuat = new THREE.Quaternion();

  constructor(container: HTMLElement, grid: SpatialGrid, callbacks: SceneCallbacks = {}) {
    this.container = container;
    this.grid = grid;
    this.callbacks = callbacks;
    const { width, height } = grid;
    const extent = Math.max(width, height);

    // Renderer
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_DEVICE_PIXEL_RATIO));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(this.renderer.domElement);

    // Camera — default isometric-style vantage, free orbit after that
    this.camera = new THREE.PerspectiveCamera(
      45,
      container.clientWidth / Math.max(container.clientHeight, 1),
      0.5,
      extent * 10,
    );
    const camDist = extent * 0.85;
    this.camera.position.set(camDist, camDist * 1.05, camDist);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 0, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = extent * 0.08;
    this.controls.maxDistance = extent * 6;
    this.controls.maxPolarAngle = Math.PI / 2.05;

    // Lights
    const hemiLight = new THREE.HemisphereLight(0xdfe9ff, 0x2e3a2c, 1.15);
    this.scene.add(hemiLight);
    const sunLight = new THREE.DirectionalLight(0xfff4e0, 2.2);
    sunLight.position.set(camDist * 0.6, camDist * 1.4, camDist * 0.8);
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.set(2048, 2048);
    const sh = sunLight.shadow.camera;
    const s = extent * 0.72;
    sh.left = -s;
    sh.right = s;
    sh.top = s;
    sh.bottom = -s;
    sh.near = 1;
    sh.far = extent * 4;
    sunLight.shadow.bias = -0.0004;
    sunLight.shadow.normalBias = 0.03;
    this.scene.add(sunLight);
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.16));

    // Sky — gradient background, fog, rain; weather tracks the visible state.
    this.weatherSystem = new WeatherSystem(this.scene, hemiLight, sunLight, extent, () => this.grid);

    // Postprocessing: subtle bloom + vignette-free tone mapping pass.
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(container.clientWidth, container.clientHeight), 0.14, 0.5, 0.85);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    // World geometry: tiles, grid lines, selection ring, hover outline, water.
    this.tileRenderer = new TileRenderer(this.scene, this.renderer.domElement, this.grid);
    this.structures = buildStructures(this.grid);
    this.cityLife = new CityLife(this.scene, this.grid);
    this.disasterFX = new DisasterFX(this.scene);
    // Debug/verification hook — lets the console sample live entity positions.
    (window as unknown as Record<string, unknown>).__autopolisLife = this.cityLife;
    this.scene.add(...this.structures.meshes);
    this.emitLife();

    // Input: pointer/raycast hover, click selection, viewport resize.
    this.inputHandler = new InputHandler(container, this.renderer, this.camera, this.composer, {
      onSelect: () => this.selectHovered(),
      onPointerLeave: () => this.tileRenderer.clearHover(),
    });

    this.renderer.setAnimationLoop(() => this.loop());
  }

  /** Change the global weather: sky, fog, lights, rain. */
  setWeather(weather: Weather): void {
    this.weatherSystem.setWeather(weather);
  }

  private loop(): void {
    if (this.disposed) return;
    this.timer.update();
    const dt = Math.min(this.timer.getDelta(), 0.1);
    const elapsed = this.timer.getElapsed();
    this.cityLife.update(dt);
    this.updateFocus(dt, elapsed);
    this.controls.update();
    // Hover raycast only when the pointer or the camera moved since the
    // last raycast — idle frames skip the terrain-mesh raycast entirely.
    const pointer = this.inputHandler.pointer;
    const cameraMoved =
      !this.camera.position.equals(this.lastHoverCameraPos) ||
      !this.camera.quaternion.equals(this.lastHoverCameraQuat);
    if (
      !pointer.equals(this.lastHoverPointer) ||
      cameraMoved
    ) {
      this.tileRenderer.updateHover(this.inputHandler.raycaster, pointer, this.camera);
      this.lastHoverPointer.copy(pointer);
      this.lastHoverCameraPos.copy(this.camera.position);
      this.lastHoverCameraQuat.copy(this.camera.quaternion);
    }
    this.weatherSystem.animateWater(elapsed, this.tileRenderer);
    this.weatherSystem.update(dt);
    // Disaster FX advance here; the quake offset rides on the camera for
    // this frame only, then comes straight off so OrbitControls never sees it.
    const shake = this.disasterFX.update(dt);
    if (shake.lengthSq() > 0) this.camera.position.add(shake);
    this.composer.render();
    if (shake.lengthSq() > 0) this.camera.position.sub(shake);

    this.frames++;
    if (elapsed - this.fpsWindow >= 0.5) {
      const fps = this.frames / (elapsed - this.fpsWindow);
      this.frames = 0;
      this.fpsWindow = elapsed;
      this.callbacks.onStats?.({ fps, tiles: this.grid.width * this.grid.height });
    }
  }

  /**
   * Fly the camera to a tile and pulse the selection ring on it (a story
   * said something happened here). The orbit target lerps in world space —
   * the camera keeps its current angle and distance, so the flight reads
   * as a glide toward the site rather than a cut. Out-of-bounds tiles are
   * ignored: a stale story must not yank the camera at nothing.
   */
  focusTile(x: number, y: number): void {
    const { width, height } = this.grid;
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const groundY = tileHeight(this.grid.get(x, y), this.grid.getElevation(x, y));
    const to = new THREE.Vector3(x - width / 2, groundY, y - height / 2);
    this.focusTween = { from: this.controls.target.clone(), to, t: 0 };
    const selection = this.tileRenderer.showSelectionAt(x, y);
    if (selection) {
      this.selection = selection;
      this.callbacks.onSelection?.(selection);
    }
    this.focusPulseUntil = this.timer.getElapsed() + FOCUS_PULSE_S;
  }

  /** Drop any in-flight story focus and reset the ring to rest. */
  private cancelFocus(): void {
    this.focusTween = null;
    this.focusPulseUntil = -1;
    this.tileRenderer.selectionRing.scale.setScalar(1);
  }

  /** Advance the story-focus flight and the ring pulse under it. */
  private updateFocus(dt: number, elapsed: number): void {
    const ring = this.tileRenderer.selectionRing;
    if (this.focusTween) {
      const tween = this.focusTween;
      // Smoothstep ease — slow in, slow out; OrbitControls damping keeps it fluid.
      tween.t = Math.min(1, tween.t + dt / FOCUS_FLIGHT_S);
      const e = tween.t * tween.t * (3 - 2 * tween.t);
      this.controls.target.lerpVectors(tween.from, tween.to, e);
      if (tween.t >= 1) this.focusTween = null;
    }
    if (elapsed < this.focusPulseUntil) {
      // Breathe the ring: one expand/contract cycle per pulse beat.
      const beat = Math.abs(Math.sin(elapsed * Math.PI * FOCUS_PULSE_HZ));
      ring.scale.setScalar(1 + 0.4 * beat);
    } else {
      ring.scale.setScalar(1);
      this.focusPulseUntil = -1;
    }
  }

  private selectHovered(): void {
    const selection = this.tileRenderer.selectHovered();
    if (selection) this.callbacks.onSelection?.(selection);
  }

  /**
   * Swap in a new authoritative grid (server state). Rebuilds tile geometry in
   * place — camera, controls, and lighting are untouched, so god-mode watching
   * is never interrupted by city updates. When `disasterKind` is given and
   * the diff shows destroyed tiles, the disaster FX plays at the damage site.
   */
  replaceGrid(grid: SpatialGrid, disasterKind?: DisasterKind): void {
    const damaged = findDisasterDamage(this.grid, grid);
    this.grid = grid;
    // The terrain mesh is rebuilt — force a hover re-raycast next frame so
    // the outline re-seats on the new surface under a stationary pointer.
    this.lastHoverPointer.set(-2, -2);
    this.tileRenderer.replaceGrid(grid);
    this.selection = null;
    this.callbacks.onSelection?.(null);
    // A world swap invalidates any in-flight story focus — the target tile
    // belongs to the old city.
    this.cancelFocus();

    // Rebuild the built environment + population choreography for the new grid.
    for (const mesh of this.structures.meshes) {
      this.scene.remove(mesh);
      this.disposeObject(mesh);
    }
    this.structures = buildStructures(this.grid);
    this.scene.add(...this.structures.meshes);
    this.cityLife.rebuild(this.grid);
    this.emitLife();

    // Disaster FX: if the diff found destroyed tiles and the caller named
    // the kind, play the effect at the damage centroid. No damage (or no
    // kind) means a normal tick — nothing plays.
    if (disasterKind && damaged.length > 0) {
      const cx = this.grid.width / 2;
      const cz = this.grid.height / 2;
      let sx = 0;
      let sz = 0;
      for (const t of damaged) {
        sx += t.x - cx;
        sz += t.y - cz;
      }
      const centerX = sx / damaged.length;
      const centerZ = sz / damaged.length;
      const centerTileX = Math.round(centerX + cx);
      const centerTileY = Math.round(centerZ + cz);
      const groundY = tileHeight(
        this.grid.get(centerTileX, centerTileY),
        this.grid.getElevation(centerTileX, centerTileY),
      );
      this.disasterFX.trigger(
        disasterKind,
        new THREE.Vector3(centerX, groundY, centerZ),
      );
    }
  }

  /**
   * Incrementally update the scene for a few changed tiles (a world:delta),
   * instead of rebuilding the whole mesh. The terrain surface is patched
   * in place; the built environment and population choreography are
   * rebuilt (cheap — a few ms — and they need the new grid for paths and
   * counts). `damagedTileIndices` are the changed tiles that went from a
   * built type to grass; when a disaster kind is given, the FX plays at
   * their centroid, exactly as replaceGrid does for a full sync.
   */
  patchGrid(
    grid: SpatialGrid,
    changedTileIndices: number[],
    disasterKind?: DisasterKind,
    damagedTileIndices?: number[],
  ): void {
    this.grid = grid;
    // The terrain surface changed under the pointer — force a hover
    // re-raycast next frame so the outline re-seats on the new surface.
    this.lastHoverPointer.set(-2, -2);
    this.tileRenderer.patchTiles(grid, changedTileIndices);
    this.selection = null;
    this.callbacks.onSelection?.(null);
    // Same rule as a full swap: the focused tile may no longer exist.
    this.cancelFocus();

    // Rebuild the built environment + population choreography for the new grid.
    for (const mesh of this.structures.meshes) {
      this.scene.remove(mesh);
      this.disposeObject(mesh);
    }
    this.structures = buildStructures(this.grid);
    this.scene.add(...this.structures.meshes);
    this.cityLife.rebuild(this.grid);
    this.emitLife();

    // Disaster FX: play at the damage centroid when the caller named the
    // kind and there is damage. No damage (or no kind) means a normal tick.
    if (disasterKind && damagedTileIndices && damagedTileIndices.length > 0) {
      const cx = this.grid.width / 2;
      const cz = this.grid.height / 2;
      let sx = 0;
      let sz = 0;
      for (const idx of damagedTileIndices) {
        sx += (idx % this.grid.width) - cx;
        sz += Math.floor(idx / this.grid.width) - cz;
      }
      const centerX = sx / damagedTileIndices.length;
      const centerZ = sz / damagedTileIndices.length;
      const centerTileX = Math.round(centerX + cx);
      const centerTileY = Math.round(centerZ + cz);
      const groundY = tileHeight(
        this.grid.get(centerTileX, centerTileY),
        this.grid.getElevation(centerTileX, centerTileY),
      );
      this.disasterFX.trigger(
        disasterKind,
        new THREE.Vector3(centerX, groundY, centerZ),
      );
    }
  }

  private emitLife(): void {
    const life = this.cityLife.report();
    this.callbacks.onLife?.(life);
  }

  /** Toggle the resource coverage overlay ('none' | 'power' | 'water'). */
  setOverlay(mode: OverlayMode, resources: OverlayResources | null): void {
    this.tileRenderer.setOverlay(mode, resources);
  }

  private disposeObject(obj: THREE.Object3D): void {
    obj.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      if (mesh.material) {
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) m.dispose();
      }
    });
  }

  dispose(): void {
    this.disposed = true;
    this.renderer.setAnimationLoop(null);
    this.controls.dispose();
    this.inputHandler.dispose();

    this.cityLife.dispose(this.scene);
    this.disasterFX.dispose();
    this.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      if (mesh.material) {
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) m.dispose();
      }
    });
    this.weatherSystem.dispose();
    this.composer.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}