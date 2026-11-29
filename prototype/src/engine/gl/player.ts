import type { GeometryResult, Params, PlayerApi, PlayerState, VideoOptions } from '../types';
import { loopDuration } from '../timeline';
import { Governor } from './governor';
import { recordCanvas } from './recorder';
import { Renderer } from './renderer';

const NOTIFY_MS = 50;

export function createPlayer(canvas: HTMLCanvasElement): PlayerApi {
  const r = new Renderer(canvas);
  const gov = new Governor();

  let params: Params | null = null;
  let P = 8;
  let playing = true;
  let speed = 1;
  let hidden = typeof document !== 'undefined' && document.hidden;
  let lost = false;
  let exporting = false;
  let disposed = false;
  let dirty = true;
  let staticDrawn = false; // the last draw was a pixel-stable flat-icon frame, so identical frames can be skipped
  let raf = 0;

  /* time model: t = (tBase + (now - wall)/1000 * speed) mod P while running */
  let tBase = 0;
  let wall = performance.now();
  let lastTs = 0;
  let lastNotify = 0;
  let drawn = 0;
  let qUsed = 1;
  let userQ = 1;
  let rendered = false;

  const listeners = new Set<(s: PlayerState) => void>();

  const running = () => playing && !hidden && !lost;
  const wrap = (t: number) => ((t % P) + P) % P;
  const curT = (now: number) => (running() ? wrap(tBase + ((now - wall) / 1000) * speed) : tBase);
  const anchor = () => {
    const now = performance.now();
    tBase = curT(now);
    wall = now;
  };

  const snapshot = (): PlayerState => ({
    t: curT(performance.now()),
    duration: P,
    playing,
    speed,
    fps: playing && !hidden && rendered ? gov.fps : 0,
    drawn,
    quality: qUsed,
  });

  const notify = () => {
    if (listeners.size === 0) return;
    const s = snapshot();
    listeners.forEach((cb) => cb(s));
  };

  const cancel = () => {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
  };

  const kick = () => {
    if (raf || disposed || hidden || lost || exporting) return;
    if (!playing && !dirty) return;
    raf = requestAnimationFrame(frame);
  };

  function frame(ts: number): void {
    raf = 0;
    if (disposed || hidden || lost || exporting) return;
    if (!playing && !dirty) return;
    if (!params) { dirty = false; return; }
    const isPlaying = playing;
    if (isPlaying) {
      if (lastTs > 0) gov.sample(ts - lastTs, userQ, params.look.autoQuality);
      lastTs = ts;
    } else {
      lastTs = 0;
    }
    const q = gov.effective(userQ, params.look.autoQuality);
    const t = curT(performance.now());
    // Flat icon held on screen: nothing changes between frames, so don't re-render (and re-bloom) identical pixels.
    if (!(isPlaying && !dirty && staticDrawn && r.isStatic(t))) {
      drawn = r.draw(t, q);
      staticDrawn = r.isStatic(t);
      qUsed = q;
    }
    rendered = true;
    dirty = false;
    if (!isPlaying || ts - lastNotify >= NOTIFY_MS) { lastNotify = ts; notify(); }
    if (playing) raf = requestAnimationFrame(frame);
  }

  /* ------------------------------------------------------------ page / context events */
  const onVisibility = () => {
    const h = document.hidden;
    if (h === hidden) return;
    anchor(); // freeze (or resume) the clock at the current time
    hidden = h;
    if (!h) wall = performance.now();
    lastTs = 0;
    gov.resetCounters();
    if (h) cancel();
    else { dirty = true; kick(); }
  };
  const onLost = (e: Event) => {
    e.preventDefault();
    anchor();
    lost = true;
    cancel();
    r.forget();
  };
  const onRestored = () => {
    try {
      r.init();
      lost = false;
      wall = performance.now();
      lastTs = 0;
      dirty = true;
      kick();
    } catch (err) {
      console.error('Could not recover the WebGL context:', err);
    }
  };
  document.addEventListener('visibilitychange', onVisibility);
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);

  /* ------------------------------------------------------------ api */
  const api: PlayerApi = {
    play() {
      if (playing) return;
      anchor();
      playing = true;
      wall = performance.now();
      lastTs = 0;
      gov.resetCounters();
      kick();
      notify();
    },
    pause() {
      if (!playing) return;
      anchor();
      playing = false;
      cancel();
      lastTs = 0;
      notify();
    },
    toggle() {
      if (playing) api.pause(); else api.play();
    },
    seek(t) {
      tBase = wrap(Number.isFinite(t) ? t : 0);
      wall = performance.now();
      dirty = true;
      kick();
    },
    setSpeed(s) {
      anchor();
      speed = Number.isFinite(s) && s > 0 ? s : 1;
      notify();
    },
    setParams(p) {
      const prevP = P;
      const nextP = loopDuration(p.motion);
      if (nextP !== prevP) {
        anchor();
        tBase = (tBase / prevP) * nextP; // keep the phase fraction
        P = nextP;
      }
      if (p.look.quality !== userQ) { userQ = p.look.quality; gov.reset(userQ); }
      params = p;
      r.setParams(p);
      if (!lost) r.resize(p.look.resolution);
      dirty = true;
      kick();
    },
    setGeometry(g: GeometryResult, vector) {
      r.setVector(vector);
      r.setGeometry(g);
      dirty = true;
      kick();
    },
    getState: snapshot,
    subscribe(cb) {
      listeners.add(cb);
      return () => { listeners.delete(cb); };
    },

    async exportPng() {
      if (!params) throw new Error('Nothing to export yet.');
      if (lost) throw new Error('The WebGL context was lost.');
      cancel();
      const t = curT(performance.now());
      r.transparent = false; // PNGs are always on black, whatever the preview backdrop is
      r.draw(t, userQ);
      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
      r.transparent = r.lightPreview;
      dirty = true; // next live frame goes back to the governed quality
      kick();
      if (!blob || blob.size === 0) throw new Error('PNG encoding failed.');
      return blob;
    },

    async exportVideo(opts: VideoOptions) {
      if (!params) throw new Error('Nothing to export yet.');
      if (lost) throw new Error('The WebGL context was lost.');
      if (exporting) throw new Error('An export is already running.');
      const wasPlaying = playing;
      anchor();
      const savedT = tBase;
      const savedQ = gov.q;
      const savedRes = params.look.resolution;
      exporting = true;
      cancel();
      try {
        if (opts.size) r.resize(opts.size);
        r.transparent = !!opts.transparent && opts.format === 'webm';
        return await recordCanvas(
          canvas,
          { fps: opts.fps, format: opts.format, seconds: opts.seconds ?? P, bitrate: opts.bitrate, onProgress: opts.onProgress, signal: opts.signal },
          (t) => { r.draw(t, userQ); },
        );
      } finally {
        r.transparent = r.lightPreview;
        if (!lost) r.resize(savedRes);
        exporting = false;
        gov.q = savedQ;
        tBase = savedT;
        playing = wasPlaying;
        wall = performance.now();
        lastTs = 0;
        dirty = true;
        kick();
        notify();
      }
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      cancel();
      document.removeEventListener('visibilitychange', onVisibility);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      listeners.clear();
      r.dispose();
    },
  };

  kick();
  return api;
}
