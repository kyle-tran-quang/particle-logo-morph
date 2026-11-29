import { memo } from 'react';
import { Button } from '@carbon/react';
import { ArrowRight } from '@carbon/icons-react';
import { nav, type TabId } from './nav';

/** Bottom-of-panel pointer to the next step, so the Artwork → Motion → Look → Export order is discoverable. */
export const NextStep = memo(function NextStep({ to, label, hint }: { to: TabId; label: string; hint: string }) {
  return (
    <div className="next-step">
      <p className="control__helper">{hint}</p>
      <Button kind="tertiary" size="sm" renderIcon={ArrowRight} onClick={() => { nav.goTo(to); document.getElementById('side-panel')?.scrollTo({ top: 0 }); }}>
        {label}
      </Button>
    </div>
  );
});
