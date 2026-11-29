import { memo, useCallback } from 'react';
import { studio } from '../studio';
import { DEFAULT_FILAMENT, DEFAULT_PARAMS } from '../engine/defaults';
import type { DeepPartial } from '../engine/defaults';
import { PROFILE_PRESETS, presetToPoints } from '../engine/funnelProfile';
import type { ConnectorMode, Params, ProfilePreset } from '../engine/types';
import {
  ColorField, ParamNumber, ParamSelect, ParamSlider, ParamToggle, SectionReset, SectionTitle,
} from './ControlRow';
import { SectionAccordion } from './SectionAccordion';
import { NextStep } from './NextStep';
import { ConnectorPicker } from './ConnectorPicker';
import {
  ANCHORS_HELP, ANCHORS_LABEL, ANCHORS_OPTIONS, BEND_HELP, BEND_LABEL, CONNECTOR_ADVANCED, CONNECTOR_HELP, CROSS_SECTION_HELP,
  NO_CROSS_SECTION_HELP, PAIRING_HELP, PAIRING_LABEL, PAIRING_OPTIONS, PROFILE_HELP, ROLE_LABEL, STRAND_COUNT_HELP,
  STRAND_COUNT_LABEL, WAYPOINT_LABEL,
} from './labels';
import { ProfileCurve } from './ProfileCurve';
import { getParam, useStudio } from './useStudio';

/** Reset only the listed keys of one params group to their defaults (so one section never wipes another's settings). */
function resetKeys<G extends keyof Params>(group: G, keys: (keyof Params[G])[], extra: DeepPartial<Params> = {}) {
  const part: Record<string, unknown> = {};
  for (const k of keys) {
    const v = DEFAULT_PARAMS[group][k];
    part[k as string] = Array.isArray(v) ? [...v] : v;
  }
  studio.setParams({ ...extra, [group]: { ...part, ...((extra as Record<string, Record<string, unknown>>)[group] ?? {}) } } as DeepPartial<Params>);
}
const reset = (label: string, onReset: () => void) => <SectionReset onReset={onReset} label={label} />;

const FLOW = [
  { value: 1, label: '1 cycle' },
  { value: 2, label: '2 cycles' },
  { value: 3, label: '3 cycles' },
];
const PROFILE_OPTIONS = PROFILE_PRESETS.map((p) => ({ value: p.id, label: p.label }));
const CONNECTOR_MODE: { value: ConnectorMode; label: string }[] = [
  { value: 'funnel', label: 'Funnel' },
  { value: 'tunnel', label: 'Tunnel' },
  { value: 'filaments', label: 'Filaments' },
];
const COLOR_MODE = [
  { value: 'artwork', label: 'Artwork' },
  { value: 'custom', label: 'Custom' },
];
const RESOLUTION = [
  { value: 540, label: '540 × 540' },
  { value: 720, label: '720 × 720' },
  { value: 1080, label: '1080 × 1080' },
  { value: 1440, label: '1440 × 1440' },
];

/** Picking 'custom' from another preset starts the curve from that preset's shape (one setParams call). */
const onProfileSelect = (next: ProfilePreset) => {
  const { shape, stack } = studio.getSnapshot().params;
  if (next === 'custom' && shape.preset !== 'custom') {
    studio.setParams({ shape: { preset: 'custom', points: presetToPoints(shape.preset, stack.exponent) } });
  } else {
    studio.setParams({ shape: { preset: next } });
  }
};

const FunnelShape = memo(function FunnelShape() {
  const preset = useStudio((s) => s.params.shape.preset);
  const mode = useStudio((s) => s.params.funnel.mode);
  const points = useStudio((s) => s.params.shape.points);
  const onPoints = useCallback((p: number[]) => studio.setParams({ shape: { points: p } }), []);
  return (
    <>
      <ParamSelect path="shape.preset" label="Profile" options={PROFILE_OPTIONS} helper={PROFILE_HELP} onSelect={onProfileSelect} />
      {preset === 'hourglass' ? (
        <ParamSlider path="stack.exponent" label="Connector curve" min={0.5} max={3} step={0.05} helper="Shape of the connector's flare. Higher stays narrow longer, then opens sharply." />
      ) : null}
      {preset === 'custom' ? (
        <div className="control">
          <ProfileCurve points={points} onChange={onPoints} />
          <p className="control__helper">Drag a point, or focus it and use the arrow keys (Shift for bigger steps). Left is the centre layer, right is the outer layers.</p>
        </div>
      ) : null}
      {mode === 'funnel' ? (
        <ParamSlider path="shape.crossSection" label="Cross-section" min={0} max={1} step={0.01} helper={CROSS_SECTION_HELP} />
      ) : (
        <p className="control__helper">{NO_CROSS_SECTION_HELP}</p>
      )}
      <ParamSlider path="stack.neck" label="Width at centre layer" min={0.3} max={2} step={0.01} helper="How wide the connector is where it passes the centre layer." />
      <ParamSlider path="stack.mouth" label="Width at outer layers" min={0.3} max={2} step={0.01} helper="How wide the connector is where it meets the outer layers." />
      {reset('Reset connector width', () => {
        resetKeys('shape', ['preset', 'points', 'crossSection']);
        resetKeys('stack', ['exponent', 'neck', 'mouth']);
      })}
    </>
  );
});

const Colours = memo(function Colours() {
  const mode = useStudio((s) => getParam(s.params, 'colors.mode') as string);
  const off = mode !== 'custom';
  return (
    <>
      <ParamSelect path="colors.mode" label="Palette" options={COLOR_MODE} helper="Custom colours recolour the glowing discs and the connector. The logo itself keeps its own colours." />
      <ColorField path="colors.a" label={`${ROLE_LABEL.capA} colour`} disabled={off} />
      <ColorField path="colors.b" label={`${ROLE_LABEL.capB} colour`} disabled={off} />
      <ColorField path="colors.core" label={`${ROLE_LABEL.core} colour`} disabled={off} />
      {reset('Reset colours', () => studio.resetParams('colors'))}
    </>
  );
});

