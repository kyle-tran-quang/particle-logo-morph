import { DEFAULT_ARTWORK, DEFAULT_PARAMS, clone, mergeDeep } from './engine/defaults';
import type { DeepPartial } from './engine/defaults';
import { loopDuration } from './engine/timeline';
import { geometryClient } from './engine/geometry/client';
import { analyseConnector } from './engine/geometry/connector';
import { paintPart, partColorsFromMap, recolourRaster } from './engine/geometry/recolour';
import type { ColorMap } from './engine/geometry/recolour';
import type { AnalyseResult } from './engine/geometry/client';
import { createPlayer } from './engine/gl/player';
import type {
  ArtworkSettings, ConnectorAnalysis, ConnectorSuggestion, FitResult, Params, PlayerApi, PlayerState, Role,
} from './engine/types';
import type { ParamGroup, PresetInfo, StudioApi, StudioSnapshot } from './studio-types';
import maximoSvg from './presets/maximo.svg?raw';
import watsonxSvg from './presets/watsonx.svg?raw';
import cloudHybridLinkSvg from './presets/cloud-hybrid-link.svg?raw';
import dataPowerSvg from './presets/datapower.svg?raw';
import fusionSvg from './presets/fusion.svg?raw';
import mqSvg from './presets/mq.svg?raw';

export const PRESETS: PresetInfo[] = [
  { id: 'maximo', label: 'IBM Maximo Application Suite', svg: maximoSvg },
  { id: 'cloud-hybrid-link', label: 'IBM Cloud Hybrid Link', svg: cloudHybridLinkSvg },
  { id: 'datapower', label: 'IBM DataPower', svg: dataPowerSvg },
  { id: 'fusion', label: 'IBM Fusion', svg: fusionSvg },
  { id: 'mq', label: 'IBM MQ', svg: mqSvg },
  { id: 'watsonx', label: 'IBM watsonx', svg: watsonxSvg },
];

const STORE_KEY = 'particle-logo-studio.v1';
const MAX_SVG_BYTES = 2 * 1024 * 1024;
const IDLE_PLAYER: PlayerState = { t: 0, duration: 8, playing: false, speed: 1, fps: 0, drawn: 0, quality: 1 };

const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const SPLIT_KEYS = ['splitMode', 'minArea', 'coreFrac', 'splitAngle'] as const;

/**
 * Saves / imported settings written before auto-fit existed have no `autoFit` key. mergeDeep would fill in the
 * default (true) and the first analyse would then replace the user's custom split with the fitted one. Keep their
 * split exactly as saved: a stored artwork without an explicit `autoFit` boolean loads with autoFit = false.
 */
function withLegacyAutoFit(merged: ArtworkSettings, stored: unknown): ArtworkSettings {
  const hasFlag = !!stored && typeof stored === 'object' && typeof (stored as { autoFit?: unknown }).autoFit === 'boolean';
  return stored && typeof stored === 'object' && !hasFlag ? { ...merged, autoFit: false } : merged;
}

