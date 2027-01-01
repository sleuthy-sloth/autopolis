import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SpatialGrid, generateTerrain, TILE_TYPES, type CityStats, type SimSpeed } from '@autopolis/core';
import { CityScene, type OverlayMode, type SceneStats, type TileSelection, type Weather } from './engine/CityScene';
import type { DisasterKind } from './engine/DisasterFX';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { CityControls } from './ui/CityControls';
import { HelpPanel, readHelpPreference, dismissHelpPreference } from './ui/HelpPanel';
import { StoriesPanel } from './ui/StoriesPanel';
import { Charts } from './ui/Charts';
import { HUD, type PanelName } from './ui/HUD';
import { GodPanel, type GodActionInput } from './ui/GodPanel';
import type { HistoryPoint } from './ui/Charts';
import { useEngine, type CouncilStatus, type EngineMessage } from './useEngine';

const GRID_SIZE = 64;

interface ServerWorld {
  grid: SpatialGrid;
  stats: CityStats | null;
  resources: { power: number[]; water: number[] } | null;
  city: { treasury: number; taxRate: number; weather: Weather } | null;
  events: string[];
  history: HistoryPoint[];
  lastSavedTick: number | null;
}

export default function App() {
  const [seed, setSeed] = useState(() => Math.floor(Math.random() * 1_000_000_000));
  const mountRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<CityScene | null>(null);
  const [selection, setSelection] = useState<TileSelection | null>(null);
  const [stats, setStats] = useState<SceneStats | null>(null);
  const [life, setLife] = useState<{ citizens: number; cars: number; ships: number; trains: number } | null>(null);
  const [activePanel, setActivePanel] = useState<PanelName | null>(() => readHelpPreference() ? 'help' : null);
  const [confirmation, setConfirmation] = useState<'new-city' | 'load' | 'disaster' | null>(null);
  const [pendingDisaster, setPendingDisaster] = useState('');
  // Ref mirror of pendingDisaster: the replaceGrid effect reads it when the
  // disastered grid arrives (async), so the kind is consumed exactly once
  // without re-running the effect when the dialog state changes.
  const pendingDisasterRef = useRef('');
  const [overlay, setOverlay] = useState<OverlayMode>('none');
  // Council observability — pushed on every completed agent turn and with the
  // first full state. Kept outside serverWorld: deltas never carry it, so it
  // survives incremental syncs untouched.
  const [council, setCouncil] = useState<CouncilStatus | null>(null);
  const [serverWorld, setServerWorld] = useState<ServerWorld | null>(null);
  // Ref mirror of serverWorld: handleState is a stable callback, so it
  // reads the latest resources through this instead of closing over state.
  const serverWorldRef = useRef<ServerWorld | null>(null);
  serverWorldRef.current = serverWorld;
  // Authoritative grid the scene is showing, and the tick it is current at.
  // Deltas patch this grid in place (same object), so the replaceGrid
  // effect does not re-run; only a full state swaps the object.
  const gridRef = useRef<SpatialGrid | null>(null);
  const lastAppliedTickRef = useRef(-1);
  // send() lives behind useEngine, which takes handleState — so handleState
  // reaches it through this ref, set once the hook returns.
  const sendRef = useRef<(msg: unknown) => void>(() => {});

  // Standalone fallback: client-generated terrain (used until/unless the engine is up).
  const localGrid = useMemo(() => {
    const g = new SpatialGrid(GRID_SIZE, GRID_SIZE);
    generateTerrain(g, { seed });
    return g;
  }, [seed]);

  const activeGrid = serverWorld?.grid ?? localGrid;

  const handleState = useCallback((msg: EngineMessage) => {
    // Council messages ride the same handler; a full state also carries the
    // initial status so a freshly connected HUD is never blank.
    const rawCouncil = (msg as EngineMessage & { council?: unknown }).council;
    if (msg.type === 'council') {
      if (rawCouncil) setCouncil(rawCouncil as CouncilStatus);
      return;
    }
    // lastSavedTick rides along on world:state; type it narrowly here since
    // EngineMessage (useEngine) only declares the fields it interprets itself.
    const raw = msg as EngineMessage & { lastSavedTick?: unknown };
    const lastSavedTick = typeof raw.lastSavedTick === 'number' ? raw.lastSavedTick : null;
    const stats = (msg.stats as CityStats | undefined) ?? null;
    const city = (msg.city as { treasury: number; taxRate: number; weather: Weather } | undefined) ?? null;
    const events = (msg.events as string[] | undefined) ?? [];
    const history = (msg.history as HistoryPoint[] | undefined) ?? [];

    if (msg.type === 'world:delta') {
      // Incremental sync: patch the grid the scene is already showing.
      // The delta diffs from baseTick; if this client is not at baseTick
      // (missed a message, connected mid-stream) it cannot apply the patch,
      // so it asks for a full state instead of diverging silently.
      const baseTick = typeof msg.baseTick === 'number' ? msg.baseTick : -1;
      const grid = gridRef.current;
      if (!grid || baseTick !== lastAppliedTickRef.current) {
        sendRef.current({ type: 'resync' });
        return;
      }
      const tiles = (msg.tiles as [number, number, number][] | undefined) ?? [];
      // Damage for the FX: tiles that were a built type and are now grass.
      // Read the old types BEFORE patching.
      const damaged: number[] = [];
      for (const [idx, newType] of tiles) {
        const oldType = grid.get(idx % grid.width, Math.floor(idx / grid.width));
        if (oldType >= TILE_TYPES.ROAD && newType === TILE_TYPES.GRASS) damaged.push(idx);
      }
      const changed = grid.patch(tiles);
      lastAppliedTickRef.current = typeof msg.tick === 'number' ? msg.tick : lastAppliedTickRef.current;
      // Patch the resource coverage arrays the same way (delta carries
      // [index, value] pairs; a full state replaces them outright).
      const res = msg.resources as
        | { power?: [number, number][]; water?: [number, number][] }
        | undefined;
      const prevResources = serverWorldRef.current?.resources ?? null;
      let resources = prevResources;
      if (res && prevResources) {
        const power = [...prevResources.power];
        const water = [...prevResources.water];
        for (const [i, v] of res.power ?? []) power[i] = v;
        for (const [i, v] of res.water ?? []) water[i] = v;
        resources = { power, water };
      }
      // Consume a pending disaster kind for the FX, exactly once.
      const kind = pendingDisasterRef.current as DisasterKind | '';
      if (kind) {
        pendingDisasterRef.current = '';
        setPendingDisaster('');
      }
      sceneRef.current?.patchGrid(grid, changed, kind || undefined, damaged.length > 0 ? damaged : undefined);
      // Same grid object, new stats — the HUD re-renders, the replaceGrid
      // effect does not (the grid identity never changed).
      setServerWorld((prev) =>
        prev
          ? { ...prev, stats, city, events, history, resources, lastSavedTick }
          : prev,
      );
      return;
    }

    if (rawCouncil) setCouncil(rawCouncil as CouncilStatus);
    if (!msg.grid) return;
    const newGrid = SpatialGrid.deserialize(msg.grid as Parameters<typeof SpatialGrid.deserialize>[0]);
    gridRef.current = newGrid;
    lastAppliedTickRef.current = typeof msg.tick === 'number' ? msg.tick : -1;
    setServerWorld({
      grid: newGrid,
      stats,
      resources: (msg.resources as { power: number[]; water: number[] } | undefined) ?? null,
      city,
      events,
      history,
      lastSavedTick,
    });
  }, []);

  const { status, tick, speed, send, godAction, command } = useEngine(undefined, handleState);
  sendRef.current = send;

  // Mount the scene once; grid swaps happen in place via replaceGrid.
  useEffect(() => {
    if (!mountRef.current) return;
    const scene = new CityScene(mountRef.current, activeGrid, {
      onSelection: setSelection,
      onStats: setStats,
      onLife: setLife,
    });
    sceneRef.current = scene;
    return () => {
      scene.dispose();
      sceneRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Hand the pending disaster kind to the scene so it can play the FX at
    // the damage site; consumed once, then cleared.
    const kind = pendingDisasterRef.current as DisasterKind | '';
    sceneRef.current?.replaceGrid(activeGrid, kind || undefined);
    if (kind) {
      pendingDisasterRef.current = '';
      setPendingDisaster('');
    }
  }, [activeGrid]);

  useEffect(() => {
    sceneRef.current?.setOverlay(overlay, serverWorld?.resources ?? null);
  }, [overlay, serverWorld]);

  useEffect(() => {
    if (serverWorld?.city?.weather) sceneRef.current?.setWeather(serverWorld.city.weather);
  }, [serverWorld?.city?.weather]);

  useEffect(() => { setSelection(null); }, [activeGrid.seed]);

  const newSeed = (): void => {
    setSelection(null);
    // Pick the seed here and send it along, so the engine reseeds to the
    // exact world the viewport shows — a bare reset used to let the server
    // roll its own seed, and the two never agreed.
    const next = Math.floor(Math.random() * 1_000_000_000);
    setSeed(next);
    if (status === 'connected') {
      send({ type: 'reset', seed: next }); // engine regenerates + broadcasts the new world
    } else {
      setServerWorld(null);
    }
  };

  const godActionHandler = (a: GodActionInput): void => {
    if (status === 'connected') godAction(a);
  };

  // Speed lives on the engine (it owns the clock); the HUD only asks. The
  // reply comes back as its own `speed` message and updates every client.
  const changeSpeed = (next: SimSpeed): void => {
    if (status === 'connected') send({ type: 'set_speed', speed: next });
  };

  const grantTreasury = (): void => {
    if (status === 'connected') command('grant', 1000);
  };

  const setWeather = (w: Weather): void => {
    if (status === 'connected') command('weather', undefined, w);
  };

  const triggerDisaster = (kind: string): void => {
    if (status === 'connected') command('disaster', undefined, kind);
  };

  const saveCity = (): void => {
    if (status === 'connected') command('save');
  };

  const loadCity = (): void => {
    if (status === 'connected') command('load');
  };

  const lastSavedTick = serverWorld?.lastSavedTick ?? null;
  const hasResources = status === 'connected' && serverWorld?.resources != null;
  useEffect(() => { if (!hasResources) setOverlay('none'); }, [hasResources]);
  const changePanel = (panel: PanelName | null): void => {
    if (activePanel === 'help') dismissHelpPreference();
    setActivePanel(panel);
  };
  const diagnostics = <dl className="world-details">
    <dt>Seed</dt><dd>{activeGrid.seed}</dd><dt>Biome</dt><dd>{activeGrid.biome}</dd>
    <dt>Grid</dt><dd>{activeGrid.width} × {activeGrid.height}</dd><dt>Simulation tick</dt><dd>{tick ?? '—'}</dd>
    <dt>Frame rate</dt><dd>{stats ? `${stats.fps.toFixed(0)} fps` : '—'}</dd>
    <dt>Rendered tiles</dt><dd>{stats?.tiles.toLocaleString() ?? '—'}</dd>
    {life && <><dt>Visible citizens</dt><dd>{life.citizens}</dd><dt>Vehicles</dt><dd>{life.cars} cars, {life.ships} ships, {life.trains} trains</dd></>}
  </dl>;
  // A story that names a location flies the camera there — the viewport is
  // always mounted, so this works whether the Stories drawer is open or not.
  const focusStory = useCallback((focus: { x: number; y: number }): void => {
    sceneRef.current?.focusTile(focus.x, focus.y);
  }, []);
  const panelContent = activePanel === 'stories' ?
    <StoriesPanel events={serverWorld?.events ?? []} tick={tick} connected={status === 'connected'} onFocus={focusStory} /> :
    activePanel === 'trends' ? <Charts history={serverWorld?.history ?? []} /> :
    activePanel === 'help' ? <HelpPanel status={status} hasWorld={serverWorld !== null} onDismiss={() => changePanel(null)} /> :
    activePanel === 'city' ? <CityControls connected={status === 'connected'} lastSavedTick={lastSavedTick}
      onSave={saveCity} onLoad={() => setConfirmation('load')} onNewCity={() => setConfirmation('new-city')} diagnostics={diagnostics} /> :
    activePanel === 'intervene' ? <GodPanel disabled={status !== 'connected' || !serverWorld?.city} grid={activeGrid}
      taxRate={serverWorld?.city?.taxRate ?? null} weather={serverWorld?.city?.weather ?? 'clear'}
      onAction={godActionHandler} onGrant={grantTreasury} onWeather={setWeather}
      onDisaster={kind => { setPendingDisaster(kind); pendingDisasterRef.current = kind; setConfirmation('disaster'); }} /> : null;

  return (
    <div className="app">
      <div ref={mountRef} className="viewport" />
      <div className="vignette" />
      <HUD selection={selection} cityStats={serverWorld?.stats ?? null} city={serverWorld?.city ?? null}
        serverStatus={status} hasWorld={serverWorld !== null} overlay={overlay} hasResources={hasResources}
        activePanel={activePanel} onPanelChange={changePanel} onOverlayChange={setOverlay} panelContent={panelContent}
        speed={speed} onSpeedChange={changeSpeed} council={council} />
      {confirmation && <ConfirmDialog
        title={confirmation === 'new-city' ? 'Start a new city?' : confirmation === 'load' ? 'Load your saved city?' : `Trigger ${pendingDisaster}?`}
        description={confirmation === 'disaster' ? 'This damages the current city and costs treasury funds.' : 'This replaces the current world. Unsaved progress may be lost.'}
        confirmLabel={confirmation === 'new-city' ? 'New city' : confirmation === 'load' ? 'Load saved city' : `Trigger ${pendingDisaster}`}
        onCancel={() => { setConfirmation(null); setPendingDisaster(''); pendingDisasterRef.current = ''; }}
        onFocusFallback={() => document.querySelector<HTMLButtonElement>('[data-nav="city"]')?.focus()}
        onConfirm={() => {
          if (confirmation === 'new-city') newSeed();
          else if (confirmation === 'load' && status === 'connected') { setSelection(null); loadCity(); }
          else if (confirmation === 'disaster' && status === 'connected') triggerDisaster(pendingDisaster);
          setConfirmation(null);
        }} />}

    </div>
  );
}
