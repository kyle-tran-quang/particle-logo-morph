const SLOW_MS = 20;
const FAST_MS = 14;
const SLOW_FRAMES = 20;
const FAST_FRAMES = 90;
const FLOOR = 0.15;
/* On a vsync-locked display the frame interval never drops below ~16.7 ms, so "< 14 ms" can never fire there.
   To still recover after a transient slowdown we probe upwards after a long stable stretch (and back off after a drop). */
const LOCKED_MS = 18.5;
const PROBE_FRAMES = 300;
const PROBE_HOLD = 600;

/**
 * Auto-quality governor. Fed with rAF deltas while the loop is playing.
 * Zero allocation; `q` is the governor's quality ceiling (≤ user quality).
 */
export class Governor {
  q = 1;
  /** smoothed frame interval, ms */
  ema = 16.7;
  fps = 0;
  private slow = 0;
  private fast = 0;
  private stable = 0;
  private hold = 0;

  reset(q: number): void {
    this.q = q;
    this.slow = 0;
    this.fast = 0;
    this.stable = 0;
    this.hold = 0;
  }

  /** forget pending counters (e.g. after a pause / tab switch) */
  resetCounters(): void {
    this.slow = 0;
    this.fast = 0;
    this.stable = 0;
  }

  sample(dtMs: number, userQ: number, auto: boolean): void {
    if (!(dtMs > 0) || dtMs > 250) return; // hitches (tab switch, debugger) say nothing about steady-state cost
    this.ema += (dtMs - this.ema) * 0.1;
    this.fps = 1000 / this.ema;
    if (!auto) { this.q = userQ; return; }
    if (this.q > userQ) this.q = userQ;
    if (this.ema > SLOW_MS) {
      this.fast = 0;
      if (++this.slow >= SLOW_FRAMES) {
        this.q = Math.max(FLOOR, this.q * 0.85);
        this.slow = 0;
        this.stable = 0;
        this.hold = PROBE_HOLD;
        this.ema *= 0.9; // frame cost scales ~linearly with q; don't wait for the EMA to catch up
      }
    } else if (this.ema < FAST_MS) {
      this.slow = 0;
      if (++this.fast >= FAST_FRAMES) {
        this.q = Math.min(userQ, this.q * 1.05);
        this.fast = 0;
      }
    } else {
      this.slow = 0;
      this.fast = 0;
      if (this.hold > 0) this.hold--;
      if (this.q < userQ && this.ema < LOCKED_MS && this.hold === 0 && ++this.stable >= PROBE_FRAMES) {
        this.q = Math.min(userQ, this.q * 1.05);
        this.stable = 0;
      }
    }
  }

  effective(userQ: number, auto: boolean): number {
    return auto ? Math.min(userQ, this.q) : userQ;
  }
}
