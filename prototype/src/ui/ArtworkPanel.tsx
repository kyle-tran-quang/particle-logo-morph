import { memo, useCallback, useState } from 'react';
import {
  Button, ContentSwitcher, FileUploaderDropContainer, FileUploaderItem, IconButton, Select, SelectItem,
  Switch, TextArea, Toggle, Toggletip, ToggletipButton, ToggletipContent,
} from '@carbon/react';
import { Renew } from '@carbon/icons-react';
import { studio, PRESETS } from '../studio';
import type { PartInfo, Role } from '../engine/types';
import { ColorPicker } from './ColorPicker';
import { ArtworkSlider } from './ControlRow';
import { CONNECTOR_SUGGESTED_APPLY, CONNECTOR_SUGGESTED_PREFIX, ROLE_HELP, ROLE_LABEL, ROLE_ORDER } from './labels';
import { Notices } from './Notices';
import { NextStep } from './NextStep';
import { SectionAccordion } from './SectionAccordion';
import { useStudio } from './useStudio';

const ROLE_OPTIONS: { value: Role; label: string }[] = ROLE_ORDER.map((value) => ({ value, label: ROLE_LABEL[value] }));
const MAX_PARTS = 40;
const MAX_BYTES = 2 * 1024 * 1024;

const PresetSelect = memo(function PresetSelect() {
  const presetId = useStudio((s) => s.presetId);
  return (
    <Select
      id="artwork-preset"
      size="sm"
      labelText="Examples"
      value={presetId ?? ''}
      onChange={(e) => { if (e.target.value) studio.loadPreset(e.target.value); }}
    >
      {presetId === null ? <SelectItem value="" text="Custom artwork" disabled hidden /> : null}
      {PRESETS.map((p) => <SelectItem key={p.id} value={p.id} text={p.label} />)}
    </Select>
  );
});

const FileDrop = memo(function FileDrop() {
  const fileName = useStudio((s) => s.fileName);
  const [localError, setLocalError] = useState<string | null>(null);
  return (
    <div className="control">
      <FileUploaderDropContainer
        id="artwork-file"
        labelText="Drop an SVG here or click to upload (max 2 MB)"
        accept={['.svg', 'image/svg+xml']}
        maxFileSize={MAX_BYTES}
        onAddFiles={(_e, { addedFiles }) => {
          const f = addedFiles[0];
          if (!f) return;
          if (f.invalidFileType) { setLocalError(`“${f.name}” is not an SVG under 2 MB.`); return; }
          setLocalError(null);
          void studio.loadFile(f);
        }}
      />
      {localError ? <p className="control__error" role="alert">{localError}</p> : null}
      {fileName ? (
        <FileUploaderItem
          name={fileName}
          status="edit"
          iconDescription="Remove file and restore the default preset"
          onDelete={() => studio.resetAll()}
        />
      ) : null}
    </div>
  );
});

const SourceEditor = memo(function SourceEditor() {
  const svgText = useStudio((s) => s.artwork.svgText);
  return (
    <div className="control svg-source">
      <TextArea
        id="artwork-source"
        labelText="SVG source"
        helperText="Edits are applied after a short pause."
        rows={10}
        spellCheck={false}
        value={svgText}
        onChange={(e) => studio.setArtwork({ svgText: e.target.value })}
      />
      <div className="control control--actions">
        <Button kind="tertiary" size="sm" onClick={() => studio.downloadSvg()}>Download SVG</Button>
      </div>
    </div>
  );
});

/** Always visible: what the studio decided for this artwork (one line), with an icon button to go back to it. */
const FitSummary = memo(function FitSummary() {
  const autoFit = useStudio((s) => s.artwork.autoFit);
  const summary = useStudio((s) => s.fit?.summary ?? null);
  const duplicated = useStudio((s) => s.duplicated);
  const text = duplicated
    ? 'Duplicated layer: the whole logo is both outer layers.'
    : !autoFit ? 'Manual split' : summary ? `Auto-fit: ${summary}` : null;
  return (
    <div className="control fit-summary">
      {text ? <p className="control__helper" aria-live="polite">{text}</p> : <span />}
      <IconButton kind="ghost" size="sm" align="left" label="Re-fit to artwork" onClick={() => studio.refit()}>
        <Renew />
      </IconButton>
    </div>
  );
});

