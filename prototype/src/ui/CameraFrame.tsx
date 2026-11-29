import { memo, useCallback, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { Button } from '@carbon/react';
import { studio } from '../studio';
import { DEFAULT_PARAMS } from '../engine/defaults';
import { useStudio } from './useStudio';

const MAX_ELEV = 1.57;
const PI = Math.PI;
/** radians of camera motion per pixel of drag */
const DRAG_RAD_PER_PX = 0.01;
const STEP = 0.02;
const STEP_BIG = 0.1;
/** roll handle sits on a ring this far (fraction of the viewport half-size) from the centre */
const RING = 0.88;

const clampElev = (v: number) => Math.min(MAX_ELEV, Math.max(0, v));
const wrap = (v: number) => ((((v + PI) % (2 * PI)) + 2 * PI) % (2 * PI)) - PI;
const deg = (rad: number) => {
  const d = Math.round((rad * 180) / PI);
  return d === 0 ? 0 : d; // avoid "-0"
};

const describe = (elev: number, az: number, roll: number) =>
  `Elevation ${deg(elev)} degrees, rotation ${deg(az)} degrees, roll ${deg(roll)} degrees`;

/** Plates of the logo sandwich: z is the offset along the stack axis (rem), kind picks the outline. */
const PLATES = [
  { z: -2.5, kind: 'outer' },
  { z: -1.25, kind: 'disc' },
  { z: 0, kind: 'disc' },
  { z: 1.25, kind: 'disc' },
  { z: 2.5, kind: 'outer' },
] as const;

interface View { sideElev: number; azimuth: number; roll: number }

/**
 * Draggable camera-perspective frame with three axes. The CSS-3D wireframe mirrors the renderer's camera:
 *   azimuth (theta) = turntable about the plate normal, sideElev (phi) = tilt (0 = looking down the axis,
 *   pi/2 = edge-on), roll = rotation around the line of sight (screen plane).
 *   renderer: screen = Rroll * Rx(phi) * Rz(theta) * stack  =>  CSS `rotateZ(roll) rotateX(phi) rotateZ(theta)`.
 * Drag the viewport to tilt + turn; drag the handle on the ring to roll.
 */
export const CameraFrame = memo(function CameraFrame() {
  const elev = useStudio((s) => s.params.camera.sideElev);
  const az = useStudio((s) => s.params.camera.azimuth);
  const roll = useStudio((s) => s.params.camera.roll);
  const [smooth, setSmooth] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [announce, setAnnounce] = useState('');
  const drag = useRef<{ id: number; x: number; y: number; elev: number; az: number } | null>(null);
  const rolling = useRef<number | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);

  const read = (): View => studio.getSnapshot().params.camera;

  const apply = useCallback((patch: Partial<View>) => {
    const next: Partial<View> = {};
    if (patch.sideElev !== undefined) next.sideElev = clampElev(patch.sideElev);
    if (patch.azimuth !== undefined) next.azimuth = wrap(patch.azimuth);
    if (patch.roll !== undefined) next.roll = wrap(patch.roll);
    studio.setParams({ camera: next });
  }, []);

  const say = (v: View) => setAnnounce(describe(v.sideElev, v.azimuth, v.roll));

  /* ---- tilt + turn: drag anywhere in the viewport ---- */
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const cam = read();
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, elev: cam.sideElev, az: cam.azimuth };
    e.currentTarget.setPointerCapture(e.pointerId);
    setSmooth(false);
    setDragging(true);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    apply({
      sideElev: d.elev + (e.clientY - d.y) * DRAG_RAD_PER_PX,
      azimuth: d.az + (e.clientX - d.x) * DRAG_RAD_PER_PX,
    });
  };

  const endDrag = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
    say(read());
  };

  /* ---- roll: drag the handle around the ring ---- */
  const rollFromPointer = (e: PointerEvent<HTMLElement>) => {
    const box = viewportRef.current?.getBoundingClientRect();
    if (!box) return;
    const cx = box.left + box.width / 2;
    const cy = box.top + box.height / 2;
    // handle is at the top (-y) when roll = 0, so roll = angle from "up", clockwise positive
    apply({ roll: Math.atan2(e.clientX - cx, -(e.clientY - cy)) });
  };

  const onRollDown = (e: PointerEvent<HTMLElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    rolling.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    setSmooth(false);
    setDragging(true);
    rollFromPointer(e);
  };
  const onRollMove = (e: PointerEvent<HTMLElement>) => {
    if (rolling.current !== e.pointerId) return;
    e.stopPropagation();
    rollFromPointer(e);
  };
  const onRollUp = (e: PointerEvent<HTMLElement>) => {
    if (rolling.current !== e.pointerId) return;
    e.stopPropagation();
    rolling.current = null;
    setDragging(false);
    say(read());
  };
  const onRollKey = (e: KeyboardEvent<HTMLElement>) => {
    const step = e.shiftKey ? STEP_BIG : STEP;
    let d = 0;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') d = step;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') d = -step;
    else if (e.key === 'Home') {
      e.preventDefault();
      e.stopPropagation();
      setSmooth(true);
      apply({ roll: DEFAULT_PARAMS.camera.roll });
      say({ ...read(), roll: DEFAULT_PARAMS.camera.roll });
      return;
    } else return;
    e.preventDefault();
    e.stopPropagation(); // don't let the viewport treat arrows as tilt
    const next = wrap(read().roll + d);
    setSmooth(true);
    apply({ roll: next });
    say({ ...read(), roll: next });
  };

  /* ---- keyboard on the viewport: arrows tilt + turn, Home resets everything ---- */
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? STEP_BIG : STEP;
    let dE = 0;
    let dA = 0;
    if (e.key === 'ArrowDown') dE = step;
    else if (e.key === 'ArrowUp') dE = -step;
    else if (e.key === 'ArrowRight') dA = step;
    else if (e.key === 'ArrowLeft') dA = -step;
    else if (e.key === 'Home') {
      e.preventDefault();
      reset();
      return;
    } else return;
    e.preventDefault();
    const cam = read();
    const next = { sideElev: clampElev(cam.sideElev + dE), azimuth: wrap(cam.azimuth + dA) };
    setSmooth(true);
    apply(next);
    say({ ...next, roll: cam.roll });
  };

  const reset = () => {
    const { sideElev, azimuth, roll: r } = DEFAULT_PARAMS.camera;
    setSmooth(true);
    apply({ sideElev, azimuth, roll: r });
    say({ sideElev, azimuth, roll: r });
  };

  // handle position on the ring: top at roll = 0, clockwise
  const hx = 50 + 50 * RING * Math.sin(roll);
  const hy = 50 - 50 * RING * Math.cos(roll);

  return (
    <div className="control camera-frame">
      <div
        ref={viewportRef}
        className="camera-frame__viewport"
        data-dragging={dragging || undefined}
        data-smooth={smooth || undefined}
        role="application"
        aria-label="Camera view. Drag, or use the arrow keys, to tilt and rotate the camera. Home resets."
        aria-describedby="camera-frame-hint"
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={onKeyDown}
      >
        <div className="camera-frame__ring" aria-hidden="true" />
        <div
          className="camera-frame__stage"
          style={{ transform: `rotateZ(${roll}rad) rotateX(${elev}rad) rotateZ(${az}rad)` }}
          aria-hidden="true"
        >
          <div className="camera-frame__axis" />
          {PLATES.map((p) => (
            <div
              key={p.z}
              className={`camera-frame__plate camera-frame__plate--${p.kind}`}
              style={{ transform: `translateZ(${p.z}rem)` }}
            />
          ))}
        </div>
        <div
          className="camera-frame__roll"
          style={{ left: `${hx}%`, top: `${hy}%` }}
          role="slider"
          tabIndex={0}
          aria-label="Roll"
          aria-orientation="horizontal"
          aria-valuemin={-180}
          aria-valuemax={180}
          aria-valuenow={deg(roll)}
          aria-valuetext={`${deg(roll)} degrees`}
          onPointerDown={onRollDown}
          onPointerMove={onRollMove}
          onPointerUp={onRollUp}
          onPointerCancel={onRollUp}
          onKeyDown={onRollKey}
        />
      </div>
      <p className="camera-frame__readout" aria-hidden="true">
        {`Tilt ${deg(elev)}° · Turn ${deg(az)}° · Roll ${deg(roll)}°`}
      </p>
      <p className="control__helper" id="camera-frame-hint">
        Drag to tilt and turn. Drag the handle on the ring to roll.
      </p>
      <span className="camera-frame__sr" aria-live="polite" role="status">{announce}</span>
      <div className="control--actions camera-frame__actions">
        <Button kind="ghost" size="sm" onClick={reset}>Reset view</Button>
      </div>
    </div>
  );
});
