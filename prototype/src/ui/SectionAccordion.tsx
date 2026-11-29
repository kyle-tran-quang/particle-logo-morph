import { memo, useEffect, useState, type ReactNode } from 'react';
import { Accordion, AccordionItem } from '@carbon/react';
import { useNav, type TabId } from './nav';

export interface SectionDef {
  /** stable id; other panels link to it with nav.goTo(tab, id) */
  id: string;
  title: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}

/**
 * Accordion whose open state is held here, so another panel can open and scroll to a section
 * (nav.goTo). Opening a section by hand works as usual.
 */
export const SectionAccordion = memo(function SectionAccordion({ tab, sections }: { tab: TabId; sections: SectionDef[] }) {
  const [open, setOpen] = useState<Record<string, boolean>>(() => Object.fromEntries(sections.map((s) => [s.id, !!s.defaultOpen])));
  const request = useNav((s) => s.section);

  useEffect(() => {
    if (!request || request.tab !== tab) return;
    setOpen((o) => ({ ...o, [request.id]: true }));
    // the tab switch and the accordion expansion both need a frame before the heading can be scrolled to
    const t = window.setTimeout(() => {
      const li = document.querySelector<HTMLElement>(`.section-${request.id}`);
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      li?.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
      li?.querySelector<HTMLElement>('.cds--accordion__heading')?.focus({ preventScroll: true });
    }, 80);
    return () => window.clearTimeout(t);
  }, [request, tab]);

  return (
    <Accordion size="md" isFlush>
      {sections.map((s) => (
        <AccordionItem
          key={s.id}
          className={`section-${s.id}`}
          title={s.title}
          open={!!open[s.id]}
          onHeadingClick={({ isOpen }) => setOpen((o) => ({ ...o, [s.id]: isOpen }))}
        >
          {s.children}
        </AccordionItem>
      ))}
    </Accordion>
  );
});