const resetConnector = () => resetKeys('funnel', ['enabled', 'mode', 'gain', 'flow', 'twist', 'bend'], { build: { filament: { ...DEFAULT_FILAMENT } } });

const SECTIONS = [
  {
    id: 'connector',
    title: 'Connector',
    defaultOpen: true,
    children: (
      <>
        <ConnectorPicker />
        <SectionTitle>Fine-tune</SectionTitle>
        <ParamSelect path="funnel.mode" label="Type" options={CONNECTOR_MODE} helper={CONNECTOR_HELP} />
        <ParamToggle path="funnel.enabled" label="Show connector" />
        <ParamSlider path="funnel.gain" label="Connector brightness" min={0} max={3} step={0.05} helper="How bright the connector particles are." />
        <ParamSelect path="funnel.flow" label="Flow cycles per loop" options={FLOW} helper="How many times particles travel through the connector in one loop." />
        <ParamSlider path="funnel.twist" label="Twist" min={0} max={6} step={0.05} helper="How tightly the connector swirls." />
        <ParamSlider path="funnel.bend" label={BEND_LABEL} min={0} max={1} step={0.01} helper={BEND_HELP} />
        <details className="connector-advanced">
          <summary>{CONNECTOR_ADVANCED}</summary>
          <ParamSelect path="build.filament.pairing" label={PAIRING_LABEL} options={[...PAIRING_OPTIONS]} helper={PAIRING_HELP} />
          <ParamSelect path="build.filament.anchors" label={ANCHORS_LABEL} options={[...ANCHORS_OPTIONS]} helper={ANCHORS_HELP} />
          <ParamToggle path="build.filament.waypoint" label={WAYPOINT_LABEL} />
          <ParamSlider path="build.filament.count" label={STRAND_COUNT_LABEL} min={200} max={3000} step={100} helper={STRAND_COUNT_HELP} />
        </details>
        {reset('Reset connector', resetConnector)}
      </>
    ),
  },
  { id: 'colour', title: 'Colour', children: <Colours /> },
  {
    id: 'stack',
    title: 'Stack layout',
    children: (
      <>
        <ParamSlider path="stack.gap" label="Layer spacing" min={0.1} max={1} step={0.01} helper="Distance between layers in the 3D stack." />
        <ParamSlider path="stack.breathe" label="Spacing pulse" min={0} max={0.3} step={0.005} helper="How much the spacing swells and relaxes during the loop." />
        <ParamSlider path="stack.capScale" label="Outer layer size" min={0.5} max={1.5} step={0.01} helper="Scales the two outer layers relative to the centre." />
        {reset('Reset stack layout', () => resetKeys('stack', ['gap', 'breathe', 'capScale']))}
      </>
    ),
  },
  { id: 'width', title: 'Connector width', children: <FunnelShape /> },
  {
    id: 'light',
    title: 'Brightness and glow',
    children: (
      <>
        <ParamSlider path="look.brightness" label="Brightness" min={0.3} max={2.5} step={0.05} />
        <ParamSlider path="look.bloom" label="Bloom" min={0} max={1.5} step={0.05} helper="Soft glow around bright particles." />
        <ParamSlider path="look.grain" label="Grain (px)" min={0} max={4} step={0.1} helper="Film-grain shimmer on every particle." />
        {reset('Reset brightness and glow', () => resetKeys('look', ['brightness', 'bloom', 'grain']))}
      </>
    ),
  },
  {
    id: 'particles',
    title: 'Particles',
    children: (
      <>
        <ParamSlider path="build.count" label="Count" min={50000} max={500000} step={10000} helper="Total particles. Changing it rebuilds the particles, which takes a moment." />
        <ParamNumber path="build.seed" label="Seed" min={0} max={999999} helper="Different seeds scatter the particles differently." />
        <ParamSlider path="build.rimRatio" label="Edge emphasis" min={0} max={1} step={0.01} helper="Higher puts more particles on the outline of each shape. Rebuilds the particles." />
        <ParamSlider path="build.discs" label="Discs per side" min={0} max={8} step={1} helper="Glowing rings between the centre and each outer layer. Rebuilds the particles." />
        <ParamSlider path="build.funnelShare" label="Connector density" min={0} max={0.7} step={0.01} helper="Share of particles that make up the connector. Rebuilds the particles." />
        {reset('Reset particles', () => resetKeys('build', ['count', 'seed', 'rimRatio', 'discs', 'funnelShare']))}
      </>
    ),
  },
  {
    id: 'output',
    title: 'Performance and output',
    children: (
      <>
        <ParamSlider path="look.quality" label="Preview quality" min={0.1} max={1} step={0.05} helper="Fraction of particles drawn in the live preview. Exports always use full quality." />
        <ParamToggle path="look.autoQuality" label="Lower quality automatically when playback is slow" />
        <ParamSelect path="look.resolution" label="Resolution" options={RESOLUTION} helper="Canvas size in pixels. Video and PNG exports use this size." />
        {reset('Reset performance and output', () => resetKeys('look', ['quality', 'autoQuality', 'resolution']))}
      </>
    ),
  },
];

export const LookPanel = memo(function LookPanel() {
  return (
    <div className="panel-section panel-section--flush">
      <SectionAccordion tab="look" sections={SECTIONS} />
      <div className="panel-section">
        <NextStep to="motion" label="Go to Motion" hint="Happy with the look? Set the timing of the loop next." />
      </div>
    </div>
  );
});
