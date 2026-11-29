import type {
  ArtworkSettings, BuildOptions, FitResult, GeometryResult, RasterResult, SegmentResult, Role,
} from '../types';
import { rasteriseSvg } from './svg';
import { autoRoles, countParts, segmentArtwork } from './segment';
import { fitArtwork } from './fit';
import { buildGeometry, type BuildInput } from './build';
import type { WorkerRequest, WorkerResponse } from './worker';

/**
 * `fit` is the auto-fit decision (null when `ArtworkSettings.autoFit` is off).
 * `singleLayer` is true when the artwork is one connected logo (the whole-logo segmentation has one part).
 * `duplicate` is the effective flag: the stored `artwork.duplicate` AND `singleLayer`.
 */
export interface AnalyseResult { raster: RasterResult; seg: SegmentResult; roles: Role[]; fit: FitResult | null; singleLayer: boolean; duplicate: boolean }
export interface BuildArgs {
  raster: RasterResult; seg: SegmentResult; roles: Role[]; options: BuildOptions;
  /** effective duplicate flag from AnalyseResult (never the raw artwork flag) */
  duplicate: boolean;
}
export interface GeometryClient {
  analyse(a: ArtworkSettings): Promise<AnalyseResult>;
  build(args: BuildArgs): Promise<GeometryResult>;
  dispose(): void;
}

const abortError = () => new DOMException('Superseded by a newer geometry build', 'AbortError');

interface Pending { resolve(g: GeometryResult): void; reject(e: unknown): void }

class Client implements GeometryClient {
  private worker: Worker | null = null;
  private workerFailed = false;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  /** main-thread fallback (no Worker support): only the newest queued build runs */
  private fallbackToken = 0;

  async analyse(a: ArtworkSettings): Promise<AnalyseResult> {
    const raster = await rasteriseSvg(a);
    // one connected logo? (the shapes segmenter, before any radial cut)
    const singleLayer = countParts(raster.pool, raster.size, a.minArea) === 1;
    const duplicate = a.duplicate && singleLayer;
    const fit = a.autoFit ? fitArtwork(raster, a) : null;
    // effective settings for segmentation; `a` itself is never mutated.
    // duplicate keeps the logo whole: the shapes segmenter, never the radial cut
    const eff: ArtworkSettings = duplicate
      ? { ...a, splitMode: 'shapes' }
      : fit
        ? { ...a, splitMode: fit.splitMode, minArea: fit.minArea, coreFrac: fit.coreFrac, splitAngle: fit.splitAngle }
        : a;
    const seg = segmentArtwork(raster, eff);
    if (seg.parts.length === 0) throw new Error('The artwork has no visible pixels to animate.');
    return { raster, seg, roles: autoRoles(seg, eff.splitMode), fit, singleLayer, duplicate };
  }

  build(args: BuildArgs): Promise<GeometryResult> {
    // a newer build supersedes every older one
    this.abortAll();
    const input: BuildInput = {
      size: args.raster.size, pool: args.raster.pool, labels: args.seg.labels, roles: args.roles, options: { ...args.options },
      duplicate: args.duplicate,
    };
    const worker = this.getWorker();
    const id = this.nextId++;
    if (!worker) return this.buildOnMainThread(input);
    return new Promise<GeometryResult>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const msg: WorkerRequest = { id, input }; // pool/labels are copied (the raster is reused for later rebuilds)
      try { worker.postMessage(msg); } catch (e) { this.pending.delete(id); reject(e); }
    });
  }

  dispose(): void {
    this.abortAll();
    this.worker?.terminate();
    this.worker = null;
  }

  private abortAll(): void {
    this.fallbackToken++;
    for (const [, p] of this.pending) p.reject(abortError());
    this.pending.clear();
  }

  private buildOnMainThread(input: BuildInput): Promise<GeometryResult> {
    const token = ++this.fallbackToken;
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        if (token !== this.fallbackToken) { reject(abortError()); return; }
        try { resolve(buildGeometry(input)); } catch (e) { reject(e); }
      }, 0);
    });
  }

  private getWorker(): Worker | null {
    if (this.worker || this.workerFailed) return this.worker;
    try {
      const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent<WorkerResponse>) => {
        const r = e.data;
        const p = this.pending.get(r.id);
        if (!p) return; // superseded → ignore
        this.pending.delete(r.id);
        if (r.ok) p.resolve(r.result); else p.reject(new Error(`Geometry build failed: ${r.error}`));
      };
      w.onerror = (ev) => {
        ev.preventDefault();
        // worker could not start / crashed: reject what is waiting and fall back to the main thread from now on
        const err = new Error(`Geometry worker failed${ev.message ? `: ${ev.message}` : ''}`);
        for (const [, p] of this.pending) p.reject(err);
        this.pending.clear();
        w.terminate();
        this.worker = null;
        this.workerFailed = true;
      };
      this.worker = w;
    } catch {
      this.workerFailed = true;
      this.worker = null;
    }
    return this.worker;
  }
}

export const geometryClient: GeometryClient = new Client();
