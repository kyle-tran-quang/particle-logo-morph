import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { IconButton, Select, SelectItem } from '@carbon/react';
import { Maximize, Minimize, Pause, Play, Restart } from '@carbon/icons-react';
import { studio } from '../studio';
import { NumberSlider } from './ControlRow';
import { usePlayerState } from './useStudio';

const SPEEDS = [0.25, 0.5, 1, 2];
const fmt = (n: number) => n.toFixed(2);

export const Transport = memo(function Transport({ onFullscreen }: { onFullscreen: () => void }) {
  const state = usePlayerState();
  const [scrub, setScrub] = useState<number | null>(null);
  const scrubTimer = useRef(0);
  const [isFull, setIsFull] = useState(false);

  useEffect(() => {
    const onChange = () => setIsFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      window.clearTimeout(scrubTimer.current);
    };
  }, []);

  const onScrub = useCallback((v: number) => {
    setScrub(v);
    studio.seek(v);
    window.clearTimeout(scrubTimer.current);
    scrubTimer.current = window.setTimeout(() => setScrub(null), 400);
  }, []);
  const duration = Math.max(0.5, state.duration);
  const t = Math.min(duration, Math.max(0, scrub ?? state.t));

  return (
    <div className="transport" role="group" aria-label="Playback controls">
      <div className="transport__row">
        <IconButton
          kind="ghost"
          size="sm"
          label={state.playing ? 'Pause (Space)' : 'Play (Space)'}
          align="top-start"
          onClick={() => studio.toggle()}
        >
          {state.playing ? <Pause /> : <Play />}
        </IconButton>
        <IconButton
          kind="ghost"
          size="sm"
          label="Restart"
          align="top"
          onClick={() => { studio.seek(0); studio.play(); }}
        >
          <Restart />
        </IconButton>
        <div className="transport__scrub">
          <NumberSlider
            id="transport-scrub"
            label="Scrub"
            hideLabel
            hideTextInput
            hideRange
            min={0}
            max={duration}
            step={0.01}
            value={t}
            onChange={onScrub}
          />
        </div>
        <span className="transport__time" aria-hidden="true">{fmt(t)} / {fmt(duration)} s</span>
        <div className="transport__speed">
          <Select
            id="transport-speed"
            size="sm"
            labelText="Speed"
            hideLabel
            value={String(state.speed)}
            onChange={(e) => studio.setSpeed(Number(e.target.value))}
          >
            {SPEEDS.map((s) => <SelectItem key={s} value={String(s)} text={`${s}×`} />)}
          </Select>
        </div>
        <IconButton
          kind="ghost"
          size="sm"
          label={isFull ? 'Exit full screen (F)' : 'Full screen (F)'}
          align="top-end"
          onClick={onFullscreen}
        >
          {isFull ? <Minimize /> : <Maximize />}
        </IconButton>
      </div>
      <p className="transport__stats" aria-live="off">
        {state.fps > 0 ? `${state.fps.toFixed(0)} fps` : '— fps'} · {state.drawn.toLocaleString('en-US')} particles · quality {(state.quality * 100).toFixed(0)}%
      </p>
    </div>
  );
});
