import type { Role } from '../engine/types';

/**
 * Plain-language names for the part roles. The engine keeps the internal ids (capA / capB / core / flat);
 * everything the user reads goes through this file so the wording stays consistent.
 */
export const ROLE_LABEL: Record<Role, string> = {
  capA: 'Outer layer 1',
  capB: 'Outer layer 2',
  core: 'Centre layer',
  flat: 'Flat, no stack',
};

export const ROLE_HELP: Record<Role, string> = {
  capA: 'One end of the 3D stack.',
  capB: 'The opposite end of the 3D stack.',
  core: 'Sits in the middle of the stack, with glowing discs and the connector built around it.',
  flat: 'Stays in the middle plane and takes no part in the discs or connector.',
};

export const ROLE_ORDER: Role[] = ['capA', 'capB', 'core', 'flat'];

export const PROFILE_HELP = 'How the connector widens from the centre layer to the outer layers.';
export const CROSS_SECTION_HELP = '0 keeps the funnel round; 1 makes it follow the shape of your logo.';
export const NO_CROSS_SECTION_HELP = "Tunnel and filaments already follow your logo's outline.";
export const CONNECTOR_HELP = 'Funnel is a hollow shell. Tunnel fills it with shrinking copies of your logo. Filaments draws strands from one layer to the other.';

/* ---------- connector style picker ---------- */
export const CONNECTOR_STYLE_TITLE = 'Connector style';
export const CONNECTOR_STYLE_EMPTY = 'Connector suggestions appear once your artwork has been analysed.';
export const CONNECTOR_RECOMMENDED = 'Recommended';
export const CONNECTOR_WHY_SUMMARY = 'Why these suggestions';
export const CONNECTOR_WHY_INTRO = 'Styles are ranked by what the studio measured in your artwork.';
export const CONNECTOR_SUGGESTED_PREFIX = 'Suggested connector';
export const CONNECTOR_SUGGESTED_APPLY = 'Apply';
export const CONNECTOR_SUGGESTED_HELP = 'See all styles';

export const BEND_LABEL = 'Bend through centre';
export const BEND_HELP = 'How strongly strands are pulled through the centre layer. Only styles that pass through the centre use it.';

export const CONNECTOR_ADVANCED = 'Advanced';
export const STRAND_COUNT_LABEL = 'Strand count';
export const STRAND_COUNT_HELP = 'Rebuilds the particles.';
export const PAIRING_LABEL = 'Strand pairing';
export const PAIRING_HELP = 'How a point on outer layer 1 is matched to a point on outer layer 2. Rebuilds the particles.';
export const PAIRING_OPTIONS = [
  { value: 'angle', label: 'By angle' },
  { value: 'rank', label: 'Side by side' },
  { value: 'congruent', label: 'Copy of layer 1' },
] as const;
export const ANCHORS_LABEL = 'Strand ends';
export const ANCHORS_HELP = 'Where strands start and finish on each outer layer. Rebuilds the particles.';
export const ANCHORS_OPTIONS = [
  { value: 'mixed', label: 'Mixed' },
  { value: 'edge', label: 'Edges only' },
  { value: 'fill', label: 'Fill only' },
] as const;
export const WAYPOINT_LABEL = 'Pass through centre layer';

/** plain-language facts about how the two outer layers relate (ConnectorAnalysis.relation.kind) */
export const RELATION_FACT: Record<'congruent' | 'mirrored' | 'similar' | 'unrelated', string> = {
  congruent: 'The two outer layers are copies of each other.',
  mirrored: 'The two outer layers are mirrored copies of each other.',
  similar: 'The two outer layers are similar in size, but not copies.',
  unrelated: 'The two outer layers are unrelated shapes.',
};
export const NO_CAPS_FACT = 'There are not two outer layers yet, so strands have nothing to join.';
export const CORE_FACT_YES = 'There is a centre layer, so strands can pass through it.';
export const CORE_FACT_NO = 'There is no centre layer, so strands cannot pass through it.';
export const symmetryFact = (order: number, mirror: boolean): string => {
  const parts: string[] = [];
  if (order >= 2) parts.push(`repeats ${order} times around its centre`);
  if (mirror) parts.push('looks the same when flipped');
  return parts.length ? `Your artwork ${parts.join(' and ')}.` : 'Your artwork has no repeating pattern around its centre.';
};

