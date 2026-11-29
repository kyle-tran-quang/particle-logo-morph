import { useSyncExternalStore } from 'react';

/** The four side-panel tabs, in display order. */
export const TAB_ORDER = ['artwork', 'look', 'motion', 'export'] as const;
export type TabId = typeof TAB_ORDER[number];

export interface NavSection { tab: TabId; id: string; nonce: number }
interface NavState {
  /** selected tab index (controlled by App) */
  tab: number;
  /** last "go to this section" request; `nonce` makes repeated requests for the same section distinct */
  section: NavSection | null;
}

let state: NavState = { tab: 0, section: null };
let nonce = 0;
const listeners = new Set<() => void>();
const set = (next: NavState) => { state = next; listeners.forEach((l) => l()); };

/** Tiny store so one panel can send the user to a tab, or to a section inside it, in another panel. */
export const nav = {
  subscribe(cb: () => void) { listeners.add(cb); return () => { listeners.delete(cb); }; },
  getState: () => state,
  setTab(index: number) { if (index !== state.tab) set({ ...state, tab: index }); },
  /** Switch tab and, when `sectionId` is given, ask that tab to open and scroll to the section. */
  goTo(tab: TabId, sectionId?: string) {
    set({ tab: TAB_ORDER.indexOf(tab), section: sectionId ? { tab, id: sectionId, nonce: ++nonce } : state.section });
  },
};

export function useNav<T>(selector: (s: NavState) => T): T {
  return useSyncExternalStore(nav.subscribe, () => selector(state), () => selector(state));
}
