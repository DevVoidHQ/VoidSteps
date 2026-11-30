import { useEffect, useId, useSyncExternalStore } from "react";

/**
 * The dock: one floating bar at the bottom of every page that reshapes for
 * what you are doing. Pages describe what they can do with `useDock(spec)`;
 * the dock owns the selection (arrow keys and clicks) and the bar itself.
 *
 * Everything the dock does also exists elsewhere in the page. It is an extra
 * way in, never the only one.
 */

/** One choice in a sub bar (sort order, postpone target, path to move to). */
export interface DockOption {
  id: string;
  label: string;
  /** Optional letter. Sub bars also number their first nine options 1 to 9. */
  key?: string;
  /** Marks the current choice, for example the active sort. */
  active?: boolean;
  run: () => unknown;
}

/** A button on the idle dock that opens a sub bar of options. */
export interface DockMenu {
  id: string;
  label: string;
  /** Single key that opens it while nothing is selected. */
  key?: string;
  /** Heading shown at the start of the sub bar. */
  title: string;
  options: DockOption[];
}

/** Something you can do to the selected item or items. */
export interface DockAction {
  id: string;
  label: string;
  /** The key that runs it while something is selected. Use " " for space. */
  key: string;
  /** Also offered when several items are selected. */
  multi?: boolean;
  /** Works from the keyboard but is not shown in the bar (the open item shows it). */
  hidden?: boolean;
  danger?: boolean;
  /** Needs a second press of the same key before it runs. */
  confirm?: boolean;
  /** Runs on the selected ids. Ignored when `options` is set. */
  run?: (ids: string[]) => unknown;
  /** Opens a sub bar instead of running straight away. */
  options?: (ids: string[]) => DockOption[];
  /** Heading for the sub bar, for example "Postpone". */
  optionsTitle?: string;
  /** What the dock says after it ran. Defaults to the label. */
  done?: (ids: string[]) => string;
}

export interface DockSearch {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}

export interface DockItem {
  id: string;
  title: string;
}

export interface DockSpec {
  search?: DockSearch;
  /** Sub bars on the idle dock: sort, show, view, range and so on. */
  menus?: DockMenu[];
  /** Plain buttons on the idle dock, for example previous and next day. */
  buttons?: DockOption[];
  /** The page's create action. `keyLabel` only displays the existing key. */
  create?: { label: string; keyLabel?: string; run: () => void };
  /** Items in display order, for the arrow keys. */
  items?: DockItem[];
  /**
   * Actions on the selection. Without items there is nothing to select. A
   * function gets the selected ids, for actions that depend on the item (a
   * step's numbers match its open card, and a done step has fewer actions).
   */
  actions?: DockAction[] | ((ids: string[]) => DockAction[]);
  /** Enter on a single selected item. */
  onOpen?: (id: string) => void;
  /** Word for the selected things in the multi bar, for example "steps". */
  noun?: string;
}

interface State {
  spec: DockSpec | null;
  owner: string | null;
  selected: string[];
  cursor: string | null;
}

let state: State = { spec: null, owner: null, selected: [], cursor: null };
let selectedSet: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function set(next: Partial<State>) {
  const prevSelected = state.selected;
  state = { ...state, ...next };
  if (state.selected !== prevSelected) selectedSet = new Set(state.selected);
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getDockState(): Readonly<State> {
  return state;
}

/** Registers the current page's dock. The last page to render it wins. */
export function setDockSpec(owner: string, spec: DockSpec) {
  const items = spec.items ?? [];
  const ids = new Set(items.map((i) => i.id));
  let selected = state.selected.filter((id) => ids.has(id));
  let cursor = state.cursor && ids.has(state.cursor) ? state.cursor : null;
  // The selected item left the list (done, failed, filtered out): select the
  // one that took its place, so you can keep working down the list.
  if (state.owner === owner && state.cursor && !cursor && !selected.length && items.length) {
    const was = (state.spec?.items ?? []).findIndex((i) => i.id === state.cursor);
    if (was >= 0) {
      const next = items[Math.min(was, items.length - 1)].id;
      selected = [next];
      cursor = next;
    }
  }
  const same =
    selected.length === state.selected.length &&
    selected.every((id, i) => id === state.selected[i]);
  if (state.spec === spec && cursor === state.cursor && same) return;
  set({
    spec,
    owner,
    selected: same ? state.selected : selected,
    cursor,
  });
}

export function clearDockSpec(owner: string) {
  if (state.owner === owner) set({ spec: null, owner: null, selected: [], cursor: null });
}

export function selectDock(ids: string[], cursor: string | null = ids[ids.length - 1] ?? null) {
  set({ selected: ids, cursor });
}

export function clearDockSelection() {
  if (state.selected.length || state.cursor) set({ selected: [], cursor: null });
}

/** Describe this page's dock. Call it on every render with the current spec. */
export function useDock(spec: DockSpec) {
  const owner = useId();
  useEffect(() => {
    setDockSpec(owner, spec);
  });
  useEffect(() => () => clearDockSpec(owner), [owner]);
}

export function useDockState(): Readonly<State> {
  return useSyncExternalStore(subscribe, () => state);
}

/** The selected ids, as a set, for rows rendered in a loop. */
export function useDockSelectedIds(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => selectedSet);
}

/** Whether one row is selected. */
export function useDockSelected(id: string): boolean {
  return useSyncExternalStore(subscribe, () => selectedSet.has(id));
}

/** Ring for a selected row. Pair it with `data-dock-id` on the same element. */
export const DOCK_SELECTED_CLASS =
  "ring-2 ring-primary/60 ring-offset-2 ring-offset-background scroll-mt-24 scroll-mb-32";

/** Same ring drawn inside the row, for rows in scrolling lists that would clip an outer ring. */
export const DOCK_SELECTED_ROW_CLASS =
  "ring-2 ring-inset ring-primary/60 scroll-mt-24 scroll-mb-32";

/** The actions for a selection, whichever form the spec gave them in. */
export function dockActionsFor(spec: DockSpec | null, ids: string[]): DockAction[] {
  if (!spec?.actions) return [];
  return typeof spec.actions === "function" ? spec.actions(ids) : spec.actions;
}

/**
 * Takeover: while a capture bar (new step, routine, path, reminder) is open it
 * sits where the dock is, so the dock steps aside and comes back when it closes.
 */
let takeover = false;
const takeoverListeners = new Set<() => void>();
export function setDockTakeover(on: boolean) {
  if (takeover === on) return;
  takeover = on;
  takeoverListeners.forEach((l) => l());
}
export function useDockTakeover(): boolean {
  return useSyncExternalStore(
    (l) => {
      takeoverListeners.add(l);
      return () => takeoverListeners.delete(l);
    },
    () => takeover
  );
}
