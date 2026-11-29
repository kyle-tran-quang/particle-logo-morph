import { memo, useRef, useState } from 'react';
import {
  Button, ContentSwitcher, FileUploaderButton, InlineLoading, ProgressBar, Select, SelectItem, Switch, TextArea, Toggle,
} from '@carbon/react';
import { studio } from '../studio';
import type { VideoFormat } from '../engine/types';
import { supportedFormats } from '../engine/gl/recorder';
import { Notices } from './Notices';
import { SectionTitle } from './ControlRow';
import { SectionAccordion } from './SectionAccordion';
import { useStudio } from './useStudio';

function saveText(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const FORMATS = supportedFormats();
const FORMAT_ORDER: VideoFormat[] = ['mp4', 'webm'];
const FORMAT_NOTE: Record<VideoFormat, string> = {
  mp4: 'MP4 plays almost everywhere: slides, social, email and most editors.',
  webm: 'WebM is smaller and good for web pages, but some editors and apps can’t open it.',
};

const SIZES = [540, 720, 1080, 1440, 2160];

const Render = memo(function Render() {
  const exporting = useStudio((s) => s.exporting);
  const gpuError = useStudio((s) => s.gpuError);
  const ready = useStudio((s) => s.status === 'ready');
  const duration = useStudio((s) => s.duration);
  const resolution = useStudio((s) => s.params.look.resolution);
  const [format, setFormat] = useState<VideoFormat>(FORMATS.mp4 ? 'mp4' : 'webm');
  const [fps, setFps] = useState<30 | 60>(30);
  const [sizeChoice, setSizeChoice] = useState<'preview' | number>('preview');
  const [transparent, setTransparent] = useState(false);
  const size = sizeChoice === 'preview' ? resolution : sizeChoice;
  const alpha = transparent && format === 'webm';
  const busy = exporting !== null || !ready;
  const noVideo = !FORMATS.mp4 && !FORMATS.webm;
  const percent = Math.round((exporting?.progress ?? 0) * 100);
  return (
    <>
      <SectionTitle>Video</SectionTitle>
      <p className="export-hint">
        Records one seamless loop ({duration.toFixed(1)} s at {size} × {size}). Recording runs in real time, so it takes about as long as the loop.
      </p>
      <div className="control">
        <ContentSwitcher
          size="sm"
          selectedIndex={FORMAT_ORDER.indexOf(format)}
          onChange={({ name }) => { if (name === 'mp4' || name === 'webm') setFormat(name); }}
        >
          {FORMAT_ORDER.map((f) => (
            <Switch key={f} name={f} text={f === 'mp4' ? 'MP4' : 'WebM'} disabled={busy || !FORMATS[f]} />
          ))}
        </ContentSwitcher>
        <p className="control__helper">
          {FORMATS[format] ? FORMAT_NOTE[format] : `${format === 'mp4' ? 'MP4' : 'WebM'} isn’t supported in this browser.`}
        </p>
      </div>
      {format === 'webm' ? (
        <div className="control">
          <Toggle
            id="export-transparent"
            size="sm"
            labelText="Transparent background"
            labelA="Off"
            labelB="On"
            toggled={transparent}
            disabled={busy}
            onToggle={(checked: boolean) => setTransparent(checked)}
          />
          <p className="control__helper">
            Keeps the area around the logo see-through so you can place it over other content. Needs a browser and player that support WebM with transparency, such as Chrome.
          </p>
        </div>
      ) : null}
      <div className="control">
        <Select id="export-size" size="sm" labelText="Resolution" value={String(sizeChoice)} disabled={busy}
          onChange={(e) => setSizeChoice(e.target.value === 'preview' ? 'preview' : Number(e.target.value))}>
          <SelectItem value="preview" text={`Match preview (${resolution} × ${resolution})`} />
          {SIZES.map((s) => <SelectItem key={s} value={String(s)} text={`${s} × ${s}${s === 2160 ? ' (4K, slower, larger file)' : ''}`} />)}
        </Select>
      </div>
      <div className="control">
        <Select id="export-fps" size="sm" labelText="Frame rate" value={String(fps)} disabled={busy}
          onChange={(e) => setFps(e.target.value === '60' ? 60 : 30)}>
          <SelectItem value="30" text="30 fps" />
          <SelectItem value="60" text="60 fps (smoother, larger file)" />
        </Select>
      </div>
      <div className="control control--actions">
        <Button kind="primary" size="md" disabled={busy || !!gpuError || noVideo} onClick={() => void studio.exportVideo(format, fps, size, alpha)}>
          Export video
        </Button>
      </div>
      {noVideo ? (
        <p className="control__error" role="alert">This browser can’t record video. Try Chrome, Edge or Safari, or export a still image below.</p>
      ) : null}
      {exporting?.kind === 'video' ? (
        <div className="control">
          <ProgressBar label="Recording video" value={percent} max={100} helperText={`${percent}%`} />
          <Button kind="ghost" size="sm" onClick={() => studio.cancelExport()}>Cancel</Button>
        </div>
      ) : null}

      <SectionTitle>Still image</SectionTitle>
      <p className="export-hint">Saves the frame currently on screen as a PNG. Use the scrubber to pick the moment first.</p>
      <div className="control control--actions">
        <Button kind="tertiary" size="md" disabled={busy || !!gpuError} onClick={() => void studio.exportPng()}>Save frame as PNG</Button>
      </div>
      {exporting?.kind === 'png' ? <InlineLoading status="active" description="Rendering PNG…" /> : null}
      <p className="control__helper">Exports use full particle quality, whatever the live preview quality is.</p>
    </>
  );
});

/** Two-step reset: a stray click can't wipe the artwork and every setting. */
const ResetEverything = memo(function ResetEverything() {
  const [confirm, setConfirm] = useState(false);
  if (!confirm) {
    return <Button kind="danger--tertiary" size="sm" onClick={() => setConfirm(true)}>Reset everything</Button>;
  }
  return (
    <div role="alert">
      <p className="control__helper">This restores the Maximo preset and every default setting. It can't be undone.</p>
      <div className="control control--actions">
        <Button kind="danger" size="sm" onClick={() => { studio.resetAll(); setConfirm(false); }}>Yes, reset everything</Button>
        <Button kind="ghost" size="sm" onClick={() => setConfirm(false)}>Cancel</Button>
      </div>
    </div>
  );
});

const Settings = memo(function Settings() {
  const [paste, setPaste] = useState('');
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  const [importError, setImportError] = useState<string | null>(null);

  const importJson = (json: string) => {
    try { JSON.parse(json); } catch (e) { setImportError(`Not valid JSON: ${(e as Error).message}`); return; }
    setImportError(null);
    studio.importSettings(json);
    setPaste('');
  };

  return (
    <>
      <p className="export-hint">
        The settings file is a small text (JSON) snapshot of everything you’ve set: the camera, motion, colours, particle options and the SVG itself.
        It isn’t a video or an image. Save it to come back to this exact look later, share it with a teammate, or recreate a render with identical results.
      </p>
      <div className="control control--actions control--row">
        <Button kind="tertiary" size="sm" onClick={() => saveText(studio.exportSettings(), 'particle-logo-settings.json')}>Download JSON</Button>
        <Button kind="tertiary" size="sm" onClick={() => {
          void navigator.clipboard?.writeText(studio.exportSettings()).then(() => {
            setCopied(true);
            window.clearTimeout(timer.current);
            timer.current = window.setTimeout(() => setCopied(false), 1500);
          });
        }}>{copied ? 'Copied' : 'Copy JSON'}</Button>
      </div>
      <p className="control__helper">Importing replaces your current settings, and the artwork if the file includes one.</p>
      <div className="control">
        <FileUploaderButton
          labelText="Import settings file"
          buttonKind="ghost"
          size="sm"
          accept={['.json', 'application/json']}
          disableLabelChanges
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void f.text().then(importJson);
          }}
        />
      </div>
      <div className="control">
        <TextArea
          id="export-paste"
          labelText="Or paste settings JSON"
          rows={4}
          spellCheck={false}
          value={paste}
          invalid={importError !== null}
          invalidText={importError ?? ''}
          onChange={(e) => { setPaste(e.target.value); setImportError(null); }}
        />
      </div>
      <div className="control control--actions">
        <Button kind="tertiary" size="sm" disabled={!paste.trim()} onClick={() => importJson(paste)}>Import pasted JSON</Button>
      </div>
      <div className="control control--actions">
        <ResetEverything />
      </div>
    </>
  );
});

export const ExportPanel = memo(function ExportPanel() {
  return (
    <div>
      <div className="panel-section">
        <Notices />
        <Render />
      </div>
      <SectionAccordion
        tab="export"
        sections={[{ id: 'settings', title: 'Save or reset your settings', children: <Settings /> }]}
      />
    </div>
  );
});
