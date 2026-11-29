import type { VideoFormat } from '../types';

export interface RecordOptions {
  fps: number;
  format: VideoFormat;
  seconds: number;
  bitrate?: number;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

const MIME_CANDIDATES: Record<VideoFormat, string[]> = {
  mp4: ['video/mp4;codecs=avc1.640034', 'video/mp4;codecs=avc1', 'video/mp4'],
  webm: ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'],
};

export function pickMime(format: VideoFormat): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  for (const m of MIME_CANDIDATES[format]) if (MediaRecorder.isTypeSupported(m)) return m;
  return undefined;
}

/** Which containers this browser can record. Used by the UI to disable unavailable formats. */
export function supportedFormats(): Record<VideoFormat, boolean> {
  return { mp4: pickMime('mp4') !== undefined, webm: pickMime('webm') !== undefined };
}

const abortError = () => new DOMException('Export cancelled', 'AbortError');

async function sleepUntil(target: number): Promise<void> {
  const ms = target - performance.now();
  if (ms > 1) await new Promise<void>((r) => setTimeout(r, ms - 1));
}

/**
 * Deterministic frame-stepped capture. `draw(t)` must render loop time `t` into `canvas` synchronously.
 * One frame is rendered + pushed (requestFrame) per 1/fps of wall time, because MediaRecorder timestamps by wall clock.
 */
export async function recordCanvas(
  canvas: HTMLCanvasElement, o: RecordOptions, draw: (t: number) => void,
): Promise<Blob> {
  if (typeof MediaRecorder === 'undefined' || typeof canvas.captureStream !== 'function') {
    throw new Error('This browser cannot record canvas video (MediaRecorder / captureStream unavailable).');
  }
  if (o.signal?.aborted) throw abortError();

  const fps = Math.max(1, o.fps);
  const frames = Math.max(1, Math.round(o.seconds * fps));
  const frameMs = 1000 / fps;
  const stream = canvas.captureStream(0);
  const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined;
  if (!track || typeof track.requestFrame !== 'function') {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('This browser does not support manual canvas frame capture (CanvasCaptureMediaStreamTrack.requestFrame).');
  }

  // Fall back to the other container rather than failing: a video in any format beats an error.
  const mime = pickMime(o.format) ?? pickMime(o.format === 'mp4' ? 'webm' : 'mp4');
  const bitrate = o.bitrate ?? Math.round(Math.min(40e6, Math.max(4e6, canvas.width * canvas.height * fps * 0.3)));
  const rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: bitrate });
  const chunks: Blob[] = [];
  let recError: unknown = null;
  rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
  rec.onerror = (e) => { recError = (e as unknown as { error?: unknown }).error ?? new Error('MediaRecorder error'); };
  const stopped = new Promise<void>((r) => { rec.onstop = () => r(); });

  try {
    rec.start(500);
    const t0 = performance.now();
    for (let i = 0; i < frames; i++) {
      await sleepUntil(t0 + i * frameMs);
      if (o.signal?.aborted) throw abortError();
      if (recError) throw recError instanceof Error ? recError : new Error('MediaRecorder error');
      draw(i / fps);
      track.requestFrame();
      o.onProgress?.(i / frames);
    }
    await sleepUntil(t0 + frames * frameMs); // give the last frame its duration
    if (o.signal?.aborted) throw abortError();
  } finally {
    if (rec.state !== 'inactive') rec.stop();
    await stopped;
    track.stop();
  }
  if (recError) throw recError instanceof Error ? recError : new Error('MediaRecorder error');
  const blob = new Blob(chunks, { type: rec.mimeType || mime || 'video/webm' });
  if (blob.size === 0) throw new Error('Recording produced no data.');
  o.onProgress?.(1);
  return blob;
}
