import { IconButton } from '@carbon/react';
import { Asleep, Light } from '@carbon/icons-react';
import { studio } from '../studio';
import { useStudio } from './useStudio';

/** Stage-side button that flips the preview between the dark stage and a light one, for fine-tuning on a light page. */
export function BackgroundControl() {
  const light = useStudio((s) => s.params.look.background === 'light');
  return (
    <IconButton
      kind="ghost"
      size="md"
      label={light ? 'Switch to dark background' : 'Switch to light background'}
      align="left"
      onClick={() => studio.setParams({ look: { background: light ? 'dark' : 'light' } })}
    >
      {light ? <Asleep /> : <Light />}
    </IconButton>
  );
}