function createStudio(): StudioApi {
  /* ---------------- persisted state ---------------- */
  let params: Params = clone(DEFAULT_PARAMS);
  let artwork: ArtworkSettings = { svgText: PRESETS[0].svg, ...clone(DEFAULT_ARTWORK) };
  let presetId: string | null = 'maximo';
  let fileName: string | null = null;
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      params = mergeDeep(params, s.params);
      artwork = withLegacyAutoFit(mergeDeep(artwork, s.artwork), s.artwork);
      // a preset that no longer exists (e.g. the removed 'sample') keeps its artwork but shows as custom
      presetId = PRESETS.some((p) => p.id === s.presetId) ? s.presetId : null;
      fileName = s.fileName ?? null;
    }
  } catch { /* ignore corrupt storage */ }

  /* ---------------- runtime state ---------------- */
  let status: StudioSnapshot['status'] = 'idle';
  let error: string | null = null;
  let notice: string | null = null;
  let gpuError: string | null = null;
  let analysed: AnalyseResult | null = null;
  let lastFit: FitResult | null = null;
  let connector: ConnectorAnalysis | null = null;
  let appliedSuggestion: string | null = null;
  /** set when an artwork was newly loaded: the next successful analyse applies fit.shape / fit.exponent to params */
  let pendingApplyFit = false;
  let roles: Role[] = [];
  /** colour overrides per pool pixel: independent of the split, so they survive re-segmentation. Cleared when the artwork changes. */
  let colorMap: ColorMap | null = null;
  /** raster frame (framed SVG text) the colorMap was painted on; a different frame means different pixels */
  let colorFrame = '';
  /** per-part view of colorMap for the UI (index = part id, null = artwork colour) */
  let partColors: (string | null)[] = [];
  /** the analysed raster with colorMap painted in; rebuilt lazily, dropped whenever analysed or colorMap change */
  let recoloured: AnalyseResult['raster'] | null = null;
  let derived: StudioSnapshot['derived'] = null;
  let exporting: StudioSnapshot['exporting'] = null;
  let exportAbort: AbortController | null = null;
  let player: PlayerApi | null = null;
  let canvasEl: HTMLCanvasElement | null = null;
  let snap: StudioSnapshot;
  const listeners = new Set<() => void>();
  const playerListeners = new Set<(s: PlayerState) => void>();
  let unsubPlayer: (() => void) | null = null;
  let analyseToken = 0;
  let buildToken = 0;
  let firstGeometry = true;
  let analyseTimer = 0, buildTimer = 0, saveTimer = 0;

  const rebuildSnap = () => {
    snap = {
      params, artwork, status, error, notice, gpuError,
      parts: analysed?.seg.parts ?? [], roles, partColors, derived, presetId, fileName, exporting, fit: lastFit,
      singleLayer: analysed?.singleLayer ?? false, duplicated: analysed?.duplicate ?? false,
      connector, appliedSuggestion,
      duration: loopDuration(params.motion),
    };
  };
  const emit = () => { rebuildSnap(); listeners.forEach((l) => l()); scheduleSave(); };
  rebuildSnap();

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify({ params, artwork, presetId, fileName }));
      } catch { /* quota: ignore */ }
    }, 400);
  }

  function clearColors() { colorMap = null; partColors = []; recoloured = null; }

  /** Suggestions depend on the segmented artwork AND the roles, so they are recomputed after analyse and after role edits. Never throws. */
  function refreshConnector() {
    if (!analysed) { connector = null; return; }
    try {
      connector = analyseConnector({
        size: analysed.raster.size, pool: analysed.raster.pool, labels: analysed.seg.labels, roles,
        duplicate: analysed.duplicate,
      });
    } catch { connector = null; }
  }

  /* ---------------- pipeline ---------------- */
  function scheduleAnalyse(delay: number) {
    clearTimeout(analyseTimer);
    analyseTimer = window.setTimeout(runAnalyse, delay);
  }
  function scheduleBuild(delay: number) {
    clearTimeout(buildTimer);
    buildTimer = window.setTimeout(runBuild, delay);
  }

  async function runAnalyse() {
    const token = ++analyseToken;
    status = 'analysing'; error = null; emit();
    try {
      const res = await geometryClient.analyse(artwork);
      if (token !== analyseToken) return; // superseded: the flag stays set for the run that replaces this one
      analysed = res;
      if (res.raster.svgText !== colorFrame) { colorMap = null; colorFrame = res.raster.svgText; }
      partColors = partColorsFromMap(colorMap, res.seg.labels, res.seg.parts.map((x) => x.area));
      recoloured = null;
      roles = res.roles.slice();
      lastFit = res.fit ?? null;
      refreshConnector();
      const applyFit = pendingApplyFit;
      pendingApplyFit = false;
      if (applyFit && lastFit && artwork.autoFit) {
        // only on a fresh load / re-fit: plain re-analyses must never overwrite the user's shape / exponent.
        // mergeDeep replaces arrays, which is what we want for `points`.
        params = mergeDeep(params, { shape: clone(lastFit.shape), stack: { exponent: lastFit.exponent } });
        player?.setParams(params);
      }
      // with autoFit the fit already picks the radial split for single shapes
      notice = res.singleLayer && !artwork.autoFit && !res.duplicate
        ? 'Single shape detected — it stays flat unless you switch to the radial split or duplicate the layer.' : null;
      await runBuild();
    } catch (e) {
      if (token !== analyseToken || isAbort(e)) return;
      analysed = null; roles = []; derived = null; lastFit = null; connector = null; appliedSuggestion = null;
      status = 'error'; error = msg(e); emit();
    }
  }

  async function runBuild() {
    if (!analysed) return;
    const token = ++buildToken;
    status = 'building'; emit();
    try {
      recoloured ??= recolourRaster(analysed.raster, analysed.seg.labels, colorMap);
      const raster = recoloured;
      const geo = await geometryClient.build({
        raster, seg: analysed.seg, roles, options: params.build, duplicate: analysed.duplicate,
      });
      if (token !== buildToken) return;
      derived = geo.derived;
      status = 'ready'; error = null;
      player?.setGeometry(geo, raster.vector);
      if (firstGeometry) {
        firstGeometry = false;
        if (matchMedia('(prefers-reduced-motion: reduce)').matches && player) {
          player.pause(); player.seek(loopDuration(params.motion) - 0.05);
        }
      }
      emit();
    } catch (e) {
      if (token !== buildToken || isAbort(e)) return;
      status = 'error'; error = msg(e); emit();
    }
  }

  /* ---------------- api ---------------- */
  const api: StudioApi = {
    getSnapshot: () => snap,
    subscribe(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },

    setParams(patch: DeepPartial<Params>) {
      const prevBuild = JSON.stringify(params.build);
      // any hand edit of the connector look leaves the applied suggestion (applySuggestion clears the flag itself, then sets it)
      if (patch.funnel && ('mode' in patch.funnel || 'bend' in patch.funnel || 'twist' in patch.funnel)) appliedSuggestion = null;
      if (patch.build && 'filament' in patch.build) appliedSuggestion = null;
      params = mergeDeep(params, patch);
      player?.setParams(params);
      if (JSON.stringify(params.build) !== prevBuild) scheduleBuild(250);
      emit();
    },
    resetParams(group?: ParamGroup | 'all') {
      const prevBuild = JSON.stringify(params.build);
      params = !group || group === 'all'
        ? clone(DEFAULT_PARAMS)
        : { ...params, [group]: clone(DEFAULT_PARAMS[group]) };
      player?.setParams(params);
      if (JSON.stringify(params.build) !== prevBuild) scheduleBuild(100);
      emit();
    },

    setArtwork(patch) {
      const textChanged = patch.svgText !== undefined && patch.svgText !== artwork.svgText;
      let next: Partial<ArtworkSettings> = patch;
      if (SPLIT_KEYS.some((k) => k in patch) && !('autoFit' in patch)) {
        // A manual split edit leaves auto-fit. Seed the other split fields from what the fit used so the
        // controls don't jump from the (stale) stored values to the fitted ones.
        const seed: Partial<ArtworkSettings> = artwork.autoFit && lastFit
          ? { splitMode: lastFit.splitMode, minArea: lastFit.minArea, coreFrac: lastFit.coreFrac, splitAngle: lastFit.splitAngle }
          : {};
        next = { ...seed, ...patch, autoFit: false };
      }
      artwork = { ...artwork, ...next };
      if (textChanged) { presetId = null; pendingApplyFit = true; clearColors(); }
      scheduleAnalyse(textChanged ? 400 : 150);
      emit();
    },
    applySuggestion(s: ConnectorSuggestion) {
      api.setParams({
        funnel: { mode: s.mode, bend: s.bend, twist: s.twist, enabled: true },
        build: { filament: { ...s.recipe } },
      });
      appliedSuggestion = s.id;
      emit();
    },
    refit() {
      artwork = { ...artwork, autoFit: true };
      pendingApplyFit = true;
      scheduleAnalyse(0);
      emit();
    },
    loadSvgText(text, name) {
      if (text.length > MAX_SVG_BYTES) { error = 'SVG is larger than 2 MB.'; status = 'error'; emit(); return; }
      artwork = { ...artwork, svgText: text };
      clearColors();
      presetId = null; fileName = name ?? null;
      pendingApplyFit = true;
      scheduleAnalyse(0);
      emit();
    },
    async loadFile(file) {
      if (file.size > MAX_SVG_BYTES) { error = 'SVG is larger than 2 MB.'; status = 'error'; emit(); return; }
      try { api.loadSvgText(await file.text(), file.name); } catch (e) { error = msg(e); status = 'error'; emit(); }
    },
    loadPreset(id) {
      const p = PRESETS.find((x) => x.id === id);
      if (!p) return;
      artwork = { ...artwork, svgText: p.svg };
      clearColors();
      presetId = id; fileName = null;
      pendingApplyFit = true;
      scheduleAnalyse(0);
      emit();
    },
    setRole(partId, role) {
      if (!analysed) return;
      roles = roles.slice(); roles[partId] = role;
      refreshConnector();
      scheduleBuild(120); emit();
    },
    setPartColor(partId, color) {
      if (!analysed) return;
      colorMap ??= new Uint32Array(analysed.raster.size * analysed.raster.size);
      paintPart(colorMap, analysed.seg.labels, partId, color);
      partColors = partColorsFromMap(colorMap, analysed.seg.labels, analysed.seg.parts.map((x) => x.area));
      recoloured = null;
      scheduleBuild(200); emit();
    },
    resetPartColors() {
      if (!analysed || !partColors.some(Boolean)) return;
      clearColors(); recoloured = null;
      scheduleBuild(0); emit();
    },
    resetRoles() {
      if (!analysed) return;
      roles = analysed.roles.slice();
      refreshConnector();
      scheduleBuild(0); emit();
    },

    attachCanvas(canvas) {
      canvasEl = canvas;
      try {
        player = createPlayer(canvas);
        gpuError = null;
        player.setParams(params);
        unsubPlayer = player.subscribe((s) => playerListeners.forEach((l) => l(s)));
        if (!analysed) scheduleAnalyse(0); else void runBuild();
      } catch (e) {
        player = null; gpuError = msg(e);
        if (!analysed) scheduleAnalyse(0);
      }
      emit();
      return () => {
        unsubPlayer?.(); unsubPlayer = null;
        player?.dispose(); player = null; canvasEl = null;
      };
    },
    play: () => player?.play(),
    pause: () => player?.pause(),
    toggle: () => player?.toggle(),
    seek: (t) => player?.seek(t),
    setSpeed: (s) => player?.setSpeed(s),
    getPlayerState: () => player?.getState() ?? { ...IDLE_PLAYER, duration: snap.duration },
    subscribePlayer(cb) { playerListeners.add(cb); return () => { playerListeners.delete(cb); }; },

    async exportPng() {
      if (!player || exporting) return;
      error = null; exporting = { kind: 'png', progress: 0 }; emit();
      try { download(await player.exportPng(), 'particle-logo.png'); }
      catch (e) { error = msg(e); }
      finally { exporting = null; emit(); }
    },
    async exportVideo(format, fps, size, transparent) {
      if (!player || exporting) return;
      exportAbort = new AbortController();
      error = null; exporting = { kind: 'video', progress: 0 }; emit();
      try {
        const blob = await player.exportVideo({
          fps, format, size, transparent, signal: exportAbort.signal,
          onProgress: (f) => { exporting = { kind: 'video', progress: f }; emit(); },
        });
        // The recorder may fall back to the other container; name the file after what was really produced.
        const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
        download(blob, `particle-logo-${size ?? params.look.resolution}-${fps}fps${transparent && ext === 'webm' ? '-alpha' : ''}.${ext}`);
      } catch (e) {
        if (!(e instanceof DOMException && e.name === 'AbortError')) error = msg(e);
      } finally { exporting = null; exportAbort = null; emit(); }
    },
    cancelExport() { exportAbort?.abort(); },
    downloadSvg() { download(new Blob([artwork.svgText], { type: 'image/svg+xml' }), fileName ?? 'artwork.svg'); },
    exportSettings() { return JSON.stringify({ version: 1, params, artwork, roles }, null, 2); },
    importSettings(json) {
      try {
        const s = JSON.parse(json);
        params = mergeDeep(clone(DEFAULT_PARAMS), s.params);
        if (s.artwork) artwork = withLegacyAutoFit(mergeDeep({ svgText: artwork.svgText, ...clone(DEFAULT_ARTWORK) }, s.artwork), s.artwork);
        player?.setParams(params);
        presetId = null;
        scheduleAnalyse(0);
        notice = 'Settings imported.'; error = null; emit();
      } catch (e) { error = 'Could not import settings: ' + msg(e); emit(); }
    },
    resetAll() {
      params = clone(DEFAULT_PARAMS);
      artwork = { svgText: PRESETS[0].svg, ...clone(DEFAULT_ARTWORK) };
      presetId = 'maximo'; fileName = null;
      clearColors();
      pendingApplyFit = true;
      player?.setParams(params);
      scheduleAnalyse(0); emit();
    },
  };
  void canvasEl;
  return api;
}

export const studio: StudioApi = createStudio();
