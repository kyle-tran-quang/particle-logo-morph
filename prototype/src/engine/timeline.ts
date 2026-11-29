import type { Params } from './types';

const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (x: number) => x * x * (3 - 2 * x);
const cubic = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const quint = (x: number) => (x < 0.5 ? 16 * x ** 5 : 1 - Math.pow(-2 * x + 2, 5) / 2);

export const easeFn = (e: Params['motion']['ease']) => (e === 'cubic' ? cubic : e === 'quint' ? quint : smooth);

export function loopDuration(m: Params['motion']): number {
  return Math.max(0.5, m.sideHold + m.panIn + m.topHold + m.panOut);
}

/** 0 = sandwich / side view, 1 = flat icon / top view. Periodic in loopDuration. */
export function panAt(tIn: number, m: Params['motion']): number {
  const P = loopDuration(m);
  const t = ((tIn % P) + P) % P;
  const e = easeFn(m.ease);
  const t0 = m.sideHold, t1 = t0 + m.panIn, t2 = t1 + m.topHold;
  if (t < t0) return 0;
  if (t < t1) return e(clamp((t - t0) / m.panIn));
  if (t < t2) return 1;
  return 1 - e(clamp((t - t2) / m.panOut));
}
