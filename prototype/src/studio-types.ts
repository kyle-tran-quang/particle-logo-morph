import type {
  ArtworkSettings, BuildOptions, ConnectorAnalysis, ConnectorSuggestion, Derived, FitResult, GeometryResult, PartInfo,
  PlayerState, Params, Role, StudioStatus, VideoFormat,
} from './engine/types';
import type { DeepPartial } from './engine/defaults';

export interface PresetInfo { id: string; label: string; svg: string }

export interface StudioSnapshot {
  params: Params;
  artwork: ArtworkSettings;
  status: StudioStatus;
  /** fatal for the current artwork (bad SVG etc.) — show as an error notification */
  error: string | null;
  /** non-fatal info, e.g. "Single shape detected — using radial split." */
  notice: string | null;
  /** set when WebGL2 / float render targets are unavailable */
  gpuError: string | null;
  parts: PartInfo[];
  roles: Role[];
  /** per-part colour overrides (index = part id; missing / null = the artwork's own colour) */
  partColors: (string | null)[];
  derived: Derived | null;
  /** what auto-fit decided for the current artwork; null when artwork.autoFit is off or nothing is analysed */
  fit: FitResult | null;
  /** true when the artwork is one connected logo (the Duplicate option applies) */
  singleLayer: boolean;
  /** true when the logo is currently duplicated into both outer layers (singleLayer AND artwork.duplicate) */
  duplicated: boolean;
  /** connector suggestions for the current artwork + roles (recomputed on analyse and on role edits); null until analysed */
  connector: ConnectorAnalysis | null;
  /** id of the suggestion the user applied last; cleared by any manual change to funnel.mode / funnel.bend / funnel.twist / build.filament */
  appliedSuggestion: string | null;
  presetId: string | null;
  fileName: string | null;
  exporting: { kind: 'png' | 'video'; progress: number } | null;
  /** loop length in seconds (derived from params.motion) */
  duration: number;
}

export type ParamGroup = keyof Params;

export interface StudioApi {
  getSnapshot(): StudioSnapshot;
  subscribe(cb: () => void): () => void;

  /* ---- params (live; only `build` changes trigger a geometry rebuild) ---- */
  setParams(patch: DeepPartial<Params>): void;
  resetParams(group?: ParamGroup | 'all'): void;

  /* ---- artwork ---- */
  /** Editing splitMode / minArea / coreFrac / splitAngle (without an explicit autoFit) turns autoFit off. */
  setArtwork(patch: Partial<ArtworkSettings>): void;
  /** Turn autoFit back on, re-analyse and re-apply the fit's funnel shape + exponent. */
  refit(): void;
  /** Apply a connector suggestion: sets funnel.mode / bend / twist and build.filament in ONE setParams call (rebuilds once if the recipe changed). */
  applySuggestion(s: ConnectorSuggestion): void;
  loadSvgText(text: string, name?: string): void;
  loadFile(file: File): Promise<void>;
  loadPreset(id: string): void;
  setRole(partId: number, role: Role): void;
  resetRoles(): void;
  /** Paint a part in `color` (#rrggbb), or pass null to restore the artwork colour. Rebuilds the particles. */
  setPartColor(partId: number, color: string | null): void;
  resetPartColors(): void;

  /* ---- canvas / playback ---- */
  /** Creates the GL player on this canvas. Returns a detach function (disposes the player). */
  attachCanvas(canvas: HTMLCanvasElement): () => void;
  play(): void;
  pause(): void;
  toggle(): void;
  seek(t: number): void;
  setSpeed(s: number): void;
  getPlayerState(): PlayerState;
  subscribePlayer(cb: (s: PlayerState) => void): () => void;

  /* ---- export / settings ---- */
  exportPng(): Promise<void>;
  exportVideo(format: VideoFormat, fps: 30 | 60, size?: number, transparent?: boolean): Promise<void>;
  cancelExport(): void;
  downloadSvg(): void;
  exportSettings(): string;
  importSettings(json: string): void;
  resetAll(): void;
}

export type { BuildOptions, GeometryResult };
