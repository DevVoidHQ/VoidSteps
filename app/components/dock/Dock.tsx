import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Search, Plus, Undo2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { useToast } from "@/contexts/ToastContext";
import { reportError } from "@/lib/error-store";
import { asOneAction } from "@/lib/undo";
import { useUndoActions } from "@/hooks/useUndoShortcuts";
import {
  clearDockSelection,
  dockActionsFor,
  getDockState,
  selectDock,
  useDockState,
  type DockAction,
  type DockOption,
  useDockTakeover,
} from "@/lib/dock";

/**
 * The dock bar. Reads the current page's spec from the dock store and
 * reshapes for what you are doing: idle, searching, a sub bar of options,
 * a selection, or a short "done, undo?" note after an action.
 *
 * Keys are read on the document in the capture phase so the dock can claim a
 * key (p and m while something is selected) before the app wide shortcuts see
 * it; anything the dock does not handle passes through untouched.
 */

type Mode =
  | { kind: "idle" }
  | { kind: "search" }
  | {
      kind: "options";
      title: string;
      options: DockOption[];
      from: "menu" | "action";
      /** Set when the sub bar came from an action on the selection. */
      verb?: string;
    };

const FLASH_MS = 2400;
const MAX_FILTERLESS = 9;

function isEditable(el: EventTarget | null): boolean {
  const t = el as HTMLElement | null;
  if (!t || !t.closest) return false;
  return !!t.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']");
}

/** A dialog, menu or listbox on top owns the keyboard. */
function overlayOpen(): boolean {
  return !!document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]');
}

/** Controls that use the arrow keys themselves keep them. */
function ownsArrows(el: EventTarget | null): boolean {
  const t = el as HTMLElement | null;
  return !!t?.closest?.(
    '[role="tablist"], [role="radiogroup"], [role="slider"], [role="grid"], [role="tree"], .react-flow'
  );
}

/** The dock item a click landed on, if any. */
function itemAt(el: EventTarget | null): string | null {
  const t = (el as HTMLElement | null)?.closest?.(
    "[data-dock-id], [data-step-id]"
  ) as HTMLElement | null;
  return t?.dataset.dockId ?? t?.dataset.stepId ?? null;
}

function onBody(el: EventTarget | null): boolean {
  return el === document.body || el === document.documentElement || el === null;
}

function keyName(k: string): string {
  return k === " " ? "space" : k;
}

function scrollToItem(id: string | null) {
  if (!id) return;
  const sel = `[data-dock-id="${CSS.escape(id)}"], [data-step-id="${CSS.escape(id)}"]`;
  document.querySelector(sel)?.scrollIntoView({ block: "nearest" });
}

function Kbd({ k }: { k?: string }) {
  if (!k) return null;
  return <kbd className="rounded bg-field px-1.5 type-kbd text-muted-foreground">{keyName(k)}</kbd>;
}

