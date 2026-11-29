import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Popover, PopoverContent, TextInput } from '@carbon/react';

export const HEX_RE = /^#[0-9a-f]{6}$/i;

/** Carbon palette stops (white, gray 30 / 50, then the 50 stops; yellow 30 and orange 40 for contrast on black). */
const PALETTE: { name: string; hex: string }[] = [
  { name: 'White', hex: '#ffffff' },
  { name: 'Gray 30', hex: '#c6c6c6' },
  { name: 'Gray 50', hex: '#8d8d8d' },
  { name: 'Red 50', hex: '#fa4d56' },
  { name: 'Orange 40', hex: '#ff832b' },
  { name: 'Yellow 30', hex: '#f1c21b' },
  { name: 'Green 50', hex: '#24a148' },
  { name: 'Teal 50', hex: '#009d9a' },
  { name: 'Cyan 50', hex: '#1192e8' },
  { name: 'Blue 50', hex: '#4589ff' },
  { name: 'Purple 50', hex: '#a56eff' },
  { name: 'Magenta 50', hex: '#ee5396' },
];


/* ---------------------------------------------------------------------------
   HSV helpers + drag surfaces
   ------------------------------------------------------------------------- */
interface Hsv { h: number; s: number; v: number } // h 0..360, s / v 0..1

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

function hexToHsv(hex: string): Hsv {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max };
}

function hsvToHex({ h, s, v }: Hsv): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255);
  };
  return '#' + [f(5), f(3), f(1)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** Pointer-drag + keyboard surface. `onMove` gets 0..1 fractions of the element's box; `onKey` gets arrow deltas. */
function useDrag(onMove: (x: number, y: number) => void) {
  const ref = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const apply = useCallback((e: React.PointerEvent) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r || !r.width || !r.height) return;
    onMove(clamp((e.clientX - r.left) / r.width, 0, 1), clamp((e.clientY - r.top) / r.height, 0, 1));
  }, [onMove]);
  return {
    ref,
    onPointerDown: (e: React.PointerEvent) => {
      dragging.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      (e.currentTarget as HTMLElement).focus();
      apply(e);
    },
    onPointerMove: (e: React.PointerEvent) => { if (dragging.current) apply(e); },
    onPointerUp: () => { dragging.current = false; },
    onPointerCancel: () => { dragging.current = false; },
  };
}

/** Saturation (left to right) and brightness (bottom to top) for the current hue. */
const SvArea = memo(function SvArea({ hsv, onChange }: { hsv: Hsv; onChange: (n: Hsv) => void }) {
  const drag = useDrag(useCallback((x: number, y: number) => onChange({ h: hsv.h, s: x, v: 1 - y }), [hsv.h, onChange]));
  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 0.1 : 0.02;
    const d: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    const m = d[e.key];
    if (!m) return;
    e.preventDefault();
    onChange({ h: hsv.h, s: clamp(hsv.s + m[0], 0, 1), v: clamp(hsv.v + m[1], 0, 1) });
  };
  return (
    <div
      {...drag}
      className="color-picker__sv"
      style={{ backgroundColor: `hsl(${hsv.h} 100% 50%)` }}
      role="slider"
      tabIndex={0}
      aria-label="Saturation and brightness"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(hsv.v * 100)}
      aria-valuetext={`Saturation ${Math.round(hsv.s * 100)} percent, brightness ${Math.round(hsv.v * 100)} percent`}
      onKeyDown={onKeyDown}
    >
      <span className="color-picker__thumb" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: hsvToHex(hsv) }} />
    </div>
  );
});

/** Hue strip, 0..360. */
const HueSlider = memo(function HueSlider({ hsv, onChange }: { hsv: Hsv; onChange: (n: Hsv) => void }) {
  const drag = useDrag(useCallback((x: number) => onChange({ ...hsv, h: x * 360 }), [hsv, onChange]));
  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 15 : 2;
    const dh = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -step : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? step : 0;
    if (!dh) return;
    e.preventDefault();
    onChange({ ...hsv, h: clamp(hsv.h + dh, 0, 360) });
  };
  return (
    <div
      {...drag}
      className="color-picker__hue"
      role="slider"
      tabIndex={0}
      aria-label="Hue"
      aria-valuemin={0}
      aria-valuemax={360}
      aria-valuenow={Math.round(hsv.h)}
      onKeyDown={onKeyDown}
    >
      <span className="color-picker__thumb" style={{ left: `${(hsv.h / 360) * 100}%`, top: '50%', background: `hsl(${hsv.h} 100% 50%)` }} />
    </div>
  );
});

interface ColorPickerProps {
  /** #rrggbb */
  value: string;
  onChange: (hex: string) => void;
  /** accessible name of the swatch button, e.g. "Colour for part 2" */
  label: string;
  /** tooltip text on the swatch button */
  title?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * Carbon has no colour-picker component, so this is a Popover (swatch button) holding Carbon palette swatches and a
 * validated hex TextInput. Escape or a click outside closes it.
 */
export const ColorPicker = memo(function ColorPicker({ value, onChange, label, title, disabled, className }: ColorPickerProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(value));
  useEffect(() => {
    setDraft(value);
    // an outside change (palette, reset, hex typed) re-seeds the drag position; keep the hue where grey / black lose it
    setHsv((cur) => {
      if (hsvToHex(cur) === value.toLowerCase()) return cur;
      const n = hexToHsv(value);
      return n.s === 0 || n.v === 0 ? { ...n, h: cur.h } : n;
    });
  }, [value]);
  const onDrag = useCallback((n: Hsv) => { setHsv(n); onChange(hsvToHex(n)); }, [onChange]);
  const valid = HEX_RE.test(draft);
  const lower = value.toLowerCase();
  return (
    <Popover
      open={open}
      onRequestClose={() => setOpen(false)}
      align="bottom-start"
      autoAlign
      dropShadow
      className={`color-picker ${className ?? ''}`}
    >
      <button
        type="button"
        className="color-picker__swatch"
        style={{ background: value }}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={title ?? label}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      />
      <PopoverContent className="color-picker__content">
        <div role="dialog" aria-label={label} className="color-picker__body">
          <SvArea hsv={hsv} onChange={onDrag} />
          <HueSlider hsv={hsv} onChange={onDrag} />
          <div className="color-picker__grid" role="group" aria-label="Carbon palette">
            {PALETTE.map((c) => (
              <button
                key={c.hex}
                type="button"
                className="color-picker__option"
                style={{ background: c.hex }}
                aria-label={c.name}
                aria-pressed={lower === c.hex}
                title={`${c.name} ${c.hex}`}
                onClick={() => onChange(c.hex)}
              />
            ))}
          </div>
          <TextInput
            id={`color-hex-${label.replace(/\W+/g, '-').toLowerCase()}`}
            size="sm"
            labelText="Hex"
            value={draft}
            maxLength={7}
            invalid={!valid}
            invalidText="Enter a hex colour like #a56eff"
            onChange={(e) => {
              const v = e.target.value;
              setDraft(v);
              if (HEX_RE.test(v)) onChange(v.toLowerCase());
            }}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
});
