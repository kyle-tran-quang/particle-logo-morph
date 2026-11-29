import { memo, useCallback } from 'react';
import { RadioTile, Tag, TileGroup } from '@carbon/react';
import { studio } from '../studio';
import type { ConnectorAnalysis } from '../engine/types';
import { ConnectorPictogram } from './ConnectorPictogram';
import {
  CONNECTOR_RECOMMENDED, CONNECTOR_STYLE_EMPTY, CONNECTOR_STYLE_TITLE, CONNECTOR_WHY_INTRO, CONNECTOR_WHY_SUMMARY,
  CORE_FACT_NO, CORE_FACT_YES, NO_CAPS_FACT, RELATION_FACT, symmetryFact,
} from './labels';
import { useStudio } from './useStudio';

/** used until the artwork has been analysed (Carbon tokens, with their g100 values as fallback) */
const FALLBACK_A = 'var(--cds-interactive, #4589ff)';
const FALLBACK_B = 'var(--cds-support-success, #42be65)';

const selectConnector = (s: { connector: ConnectorAnalysis | null }) => s.connector;
const selectApplied = (s: { appliedSuggestion: string | null }) => s.appliedSuggestion;
const selectColorA = (s: { derived: { colors: { a: string } } | null }) => s.derived?.colors.a ?? FALLBACK_A;
const selectColorB = (s: { derived: { colors: { b: string } } | null }) => s.derived?.colors.b ?? FALLBACK_B;

/** Measured facts, in plain words, behind the ranking. */
function facts(c: ConnectorAnalysis): string[] {
  return [
    c.relation ? RELATION_FACT[c.relation.kind] : NO_CAPS_FACT,
    symmetryFact(c.symmetry.order, c.symmetry.mirror),
    c.hasCore ? CORE_FACT_YES : CORE_FACT_NO,
  ];
}

const TITLE_ID = 'connector-picker-title';

/**
 * Picker for the connector style. The studio suggests styles that fit THIS artwork (best first); choosing one
 * applies mode, bend, twist and the strand recipe in one step. Selected = the last applied suggestion.
 */
export const ConnectorPicker = memo(function ConnectorPicker() {
  const connector = useStudio(selectConnector);
  const applied = useStudio(selectApplied);
  const colorA = useStudio(selectColorA);
  const colorB = useStudio(selectColorB);

  const onChange = useCallback((id: string | number) => {
    const s = studio.getSnapshot().connector?.suggestions.find((x) => x.id === id);
    if (s) studio.applySuggestion(s);
  }, []);

  const suggestions = connector?.suggestions ?? [];

  return (
    <div className="connector-picker">
      <p className="connector-picker__title" id={TITLE_ID}>{CONNECTOR_STYLE_TITLE}</p>
      {connector && suggestions.length > 0 ? (
        <>
          <TileGroup
            className="connector-picker__group"
            name="connector-style"
            aria-labelledby={TITLE_ID}
            valueSelected={applied ?? ''}
            onChange={onChange}
          >
            {suggestions.map((s, i) => (
              <RadioTile key={s.id} id={`connector-style-${s.id}`} value={s.id} className="connector-picker__tile">
                <span className="connector-picker__art">
                  <ConnectorPictogram suggestion={s} colorA={colorA} colorB={colorB} />
                </span>
                <span className="connector-picker__name">{s.label}</span>
                {i === 0 ? <Tag as="span" size="sm" type="blue" className="connector-picker__tag">{CONNECTOR_RECOMMENDED}</Tag> : null}
                <span className="connector-picker__reason">{s.reason}</span>
              </RadioTile>
            ))}
          </TileGroup>
          <details className="role-guide">
            <summary>{CONNECTOR_WHY_SUMMARY}</summary>
            <p className="control__helper">{CONNECTOR_WHY_INTRO}</p>
            <ul className="role-help" aria-label={CONNECTOR_WHY_SUMMARY}>
              {facts(connector).map((f) => <li key={f}>{f}</li>)}
            </ul>
          </details>
        </>
      ) : (
        <p className="control__helper">{CONNECTOR_STYLE_EMPTY}</p>
      )}
    </div>
  );
});
