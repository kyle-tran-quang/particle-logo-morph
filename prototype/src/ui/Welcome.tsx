import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, Checkbox, Layer, Theme } from '@carbon/react';
import { ArrowRight } from '@carbon/icons-react';

const LS_KEY = 'particle-logo-studio.welcome.v1';

export function welcomeDismissed(): boolean {
  try {
    return localStorage.getItem(LS_KEY) === 'true';
  } catch {
    return false;
  }
}

function persistDismiss(value: boolean): void {
  try {
    if (value) {
      localStorage.setItem(LS_KEY, 'true');
    } else {
      localStorage.removeItem(LS_KEY);
    }
  } catch {
    // ignore
  }
}

interface WelcomeProps {
  open: boolean;
  onClose: () => void;
}

export function Welcome({ open, onClose }: WelcomeProps) {
  const [dontShow, setDontShow] = useState(false);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  // Focus the primary button when opened
  useEffect(() => {
    if (open) {
      const id = setTimeout(() => {
        closeButtonRef.current?.focus();
      }, 20);
      return () => clearTimeout(id);
    }
  }, [open]);

  // Lock background scroll and mark app content inert while open
  useEffect(() => {
    const appEl = document.querySelector('.app__content') as HTMLElement | null;
    if (open) {
      document.body.style.overflow = 'hidden';
      appEl?.setAttribute('inert', '');
    } else {
      document.body.style.overflow = '';
      appEl?.removeAttribute('inert');
    }
    return () => {
      document.body.style.overflow = '';
      appEl?.removeAttribute('inert');
    };
  }, [open]);

  // Focus trap
  useEffect(() => {
    if (!open) return;

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        handleClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;

      const focusable = dialog.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (e.shiftKey) {
        if (document.activeElement === first) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function handleClose() {
    persistDismiss(dontShow);
    onClose();
  }

  if (!open) return null;

  // Render into document.body via portal so the overlay is above all app stacking contexts
  return createPortal(
    <Theme theme="g100">
      <div className="welcome-overlay" role="dialog" aria-modal="true" aria-labelledby="welcome-title" ref={dialogRef}>
        <Layer withBackground className="welcome-surface">
          <div className="welcome-inner">
            {/* Header */}
            <div className="welcome-header">
              <p className="welcome-eyebrow">Particle logo studio</p>
              <h1 id="welcome-title" className="welcome-title">
                Turn a logo into a particle animation
              </h1>
              <p className="welcome-lead">
                Upload any flat SVG logo and watch it dissolve into a cloud of glowing particles, assemble into a 3D
                layered stack joined by a swirling connector of dust, then collapse back into the crisp flat artwork —
                all running live on your GPU in the browser.{' '}
                <span>Nothing leaves your machine.</span>
              </p>
            </div>

            {/* Two-column body */}
            <div className="welcome-body">
              {/* How it works */}
              <section aria-labelledby="welcome-how-title">
                <h2 id="welcome-how-title" className="welcome-section-title">
                  How it works
                </h2>
                <ol className="welcome-steps">
                  <li>
                    <strong>Add your logo.</strong> Upload an SVG or use the Maximo preset in the Artwork tab.
                  </li>
                  <li>
                    <strong>Check the layers.</strong> The studio splits the logo into parts and assigns each a role
                    in the 3D stack — outer layers, centre layer, or flat. Adjust in Artwork &gt; Parts.
                  </li>
                  <li>
                    <strong>Shape the look and motion.</strong> Use the Look tab to choose a connector style, colour
                    and glow, the Motion tab for timing, and the camera button to tilt, turn, roll and zoom the
                    camera.
                  </li>
                  <li>
                    <strong>Export.</strong> Record a video loop from the Export tab (MP4 or WebM), or save a still
                    PNG. Save the settings JSON to reuse the same look later.
                  </li>
                </ol>
              </section>

              {/* Good to know */}
              <section aria-labelledby="welcome-know-title">
                <h2 id="welcome-know-title" className="welcome-section-title">
                  Good to know
                </h2>
                <ul className="welcome-knowlist">
                  <li>Works best with a flat SVG of 2 to 4 shapes.</li>
                  <li>
                    Runs on your GPU and requires WebGL2 — a recent version of Chrome, Edge, Safari, or Firefox on
                    a laptop or desktop works well.
                  </li>
                  <li>Nothing is uploaded; everything runs locally in your browser.</li>
                  <li>
                    Shortcuts: <kbd>Space</kbd> play/pause · <kbd>F</kbd> fullscreen · <kbd>←</kbd> <kbd>→</kbd>{' '}
                    step 0.1 s.
                  </li>
                </ul>
              </section>
            </div>

            {/* Footer */}
            <div className="welcome-footer">
              <Checkbox
                id="welcome-dont-show"
                labelText="Don't show this again"
                checked={dontShow}
                onChange={(_e, { checked }) => setDontShow(checked)}
              />
              <Button
                kind="primary"
                renderIcon={ArrowRight}
                iconDescription="Get started"
                onClick={handleClose}
                ref={closeButtonRef}
              >
                Get started
              </Button>
            </div>
          </div>
        </Layer>
      </div>
    </Theme>,
    document.body,
  );
}
