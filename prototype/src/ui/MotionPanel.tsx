import { memo } from 'react';
import { ParamSelect, ParamSlider, SectionReset } from './ControlRow';
import { NextStep } from './NextStep';
import { studio } from '../studio';
import { shallowEqual, useStudio } from './useStudio';
import type { Params } from '../engine/types';

const EASE: { value: string; label: string }[] = [
  { value: 'smooth', label: 'Smooth' },
  { value: 'cubic', label: 'Cubic' },
  { value: 'quint', label: 'Quintic' },
];

type Motion = Params['motion'];
const selectTimes = (s: { params: { motion: Motion } }) => {
  const m = s.params.motion;
  return { sideHold: m.sideHold, panIn: m.panIn, topHold: m.topHold, panOut: m.panOut };
};

/** The four durations drawn to scale, so it is obvious what each slider contributes to the loop. */
const LoopTimeline = memo(function LoopTimeline() {
  const t = useStudio(selectTimes, shallowEqual);
  const duration = useStudio((s) => s.duration);
  const parts = [
    { key: 'side', label: '3D stack', secs: t.sideHold, cls: 'loop-timeline__hold' },
    { key: 'in', label: 'Collapse', secs: t.panIn, cls: 'loop-timeline__move' },
    { key: 'top', label: 'Flat logo', secs: t.topHold, cls: 'loop-timeline__hold loop-timeline__hold--flat' },
    { key: 'out', label: 'Expand', secs: t.panOut, cls: 'loop-timeline__move' },
  ];
  const total = parts.reduce((a, p) => a + p.secs, 0) || 1;
  return (
    <div className="control">
      <p className="control__label">One loop · {duration.toFixed(1)} s</p>
      <ol className="loop-timeline" aria-label="Loop timeline">
        {parts.map((p) => (
          <li key={p.key} className={p.cls} style={{ flexGrow: Math.max(p.secs, 0.001) / total }} title={`${p.label}: ${p.secs.toFixed(1)} s`}>
            <span className="loop-timeline__name">{p.label}</span>
          </li>
        ))}
      </ol>
    </div>
  );
});

export const MotionPanel = memo(function MotionPanel() {
  return (
    <div className="panel-section">
      <p className="control__helper control__helper--intro">
        The animation loops between the 3D stack and the flat logo. Each stage below takes the time you set here.
      </p>
      <LoopTimeline />
      <ParamSlider path="motion.sideHold" label="Show 3D stack (s)" min={0} max={8} step={0.1} helper="How long the 3D stack stays on screen." />
      <ParamSlider path="motion.panIn" label="Collapse to flat logo (s)" min={0} max={8} step={0.1} helper="How long the stack takes to fold into the flat logo." />
      <ParamSlider path="motion.topHold" label="Show flat logo (s)" min={0} max={8} step={0.1} helper="How long the flat logo stays on screen." />
      <ParamSlider path="motion.panOut" label="Expand to 3D stack (s)" min={0} max={8} step={0.1} helper="How long the flat logo takes to open back into the stack." />
      <ParamSlider path="motion.stagger" label="Stagger" min={0} max={0.6} step={0.01} helper="How unevenly particles move. 0 moves them all together; higher lets some arrive later." />
      <ParamSelect path="motion.ease" label="Easing" options={EASE} helper="How the movement speeds up and slows down." />
      <SectionReset onReset={() => studio.resetParams('motion')} label="Reset motion" />
      <NextStep to="export" label="Go to Export" hint="Timing set? Export a video or still image next." />
    </div>
  );
});
