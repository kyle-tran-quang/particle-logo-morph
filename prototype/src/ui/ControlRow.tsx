import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Button, NumberInput, Select, SelectItem, Slider, TextInput, Toggle } from '@carbon/react';
import { studio } from '../studio';
import type { ArtworkSettings } from '../engine/types';
import { ColorPicker, HEX_RE } from './ColorPicker';
import { getParam, setParam, useStudio } from './useStudio';

const idOf = (prefix: string, key: string) => `${prefix}-${key.replace(/\./g, '-')}`;
const noLabel = () => '';

/* -------------------------------------------------------------------------- */
/* Generic, presentational building blocks                                    */
/* -------------------------------------------------------------------------- */

interface NumberSliderProps {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  helper?: string;
  hideTextInput?: boolean;
  hideLabel?: boolean;
  /** hide the min / max end labels (used by the transport scrubber) */
  hideRange?: boolean;
  onChange: (value: number) => void;
}

/** Carbon Slider with a typeable number field; only fires `onChange` for real, in-range value changes. */
export const NumberSlider = memo(function NumberSlider({
  id, label, value, min, max, step, helper, hideTextInput = false, hideLabel, hideRange = true, onChange,
}: NumberSliderProps) {
  const current = useRef(value);
  current.current = value;
  const handle = useCallback(({ value: v }: { value: number }) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) return;
    // Carbon also calls onChange when it re-syncs from the controlled value; ignore those.
    if (Math.abs(v - current.current) < step / 1000) return;
    onChange(v);
  }, [onChange, min, max, step]);
  return (
    <div className="control">
      <Slider
        id={id}
        labelText={label}
        hideLabel={hideLabel}
        ariaLabelInput={label}
        min={min}
        max={max}
        step={step}
        value={value}
        hideTextInput={hideTextInput}
        formatLabel={hideRange ? noLabel : undefined}
        onChange={handle}
      />
      {helper ? <p className="control__helper">{helper}</p> : null}
    </div>
  );
});

/* -------------------------------------------------------------------------- */
/* Studio-bound controls. Each subscribes to ONLY its own value.              */
/* -------------------------------------------------------------------------- */

interface ParamSliderProps { path: string; label: string; min: number; max: number; step: number; helper?: string }

export const ParamSlider = memo(function ParamSlider({ path, label, min, max, step, helper }: ParamSliderProps) {
  const value = useStudio(useCallback((s) => getParam(s.params, path) as number, [path]));
  const onChange = useCallback((v: number) => setParam(path, v), [path]);
  return (
    <NumberSlider id={idOf('p', path)} label={label} min={min} max={max} step={step} helper={helper} value={value} onChange={onChange} />
  );
});

type NumericArtworkKey = 'minArea' | 'coreFrac' | 'splitAngle';
interface ArtworkSliderProps { field: NumericArtworkKey; label: string; min: number; max: number; step: number; helper?: string }

export const ArtworkSlider = memo(function ArtworkSlider({ field, label, min, max, step, helper }: ArtworkSliderProps) {
  // with autoFit the fit decides these; show its values instead of the stale stored ones
  const value = useStudio(useCallback((s) => (s.artwork.autoFit && s.fit ? s.fit[field] : s.artwork[field]), [field]));
  const onChange = useCallback((v: number) => studio.setArtwork({ [field]: v } as Partial<ArtworkSettings>), [field]);
  return (
    <NumberSlider id={idOf('a', field)} label={label} min={min} max={max} step={step} helper={helper} value={value} onChange={onChange} />
  );
});

export const ParamToggle = memo(function ParamToggle({ path, label }: { path: string; label: string }) {
  const value = useStudio(useCallback((s) => getParam(s.params, path) as boolean, [path]));
  return (
    <div className="control">
      <Toggle
        id={idOf('t', path)}
        size="sm"
        labelText={label}
        labelA="Off"
        labelB="On"
        toggled={value}
        onToggle={(checked: boolean) => setParam(path, checked)}
      />
    </div>
  );
});

interface Option<T> { value: T; label: string }

export function ParamSelect<T extends string | number>({ path, label, options, helper, onSelect }: {
  path: string; label: string; options: Option<T>[]; helper?: string;
  /** replaces the default `setParam(path, value)` when a selection needs to change more than one param */
  onSelect?: (value: T) => void;
}) {
  const value = useStudio(useCallback((s) => getParam(s.params, path) as T, [path]));
  return (
    <div className="control">
      <Select
        id={idOf('s', path)}
        size="sm"
        labelText={label}
        helperText={helper}
        value={String(value)}
        onChange={(e) => {
          const o = options.find((x) => String(x.value) === e.target.value);
          if (o) { if (onSelect) onSelect(o.value); else setParam(path, o.value); }
        }}
      >
        {options.map((o) => <SelectItem key={String(o.value)} value={String(o.value)} text={o.label} />)}
      </Select>
    </div>
  );
}

export const ParamNumber = memo(function ParamNumber({ path, label, min, max, helper }: {
  path: string; label: string; min: number; max: number; helper?: string;
}) {
  const value = useStudio(useCallback((s) => getParam(s.params, path) as number, [path]));
  return (
    <div className="control">
      <NumberInput
        id={idOf('n', path)}
        size="sm"
        label={label}
        helperText={helper}
        min={min}
        max={max}
        step={1}
        value={value}
        onChange={(_e, state) => {
          const n = Number(state.value);
          if (Number.isFinite(n) && n >= min && n <= max) {
            const r = Math.round(n);
            if (r !== value) setParam(path, r);
          }
        }}
      />
    </div>
  );
});

export { HEX_RE };

/** Carbon colour picker (swatch popover) + validated `#rrggbb` text field. */
export const ColorField = memo(function ColorField({ path, label, disabled }: { path: string; label: string; disabled?: boolean }) {
  const value = useStudio(useCallback((s) => getParam(s.params, path) as string, [path]));
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const valid = HEX_RE.test(draft);
  const id = idOf('c', path);
  return (
    <div className="control color-field">
      <ColorPicker
        label={`${label} colour picker`}
        disabled={disabled}
        value={value}
        onChange={(hex) => setParam(path, hex)}
      />
      <TextInput
        id={id}
        size="sm"
        labelText={label}
        value={draft}
        disabled={disabled}
        maxLength={7}
        invalid={!valid}
        invalidText="Enter a hex colour like #a56eff"
        onChange={(e) => {
          const v = e.target.value;
          setDraft(v);
          if (HEX_RE.test(v)) setParam(path, v.toLowerCase());
        }}
      />
    </div>
  );
});

export function SectionReset({ onReset, label = 'Reset' }: { onReset: () => void; label?: string }) {
  return (
    <div className="control control--actions">
      <Button kind="ghost" size="sm" onClick={onReset}>{label}</Button>
    </div>
  );
}

export function SectionTitle({ children }: { children: string }) {
  return <h3 className="section-title">{children}</h3>;
}
