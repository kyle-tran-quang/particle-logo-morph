import { memo, useCallback, useEffect, useRef } from 'react';
import { InlineLoading } from '@carbon/react';
import { studio } from '../studio';
import { Transport } from './Transport';
import { useStudio } from './useStudio';

const IDLE_MS = 2500;

const isEditable = (el: Element | null) => !!el?.closest('input, textarea, select, [contenteditable="true"]');
const isWidget = (el: Element | null) => !!el?.closest('input, textarea, select, button, a, [role="tab"], [role="slider"], [role="option"], summary');
const isArrowWidget = (el: Element | null) => !!el?.closest('input, textarea, select, [role="tab"], [role="slider"], [role="tablist"], [role="radiogroup"]');

/** Status chip + GPU error, kept in its own component so the stage itself never re-renders. */
const StageStatus = memo(function StageStatus() {
  const status = useStudio((s) => s.status);
  const gpuError = useStudio((s) => s.gpuError);
  return (
    <>
      {status === 'analysing' || status === 'building' ? (
        <div className="stage__status">
          <InlineLoading status="active" description={status === 'analysing' ? 'Analysing artwork…' : 'Building particles…'} />
        </div>
      ) : null}
      {gpuError ? (
        <p className="stage__gpu-error" role="status">Graphics unavailable. {gpuError}</p>
      ) : null}
    </>
  );
});

export function Stage() {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  /* canvas <-> studio. The player owns the canvas; React never touches its attributes. */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    return studio.attachCanvas(canvas);
  }, []);

  /* transport auto-hide: DOM class toggle only, no React state */
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    let timer = 0;
    const show = () => {
      stage.classList.remove('stage--idle');
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (studio.getPlayerState().playing && !stage.matches(':focus-within')) stage.classList.add('stage--idle');
        else show();
      }, IDLE_MS);
    };
    show();
    stage.addEventListener('pointermove', show);
    stage.addEventListener('pointerdown', show);
    stage.addEventListener('focusin', show);
    return () => {
      window.clearTimeout(timer);
      stage.removeEventListener('pointermove', show);
      stage.removeEventListener('pointerdown', show);
      stage.removeEventListener('focusin', show);
    };
  }, []);

  const toggleFullscreen = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen?.();
  }, []);

  /* keyboard shortcuts */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const target = e.target instanceof Element ? e.target : null;
      if (e.code === 'Space') {
        if (isWidget(target)) return;
        e.preventDefault();
        studio.toggle();
      } else if (e.key === 'f' || e.key === 'F') {
        if (isEditable(target)) return;
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (isArrowWidget(target)) return;
        e.preventDefault();
        const s = studio.getPlayerState();
        const next = s.t + (e.key === 'ArrowRight' ? 0.1 : -0.1);
        studio.seek(Math.min(s.duration, Math.max(0, next)));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleFullscreen]);

  const background = useStudio((s) => s.params.look.background);

  return (
    <div className={`stage stage--${background}`} ref={stageRef}>
      <canvas ref={canvasRef} className="stage__canvas" role="img" aria-label="Particle logo animation" />
      <StageStatus />
      <Transport onFullscreen={toggleFullscreen} />
    </div>
  );
}