export default function Dock() {
  const { spec, selected } = useDockState();
  const takenOver = useDockTakeover();
  const toast = useToast();
  const { undo } = useUndoActions();
  const [mode, setMode] = useState<Mode>({ kind: "idle" });
  // A confirm is armed for one selection only; changing the selection disarms it.
  const [armedFor, setArmedFor] = useState<{ id: string; sel: string } | null>(null);
  const selKey = selected.join("|");
  const armed = armedFor && armedFor.sel === selKey ? armedFor.id : null;
  const setArmed = useCallback(
    (id: string | null) => setArmedFor(id ? { id, sel: getDockState().selected.join("|") } : null),
    []
  );
  const [flash, setFlash] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [optIndex, setOptIndex] = useState(0);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const armTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const items = spec?.items ?? [];
  const actions = dockActionsFor(spec, selected);
  const multi = selected.length > 1;
  const visibleActions = actions.filter((a) => !a.hidden && (multi ? a.multi : true));
  const selectedTitle =
    selected.length === 1 ? items.find((i) => i.id === selected[0])?.title : undefined;

  const showFlash = useCallback((text: string) => {
    setFlash(text);
    clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(null), FLASH_MS);
  }, []);

  const toIdle = useCallback(() => {
    // The old bar fades out for a moment; its input must not keep the focus.
    const active = document.activeElement as HTMLElement | null;
    if (active?.closest?.("[data-dock-root]")) active.blur();
    setMode({ kind: "idle" });
    setFilter("");
    setOptIndex(0);
  }, []);

  const runOption = useCallback(
    async (o: DockOption, verb?: string) => {
      toIdle();
      try {
        const ids = getDockState().selected;
        // An option picked for several selected items is one undo entry.
        if (verb && ids.length > 1) await asOneAction(verb, async () => o.run());
        else await o.run();
        if (verb) showFlash(`${verb}: ${o.label}`);
      } catch (error) {
        await reportError("mutation", error, { action: `dock:${o.id}` });
        toast.error("That did not work");
      }
    },
    [toIdle, toast, showFlash]
  );

  const runAction = useCallback(
    async (a: DockAction) => {
      const ids = getDockState().selected;
      if (!ids.length) return;
      if (a.options) {
        setFlash(null);
        setMode({
          kind: "options",
          title: a.optionsTitle ?? a.label,
          options: a.options(ids),
          from: "action",
          verb: a.label,
        });
        setFilter("");
        setOptIndex(0);
        return;
      }
      if (a.confirm && armed !== a.id) {
        setArmed(a.id);
        clearTimeout(armTimer.current);
        armTimer.current = setTimeout(() => setArmed(null), 3000);
        return;
      }
      setArmed(null);
      if (!a.run) return;
      try {
        // Several items: one undo entry for the whole batch.
        if (ids.length > 1) await asOneAction(a.label, async () => a.run!(ids));
        else await a.run(ids);
        // An empty "done" means the action speaks for itself (it opened a dialog).
        const note = a.done ? a.done(ids) : a.label;
        if (note) showFlash(note);
      } catch (error) {
        await reportError("mutation", error, { action: `dock:${a.id}` });
        toast.error(`${a.label} failed`);
      }
    },
    [armed, setArmed, showFlash, toast]
  );

  const filteredOptions = useMemo(
    () =>
      mode.kind === "options"
        ? mode.options.filter((o) => o.label.toLowerCase().includes(filter.trim().toLowerCase()))
        : [],
    [mode, filter]
  );
  const needsFilter = mode.kind === "options" && mode.options.length > MAX_FILTERLESS;

  const move = useCallback((dir: 1 | -1, extend: boolean) => {
    const { selected: sel, cursor: cur, spec: s } = getDockState();
    const list = s?.items ?? [];
    if (!list.length) return;
    const at = cur ? list.findIndex((i) => i.id === cur) : -1;
    const next =
      at < 0 ? (dir === 1 ? 0 : list.length - 1) : Math.max(0, Math.min(list.length - 1, at + dir));
    const id = list[next].id;
    if (extend) {
      const base = sel.length ? sel : cur ? [cur] : [];
      selectDock(base.includes(id) ? base : [...base, id], id);
    } else {
      selectDock([id], id);
    }
    setFlash(null);
    requestAnimationFrame(() => scrollToItem(id));
  }, []);

  // Clicking an item selects it (shift adds it); clicking empty page space clears.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const s = getDockState().spec;
      if (!s?.items?.length) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("[data-dock-root], [role='dialog'], [role='menu'], [role='listbox']"))
        return;
      const id = itemAt(target);
      const known = id && s.items.some((i) => i.id === id);
      if (!known) {
        if (target?.closest?.("main")) clearDockSelection();
        return;
      }
      const { selected: sel } = getDockState();
      if (e.shiftKey && sel.length) {
        selectDock(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id], id);
      } else {
        selectDock([id], id);
      }
      setFlash(null);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  // Keyboard.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = getDockState().spec;
      if (!s) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // The dock's own inputs handle their keys in React.
      if ((e.target as HTMLElement | null)?.closest?.("[data-dock-root]")) {
        if (isEditable(e.target)) return;
      } else if (isEditable(e.target)) {
        return;
      }
      if (overlayOpen()) return;

      const k = e.key;
      const claim = () => {
        e.preventDefault();
        e.stopPropagation();
      };

      if (mode.kind === "options") {
        if (k === "Escape") return void (claim(), toIdle());
        const n = Number(k);
        if (Number.isInteger(n) && n >= 1 && n <= 9) {
          const o = filteredOptions[n - 1];
          if (o) return void (claim(), runOption(o, mode.verb));
        }
        const byKey = filteredOptions.find((o) => o.key && o.key === k);
        if (byKey) return void (claim(), runOption(byKey, mode.verb));
        return;
      }

      if (mode.kind === "search" && k === "Escape") {
        claim();
        return toIdle();
      }

      const sel = getDockState().selected;
      const list = s.items ?? [];

      if (k === "Escape") {
        // Not claimed: Escape still closes an open card or panel as before.
        if (sel.length) clearDockSelection();
        return;
      }
      if (list.length && (k === "ArrowDown" || k === "ArrowUp") && !ownsArrows(e.target)) {
        claim();
        return move(k === "ArrowDown" ? 1 : -1, e.shiftKey);
      }
      if (k === "u" && !e.shiftKey) {
        claim();
        return void undo();
      }
      if (sel.length) {
        if (k === "Enter") {
          if (!onBody(e.target) || sel.length !== 1 || !s.onOpen) return;
          claim();
          return s.onOpen(sel[0]);
        }
        // Space and Enter on a focused control keep their normal meaning.
        if (k === " " && !onBody(e.target)) return;
        const a = dockActionsFor(s, sel).find((x) => x.key === k && (sel.length === 1 || x.multi));
        if (a) {
          claim();
          setFlash(null);
          return void runAction(a);
        }
        return;
      }
      // Nothing selected: idle keys. p, m, n and r fall through to the app.
      if (k === "/" && s.search) {
        claim();
        setFlash(null);
        return setMode({ kind: "search" });
      }
      const menu = (s.menus ?? []).find((m) => m.key && m.key === k);
      if (menu) {
        claim();
        setFlash(null);
        setFilter("");
        setOptIndex(0);
        return setMode({ kind: "options", title: menu.title, options: menu.options, from: "menu" });
      }
      const button = (s.buttons ?? []).find((b) => b.key && b.key === k);
      if (button && onBody(e.target)) {
        claim();
        return void runOption(button);
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [mode, filteredOptions, move, runAction, runOption, toIdle, undo]);

  // Size the bar to its content so state changes animate smoothly.
  const innerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const hasSpec = !!spec;
  useLayoutEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    const measure = () =>
      setSize((prev) =>
        prev && prev.w === el.offsetWidth && prev.h === el.offsetHeight
          ? prev
          : { w: el.offsetWidth, h: el.offsetHeight }
      );
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasSpec]);

  if (!spec) return null;

  const chip =
    "inline-flex items-center gap-2 rounded-full px-3 py-1.5 type-label transition-colors whitespace-nowrap";
  const idleChip = cn(chip, "text-foreground hover:bg-muted");

  let body: React.ReactNode;
  let bodyKey: string;

  if (flash && mode.kind === "idle") {
    bodyKey = "flash";
    body = (
      <div className="flex items-center gap-1.5">
        <span className="px-2 type-label text-foreground">{flash}</span>
        <button type="button" className={idleChip} onClick={() => void undo()}>
          <Undo2 className="h-4 w-4" /> Undo <Kbd k="u" />
        </button>
      </div>
    );
  } else if (mode.kind === "search" && spec.search) {
    bodyKey = "search";
    const search = spec.search;
    body = (
      <div className="flex items-center gap-2">
        <label className="flex items-center gap-2 rounded-full bg-field px-3 py-1.5">
          <Search className="h-4 w-4 text-muted-foreground" />
          <input
            autoFocus
            value={search.value}
            onChange={(e) => search.onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                if (search.value) search.onChange("");
                else toIdle();
              } else if (e.key === "Enter" || e.key === "ArrowDown") {
                e.preventDefault();
                toIdle();
                (e.target as HTMLInputElement).blur();
                const first = getDockState().spec?.items?.[0];
                if (first) {
                  selectDock([first.id], first.id);
                  requestAnimationFrame(() => scrollToItem(first.id));
                }
              }
            }}
            placeholder={search.placeholder ?? "Search"}
            className="w-72 bg-transparent type-body text-foreground outline-none placeholder:text-muted-foreground"
          />
        </label>
        <span className="pr-1 type-meta text-muted-foreground">
          {items.length} {items.length === 1 ? "match" : "matches"}
        </span>
        <Kbd k="esc" />
      </div>
    );
  } else if (mode.kind === "options") {
    bodyKey = `options:${mode.title}`;
    const shown = filteredOptions;
    const heading = (
      <span className="whitespace-nowrap px-2 type-meta text-muted-foreground">
        {mode.title}
        {mode.from === "action" && selected.length === 1 && selectedTitle ? (
          <span className="text-foreground"> {selectedTitle}</span>
        ) : mode.from === "action" && selected.length > 1 ? (
          <span className="text-foreground">
            {" "}
            {selected.length} {spec.noun ?? "items"}
          </span>
        ) : null}
      </span>
    );
    const optionButtons = shown.map((o, i) => (
      <button
        key={o.id}
        type="button"
        onClick={() => void runOption(o, mode.verb)}
        className={cn(
          chip,
          o.active
            ? "bg-primary-light text-primary"
            : needsFilter && i === optIndex
              ? "bg-muted text-foreground"
              : "text-foreground hover:bg-muted"
        )}
      >
        {!needsFilter && i < 9 && <Kbd k={String(i + 1)} />}
        {o.label}
        {o.key && <Kbd k={o.key} />}
      </button>
    ));
    body = needsFilter ? (
      // Long lists (paths): a filter field on top, the choices wrap below.
      <div className="flex max-w-[min(720px,90vw)] flex-col gap-1.5">
        <div className="flex items-center gap-2">
          {heading}
          <input
            autoFocus
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setOptIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                toIdle();
              } else if (e.key === "ArrowDown" || e.key === "ArrowRight") {
                e.preventDefault();
                setOptIndex((i) => Math.min(i + 1, shown.length - 1));
              } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
                e.preventDefault();
                setOptIndex((i) => Math.max(i - 1, 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                const o = shown[optIndex];
                if (o) void runOption(o, mode.verb);
              }
            }}
            placeholder="Type to filter, enter to pick"
            className="min-w-0 flex-1 rounded-full bg-field px-3 py-1 type-body text-foreground outline-none placeholder:text-muted-foreground"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {optionButtons}
          {shown.length === 0 && (
            <span className="px-2 py-1.5 type-meta text-muted-foreground">Nothing matches</span>
          )}
        </div>
      </div>
    ) : (
      // Short lists stay one row, so the bar stays a pill.
      <div className="flex items-center gap-1">
        {heading}
        {optionButtons}
        <Kbd k="esc" />
      </div>
    );
  } else if (selected.length) {
    bodyKey = multi ? "multi" : `one:${selected[0]}`;
    body = (
      // One step: no title, its ring in the list already says which. Several:
      // say how many.
      <div className="flex items-center gap-0.5">
        {multi && (
          <span className="px-2 type-label text-foreground">
            {selected.length} {spec.noun ?? "items"}
          </span>
        )}
        {visibleActions.map((a) => {
          const isArmed = armed === a.id;
          return (
            <button
              key={a.id}
              type="button"
              onClick={() => void runAction(a)}
              className={cn(
                chip,
                "gap-1.5 px-2.5",
                isArmed
                  ? "bg-destructive/10 text-destructive-ink"
                  : a.danger
                    ? "text-destructive-ink hover:bg-muted"
                    : "text-foreground hover:bg-muted"
              )}
            >
              {/* Key first, like the open card's numbered strip. */}
              {!isArmed && <Kbd k={a.key} />}
              {isArmed ? `Press ${keyName(a.key)} again` : a.label}
            </button>
          );
        })}
        <Kbd k="esc" />
      </div>
    );
  } else {
    bodyKey = "idle";
    body = (
      <div className="flex items-center gap-1">
        {spec.search && (
          <button
            type="button"
            onClick={() => setMode({ kind: "search" })}
            className="flex w-56 items-center gap-2 rounded-full bg-field px-3 py-1.5 text-left"
          >
            <Search className="h-4 w-4 text-muted-foreground" />
            <span className="flex-1 truncate type-body text-muted-foreground">
              {spec.search.value || spec.search.placeholder || "Search"}
            </span>
            <Kbd k="/" />
          </button>
        )}
        {(spec.menus ?? []).map((m) => (
          <button
            key={m.id}
            type="button"
            className={idleChip}
            onClick={() => {
              setFilter("");
              setOptIndex(0);
              setMode({ kind: "options", title: m.title, options: m.options, from: "menu" });
            }}
          >
            {m.label}
            <Kbd k={m.key} />
          </button>
        ))}
        {(spec.buttons ?? []).map((b) => (
          <button key={b.id} type="button" className={idleChip} onClick={() => void runOption(b)}>
            {b.label}
            <Kbd k={b.key} />
          </button>
        ))}
        {items.length > 0 && !!spec.actions && (
          <span className="px-1.5 type-meta text-muted-foreground">
            <Kbd k="↑" /> <Kbd k="↓" /> select
          </span>
        )}
        {spec.create && (
          <button
            type="button"
            onClick={spec.create.run}
            className={cn(chip, "bg-primary text-primary-foreground hover:bg-primary/90")}
          >
            <Plus className="h-4 w-4" />
            {spec.create.label}
            {spec.create.keyLabel && (
              <kbd className="rounded bg-primary-foreground/15 px-1.5 type-kbd">
                {spec.create.keyLabel}
              </kbd>
            )}
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      aria-hidden={takenOver || undefined}
      className={cn(
        "pointer-events-none fixed inset-x-0 bottom-5 z-40 hidden justify-center transition-opacity duration-150 md:flex",
        // A capture bar sits here while it is open; the dock steps aside.
        takenOver && "invisible opacity-0"
      )}
    >
      <motion.div
        data-dock-root
        role="toolbar"
        aria-label="Dock"
        initial={false}
        // A pill while it is one row; taller sub bars keep the same soft ends.
        animate={
          size
            ? {
                width: size.w + 2,
                height: size.h + 2,
                borderRadius: Math.min(28, (size.h + 2) / 2),
              }
            : undefined
        }
        transition={{ type: "spring", stiffness: 520, damping: 42 }}
        className="pointer-events-auto overflow-hidden rounded-full border border-border bg-popover shadow-elev-3"
      >
        <div ref={innerRef} className="w-max p-1.5">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div
              key={bodyKey}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16, ease: "easeOut" }}
            >
              {body}
            </motion.div>
          </AnimatePresence>
        </div>
      </motion.div>
    </div>
  );
}
