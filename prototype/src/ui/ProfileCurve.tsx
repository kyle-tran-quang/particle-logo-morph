import { memo, useCallback, useRef } from 'react';
import { PROFILE_POINTS } from '../engine/types';

/** Funnel profile editor: PROFILE_POINTS draggable handles at x = i/(n-1), y = f(a) in 0..Y_MAX. */

const Y_MAX = 1.2;
const W = 240;
const H = 140;
const PAD = 14;
const PLOT_W = W - PAD * 2;
const PLOT_H = H - PAD * 2;
const NUDGE = 0.02;
const NUDGE_BIG = 0.1;

const xOf = (i: number) => PAD + (i / (PROFILE_POINTS - 1)) * PLOT_W;
const yOf = (v: number) => PAD + (1 - v / Y_MAX) * PLOT_H;
const clampV = (v: number) => Math.min(Y_MAX, Math.max(0, v));
const round2 = (v: number) => Math.round(v * 100) / 100;

interface Props {
  points: number[];
  onChange: (points: number[]) => void;
}

export const ProfileCurve = memo(function ProfileCurve({ points, onChange }: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const dragging = useRef<number | null>(null);
  const last = PROFILE_POINTS - 1;

  const setPoint = useCallback((i: number, v: number) => {
    const next = points.slice();
    next[i] = round2(clampV(v));
    if (next[i] !== points[i]) onChange(next);
  }, [points, onChange]);

  const valueAtPointer = (clientY: number): number | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.height === 0) return null;
    const y = ((clientY - rect.top) / rect.height) * H; // client px → viewBox units
    return (1 - (y - PAD) / PLOT_H) * Y_MAX;
  };

  const onPointerDown = (i: number) => (e: React.PointerEvent<SVGCircleElement>) => {
    if (i === 0 || i === last) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    dragging.current = i;
    const v = valueAtPointer(e.clientY);
    if (v !== null) setPoint(i, v);
  };
  const onPointerMove = (i: number) => (e: React.PointerEvent<SVGCircleElement>) => {
    if (dragging.current !== i) return;
    const v = valueAtPointer(e.clientY);
    if (v !== null) setPoint(i, v);
  };
  const endDrag = (e: React.PointerEvent<SVGCircleElement>) => {
    dragging.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };
  const onKeyDown = (i: number) => (e: React.KeyboardEvent<SVGCircleElement>) => {
    if (i === 0 || i === last) return;
    const step = e.shiftKey ? NUDGE_BIG : NUDGE;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); setPoint(i, points[i] + step); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); setPoint(i, points[i] - step); }
  };

  // piecewise-linear through the points: identical to customProfile() in engine/funnelProfile.ts
  const line = points.map((v, i) => `${xOf(i)},${yOf(clampV(v))}`).join(' ');

  return (
    <svg
      ref={svgRef}
      className="profile-curve"
      viewBox={`0 0 ${W} ${H}`}
      role="group"
      aria-label="Connector profile curve. Width of the connector from the centre layer (left) to the outer layers (right)."
    >
      <line className="profile-curve__guide" x1={PAD} x2={W - PAD} y1={yOf(0)} y2={yOf(0)} />
      <line className="profile-curve__guide" x1={PAD} x2={W - PAD} y1={yOf(1)} y2={yOf(1)} />
      <polyline className="profile-curve__line" points={line} />
      {points.map((v, i) => {
        const locked = i === 0 || i === last;
        return (
          <circle
            key={i}
            className="profile-curve__handle"
            cx={xOf(i)}
            cy={yOf(clampV(v))}
            r={locked ? 4 : 6}
            tabIndex={0}
            role="slider"
            aria-label={`Connector width at point ${i + 1} of ${PROFILE_POINTS}`}
            aria-orientation="vertical"
            aria-valuemin={0}
            aria-valuemax={Y_MAX}
            aria-valuenow={v}
            aria-disabled={locked || undefined}
            onPointerDown={onPointerDown(i)}
            onPointerMove={onPointerMove(i)}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onKeyDown={onKeyDown(i)}
          />
        );
      })}
    </svg>
  );
});
