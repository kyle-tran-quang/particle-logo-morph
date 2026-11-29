/* ============================================================================
   worker.ts — module worker: runs buildGeometry() off the main thread and posts the typed arrays back
   as transferables. Requests are coalesced: while a build is running (the worker is synchronous) any
   number of newer requests may queue up; only the NEWEST one is executed, the rest are skipped (the client
   has already rejected them with AbortError).
   ========================================================================== */
import { buildGeometry, type BuildInput } from './build';
import type { GeometryResult } from '../types';

export interface WorkerRequest { id: number; input: BuildInput }
export type WorkerResponse =
  | { id: number; ok: true; result: GeometryResult }
  | { id: number; ok: false; error: string };

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(msg: WorkerResponse, transfer: Transferable[]): void;
};

let latest: WorkerRequest | null = null;
let scheduled = false;

function run(): void {
  scheduled = false;
  const req = latest;
  latest = null;
  if (!req) return;
  try {
    const r = buildGeometry(req.input);
    scope.postMessage(
      { id: req.id, ok: true, result: r },
      [r.a0.buffer, r.a1.buffer, r.a2.buffer, r.a3.buffer],
    );
  } catch (e) {
    scope.postMessage({ id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) }, []);
  }
}

scope.onmessage = (e) => {
  latest = e.data; // newer replaces older
  if (!scheduled) { scheduled = true; setTimeout(run, 0); }
};