/** One-line pointer to the best-fitting connector style; the full picker (with the reasons) lives in Look → Connector. */
const SuggestedConnector = memo(function SuggestedConnector() {
  const top = useStudio((s) => s.connector?.suggestions[0] ?? null);
  if (!top) return null;
  return (
    <div className="control suggested-connector">
      <p className="control__label" title={top.reason}>{CONNECTOR_SUGGESTED_PREFIX}: {top.label}</p>
      <Button kind="tertiary" size="sm" onClick={() => studio.applySuggestion(top)}>{CONNECTOR_SUGGESTED_APPLY}</Button>
    </div>
  );
});

const DuplicateToggle = memo(function DuplicateToggle() {
  const stored = useStudio((s) => s.artwork.duplicate);
  const singleLayer = useStudio((s) => s.singleLayer);
  if (!singleLayer) return null;
  return (
    <div className="control">
      <Toggle
        id="artwork-duplicate"
        size="sm"
        labelText="Duplicate the layer"
        labelA="Off"
        labelB="On"
        toggled={stored}
        onToggle={(checked: boolean) => studio.setArtwork({ duplicate: checked })}
      />
      <p className="control__helper">Stacks two copies of the whole logo with a connector between them.</p>
    </div>
  );
});

const SplitSection = memo(function SplitSection() {
  // with autoFit the fit decides the split; show what it chose
  const mode = useStudio((s) => (s.artwork.autoFit && s.fit ? s.fit.splitMode : s.artwork.splitMode));
  const duplicated = useStudio((s) => s.duplicated);
  if (duplicated) return <p className="control__helper">The split does not apply while the layer is duplicated.</p>;
  return (
    <>
      <div className="control">
        <ContentSwitcher
          size="sm"
          selectedIndex={mode === 'shapes' ? 0 : 1}
          onChange={({ index }) => studio.setArtwork({ splitMode: index === 1 ? 'radial' : 'shapes' })}
        >
          <Switch name="shapes" text="Shapes" />
          <Switch name="radial" text="Radial" />
        </ContentSwitcher>
      </div>
      <FitToggle />
      {mode === 'shapes' ? (
        <ArtworkSlider field="minArea" label="Minimum part area" min={0} max={0.05} step={0.001} helper="Smaller shapes merge into their nearest neighbour." />
      ) : (
        <>
          <ArtworkSlider field="coreFrac" label="Core radius" min={0.1} max={0.7} step={0.01} />
          <ArtworkSlider field="splitAngle" label="Split angle (rad)" min={0} max={3.14} step={0.01} />
        </>
      )}
    </>
  );
});

const FitToggle = memo(function FitToggle() {
  const fit = useStudio((s) => s.artwork.fit);
  return (
    <div className="control">
      <Toggle
        id="artwork-fit"
        size="sm"
        labelText="Fit to artwork bounds"
        labelA="Off"
        labelB="On"
        toggled={fit}
        onToggle={(checked: boolean) => studio.setArtwork({ fit: checked })}
      />
    </div>
  );
});

const PartRow = memo(function PartRow({ part, role, pct, color }: { part: PartInfo; role: Role; pct: string; color: string | null }) {
  const onChange = useCallback((e: React.ChangeEvent<HTMLSelectElement>) => studio.setRole(part.id, e.target.value as Role), [part.id]);
  const onColor = useCallback((hex: string) => studio.setPartColor(part.id, hex), [part.id]);
  return (
    <li className="part">
      <img className="part__thumb" src={part.thumb} alt="" width={40} height={40} title={`${pct} of the artwork`} />
      <ColorPicker
        value={color ?? part.color}
        onChange={onColor}
        title={color ? `Recoloured to ${color}` : `Artwork colour ${part.color}. Click to recolour this part.`}
        label={`Colour for part ${part.id + 1}`}
      />
      <Select id={`part-role-${part.id}`} size="sm" labelText={`Layer for part ${part.id + 1}`} hideLabel value={role} onChange={onChange}>
        {ROLE_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value} text={o.label} />)}
      </Select>
    </li>
  );
});

