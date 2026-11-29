import { useState } from 'react';
import { IconButton, Popover, PopoverContent } from '@carbon/react';
import { CubeView } from '@carbon/icons-react';
import { studio } from '../studio';
import { CameraFrame } from './CameraFrame';
import { ParamSlider, SectionReset } from './ControlRow';

/** Stage-side button that opens every camera control in a popover, so it works from every tab. */
export function CameraControl() {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      align="left-top"
      dropShadow
      onRequestClose={() => setOpen(false)}
      onKeyDown={(e: React.KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); }}
    >
      <IconButton
        kind="ghost"
        size="md"
        label="Camera"
        align="left"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <CubeView />
      </IconButton>
      <PopoverContent className="camera-control__content">
        <h2 className="camera-control__title">Camera</h2>
        <CameraFrame />
        <ParamSlider path="camera.sway" label="Sway" min={0} max={0.3} step={0.005} helper="Gentle idle rocking of the camera during the loop." />
        <ParamSlider path="camera.spin" label="Spin" min={0} max={1.5} step={0.01} helper="How far the stack twists back and forth during the loop." />
        <ParamSlider path="camera.distance" label="Distance" min={3} max={20} step={0.1} helper="Perspective strength. Lower is more dramatic." />
        <ParamSlider path="camera.scale" label="Zoom" min={0.4} max={1.6} step={0.01} helper="Logo size in the frame." />
        <SectionReset onReset={() => studio.resetParams('camera')} label="Reset all camera settings" />
      </PopoverContent>
    </Popover>
  );
}