/** Colour-only row for the duplicated logo (it has no layer to choose). */
const PartColor = memo(function PartColor({ part, color }: { part: PartInfo; color: string | null }) {
  const onColor = useCallback((hex: string) => studio.setPartColor(part.id, hex), [part.id]);
  return (
    <li className="part">
      <img className="part__thumb" src={part.thumb} alt="" width={40} height={40} />
      <ColorPicker
        value={color ?? part.color}
        onChange={onColor}
        title={color ? `Recoloured to ${color}` : `Artwork colour ${part.color}. Click to recolour the logo.`}
        label="Logo colour"
      />
    </li>
  );
});

const PartsTitle = memo(function PartsTitle() {
  const n = useStudio((s) => s.parts.length);
  return <>{n > 0 ? `Parts (${n})` : 'Parts'}</>;
});

const PartsList = memo(function PartsList() {
  const duplicated = useStudio((s) => s.duplicated);
  const parts = useStudio((s) => s.parts);
  const roles = useStudio((s) => s.roles);
  const partColors = useStudio((s) => s.partColors);
  const totalArea = parts.reduce((a, p) => a + p.area, 0) || 1;
  if (duplicated) {
    const only = parts[0];
    return (
      <>
        {only ? (
          <ul className="parts" aria-label="Artwork parts">
            <PartColor part={only} color={partColors[only.id] ?? null} />
          </ul>
        ) : null}
        <div className="control control--actions">
          <Button kind="ghost" size="sm" disabled={!partColors.some(Boolean)} onClick={() => studio.resetPartColors()}>Reset colours</Button>
        </div>
      </>
    );
  }
  return (
    <>
      <div className="parts-header">
        <span className="control__label">Colour and layer</span>
        <Toggletip align="bottom-end">
          <ToggletipButton label="What do the layers do?" />
          <ToggletipContent>
            <ul className="role-help" aria-label="What each layer does">
              {ROLE_ORDER.map((r) => (
                <li key={r}><strong>{ROLE_LABEL[r]}.</strong> {ROLE_HELP[r]}</li>
              ))}
            </ul>
          </ToggletipContent>
        </Toggletip>
      </div>
      {parts.length === 0 ? (
        <p className="control__helper">No parts yet. Parts appear once the artwork has been analysed.</p>
      ) : (
        <>
          <ul className="parts" aria-label="Artwork parts">
            {parts.slice(0, MAX_PARTS).map((p) => <PartRow key={p.id} part={p} role={roles[p.id] ?? 'flat'} color={partColors[p.id] ?? null} pct={`${((p.area / totalArea) * 100).toFixed(1)}%`} />)}
          </ul>
          {parts.length > MAX_PARTS ? (
            <p className="control__helper">Showing the {MAX_PARTS} largest of {parts.length} parts.</p>
          ) : null}
        </>
      )}
      <div className="control control--actions">
        <Button kind="ghost" size="sm" onClick={() => { studio.resetRoles(); studio.resetPartColors(); }}>Reset parts</Button>
      </div>
    </>
  );
});

/**
 * Progressive disclosure: the common path (pick or drop a logo, see what auto-fit chose) is always visible;
 * split tuning, per-part layers and the raw SVG live in collapsed sections.
 */
export const ArtworkPanel = memo(function ArtworkPanel() {
  return (
    <div>
      <div className="panel-section">
        <Notices gpu />
        <div className="control"><PresetSelect /></div>
        <FileDrop />
        <FitSummary />
        <DuplicateToggle />
        <SuggestedConnector />
      </div>
      <SectionAccordion
        tab="artwork"
        sections={[
          { id: 'split', title: 'Split settings', children: <SplitSection /> },
          { id: 'parts', title: <PartsTitle />, children: <PartsList /> },
          { id: 'source', title: 'SVG source', children: <SourceEditor /> },
        ]}
      />
      <div className="panel-section">
        <NextStep to="look" label="Go to Look" hint="Layers look right? Choose the connector style, colours and glow next." />
      </div>
    </div>
  );
});
