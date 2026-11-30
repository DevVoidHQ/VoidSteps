import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useData } from "@/contexts/DataContext";
import { useLensedData } from "@/contexts/LensContext";
import { useToast } from "@/contexts/ToastContext";
import { HierarchicalPathSelector } from "@/components/HierarchicalPathSelector";
import { Input } from "@/components/ui/Input";
import { cn } from "@/lib/cn";
import { reportError } from "@/lib/error-store";
import { getStartOfDay } from "@/lib/calendar-utils";
import { describePostponeDate, resolvePostponeDate } from "@/lib/postpone";
import { parseDateToken } from "@/lib/quick-capture";
import { parseDateInput } from "@/lib/date-utils";
import { endReview, useReviewScope, type ReviewScope } from "@/lib/review-mode";
import { useToggleStepCompletion, useToggleStepFailed, useUpdateStep } from "@/lib/local-mutations";
import type { Step } from "@/types";

/**
 * Review mode: one step at a time, one key per decision, then on to the next.
 *
 * Keys stay in the q w e / a s d block under the left hand, laid out like the
 * grid on screen: q Prioritize (star it, due today) or Deprioritize, w Postpone,
 * e Someday; a Edit (name and path), s Complete, d Fail (press twice).
 * Postpone and Deprioritize both ask: q tomorrow or w pick a date (typed: fri,
 * 3d, dec 5). x keeps a step and moves on, z goes back; space and the arrows
 * work too. The card numbers (3, 4, 0, 7, 1, 5) still work. Esc steps out of a
 * submenu, or finishes.
 */

type Tally = Record<
  "done" | "prioritized" | "deprioritized" | "postponed" | "someday" | "failed" | "edited",
  number
>;
const EMPTY: Tally = {
  done: 0,
  prioritized: 0,
  deprioritized: 0,
  postponed: 0,
  someday: 0,
  failed: 0,
  edited: 0,
};
const TALLY_WORDS: Record<keyof Tally, string> = {
  done: "done",
  prioritized: "prioritized",
  deprioritized: "deprioritized",
  postponed: "postponed",
  someday: "to Someday",
  failed: "failed",
  edited: "edited",
};

const DAY = 86_400_000;

/** Overdue first, then due today, then due later, then undated, Someday last. */
function reviewOrder(steps: Step[], isSomeday: (s: Step) => boolean, today: number): Step[] {
  const rank = (s: Step) => {
    if (isSomeday(s)) return 4;
    if (s.dueDate === undefined) return 3;
    if (s.dueDate < today) return 0;
    if (s.dueDate < today + DAY) return 1;
    return 2;
  };
  return [...steps].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (ra <= 2) return (a.dueDate ?? 0) - (b.dueDate ?? 0);
    if (ra === 4) return (a.updatedAt ?? 0) - (b.updatedAt ?? 0);
    return (a.createdAt ?? 0) - (b.createdAt ?? 0);
  });
}

export default function ReviewMode() {
  const scope = useReviewScope();
  // Remount per review so its list and tally always start fresh.
  return scope ? <ReviewSession key={scope} scope={scope} /> : null;
}

function ReviewSession({ scope }: { scope: ReviewScope }) {
  const toast = useToast();
  const { allSteps, activePaths, isStepSomeday } = useData();
  const { activeSteps, somedaySteps } = useLensedData();
  const updateStep = useUpdateStep();
  const toggleCompletion = useToggleStepCompletion();
  const toggleFailed = useToggleStepFailed();

  // The list is fixed when the review starts, so acting on a step never
  // reshuffles what comes next.
  const [today] = useState(() => getStartOfDay(new Date()));
  const [ids] = useState<string[]>(() => {
    const pool =
      scope === "today"
        ? (activeSteps ?? []).filter((s) => s.prioritizedToday)
        : scope === "someday"
          ? (somedaySteps ?? [])
          : (activeSteps ?? []);
    return reviewOrder(pool, isStepSomeday, today).map((s) => s._id);
  });
  const [index, setIndex] = useState(0);
  const [mode, setMode] = useState<"act" | "postpone" | "deprioritize" | "custom" | "edit">("act");
  const [customText, setCustomText] = useState("");
  // Which submenu opened the date box, so Enter and Esc go back to it.
  const [customFor, setCustomFor] = useState<"postpone" | "deprioritize">("postpone");
  const [armedFail, setArmedFail] = useState(false);
  const [tally, setTally] = useState<Tally>(EMPTY);
  const [form, setForm] = useState<{ title: string; pathId: string | null }>({
    title: "",
    pathId: null,
  });
  const rootRef = useRef<HTMLDivElement>(null);

  const byId = useMemo(() => new Map((allSteps ?? []).map((s) => [s._id, s])), [allSteps]);
  const step = index < ids.length ? byId.get(ids[index]) : undefined;
  const finished = index >= ids.length;
  const pathTitle = (id?: string | null) => activePaths?.find((p) => p._id === id)?.title;

  useEffect(() => {
    rootRef.current?.focus();
  }, []);

  const finish = useCallback(() => {
    const parts = (Object.keys(tally) as (keyof Tally)[])
      .filter((k) => tally[k] > 0)
      .map((k) => `${tally[k]} ${TALLY_WORDS[k]}`);
    const reviewed = Math.min(index, ids.length);
    if (reviewed > 0) {
      toast.success(`Reviewed ${reviewed}${parts.length ? `: ${parts.join(", ")}` : ""}`);
    }
    endReview();
  }, [tally, index, ids.length, toast]);

  const next = useCallback(() => {
    setMode("act");
    setArmedFail(false);
    setIndex((i) => i + 1);
  }, []);

  const act = useCallback(
    async (count: keyof Tally | null, run: () => Promise<unknown>, advance = true) => {
      try {
        await run();
        if (count) setTally((t) => ({ ...t, [count]: t[count] + 1 }));
        if (advance) next();
      } catch (error) {
        await reportError("mutation", error, { action: `review:${count ?? "act"}` });
        toast.error("That did not work");
      }
    },
    [next, toast]
  );

  // Deprioritize: unstar and move the due date off today.
  const deprioritize = useCallback(
    (due: number | undefined) => {
      if (!step || due === undefined) return;
      void act("deprioritized", () =>
        updateStep({ id: step._id, prioritizedToday: false, dueDate: due })
      );
    },
    [step, act, updateStep]
  );
  const customIso = parseDateToken(customText);
  const customDue = customIso ? parseDateInput(customIso) : undefined;

  const postpone = useCallback(
    (due: number | undefined) => {
      if (!step || due === undefined) return;
      void act("postponed", () => updateStep({ id: step._id, dueDate: due }));
    },
    [step, act, updateStep]
  );

  // Keys. Captured on the document so the dock and app shortcuts never see them
  // while a review is open; inputs in the edit form keep their own keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key;
      const claim = () => {
        e.preventDefault();
        e.stopPropagation();
      };

      if (mode === "edit") {
        if (k === "Escape" && !(e.target as HTMLElement)?.closest?.("[data-picker]")) {
          claim();
          setMode("act");
        }
        return;
      }
      // Custom date: the input owns typing and Enter; Esc steps back.
      if (mode === "custom") {
        if (k === "Escape") {
          claim();
          setMode(customFor);
        }
        return;
      }
      if (k === "Escape") {
        claim();
        if (mode === "postpone" || mode === "deprioritize") setMode("act");
        else finish();
        return;
      }
      if (finished) {
        if (k === "Enter" || k === " ") {
          claim();
          finish();
        }
        return;
      }
      if (!step) {
        // The step was deleted mid-review: any forward key moves on.
        if (k === " " || k === "ArrowRight" || k === "Enter") {
          claim();
          next();
        }
        return;
      }

      // Postpone and Deprioritize share one submenu: q tomorrow, w pick a date.
      if (mode === "postpone" || mode === "deprioritize") {
        if (k === "q") {
          claim();
          const due = resolvePostponeDate("tomorrow");
          if (mode === "postpone") postpone(due);
          else deprioritize(due);
          return;
        }
        if (k === "w") {
          claim();
          setCustomFor(mode);
          setCustomText("");
          setMode("custom");
          return;
        }
        // z and x still move between steps from inside the submenu.
        if (k !== "z" && k !== "x") return;
      }

      const inSomeday = isStepSomeday(step);
      switch (k) {
        case "s":
        case "1":
          claim();
          void act("done", () => toggleCompletion({ id: step._id }));
          return;
        case "q":
        case "3":
          claim();
          if (step.prioritizedToday) {
            // Deprioritizing moves it off today: pick tomorrow or a date.
            setMode("deprioritize");
          } else {
            const due = resolvePostponeDate("today");
            void act("prioritized", () =>
              updateStep({ id: step._id, prioritizedToday: true, dueDate: due ?? null })
            );
          }
          return;
        case "w":
        case "4":
          claim();
          setMode("postpone");
          return;
        case "d":
        case "5":
          claim();
          if (!armedFail) {
            setArmedFail(true);
            return;
          }
          void act("failed", () => toggleFailed({ id: step._id }));
          return;
        case "a":
        case "7":
          claim();
          setForm({ title: step.title, pathId: step.pathId ?? null });
          setMode("edit");
          return;
        case "e":
        case "0":
          claim();
          void act("someday", () => updateStep({ id: step._id, someday: !inSomeday }));
          return;
        case "x":
        case " ":
        case "ArrowRight":
          claim();
          next();
          return;
        case "z":
        case "ArrowLeft":
          claim();
          setMode("act");
          setArmedFail(false);
          setIndex((i) => Math.max(0, i - 1));
          return;
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [
    mode,
    step,
    finished,
    armedFail,
    act,
    next,
    finish,
    postpone,
    deprioritize,
    customFor,
    isStepSomeday,
    toggleCompletion,
    toggleFailed,
    updateStep,
  ]);

  const saveEdit = () => {
    if (!step || !form.title.trim()) return;
    void act(
      "edited",
      () => updateStep({ id: step._id, title: form.title.trim(), pathId: form.pathId }),
      false
    ).then(() => setMode("act"));
  };

  const reason = (s: Step) => {
    if (isStepSomeday(s)) return "In Someday";
    if (s.dueDate === undefined)
      return s.prioritizedToday ? "Starred for today, no due date" : "No due date";
    const days = Math.round((getStartOfDay(new Date(s.dueDate)) - today) / DAY);
    const when =
      days < 0
        ? `${-days} day${days < -1 ? "s" : ""} overdue`
        : days === 0
          ? "Due today"
          : `Due ${describePostponeDate(s.dueDate)}`;
    return s.prioritizedToday ? `${when}, starred for today` : when;
  };

  const chip = "flex items-center gap-3 rounded-xl bg-field px-4 py-2.5 type-body text-foreground";
  const kbd = "rounded bg-card px-1.5 type-kbd text-muted-foreground";
  const total = ids.length;

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label="Review"
      tabIndex={-1}
      className="fixed inset-0 z-[60] flex flex-col bg-background outline-none"
    >
      <div className="flex items-center justify-between px-8 py-5 type-meta text-muted-foreground">
        <span>
          <span className="type-label text-foreground">Review</span> ·{" "}
          {scope === "today" ? "Today" : scope === "someday" ? "Someday" : "Open steps"}
        </span>
        <span>
          {Math.min(index + 1, total)} of {total}
        </span>
        <span>
          <kbd className={kbd}>esc</kbd> finish
        </span>
      </div>
      <div className="mx-8 h-1 overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full bg-primary transition-[width] duration-300"
          style={{ width: `${total ? (Math.min(index, total) / total) * 100 : 100}%` }}
        />
      </div>

      <div className="flex flex-1 items-center justify-center p-6">
        {!finished && !step ? (
          <p className="type-body text-muted-foreground">
            This step no longer exists. <kbd className={kbd}>space</kbd> next
          </p>
        ) : finished || !step ? (
          <div className="text-center">
            <p className="type-section text-foreground">
              {total === 0 ? "Nothing to review" : "All reviewed"}
            </p>
            <p className="mt-1 type-body text-muted-foreground">
              <kbd className={kbd}>enter</kbd> or <kbd className={kbd}>esc</kbd> to close
            </p>
          </div>
        ) : (
          <div className="w-full max-w-2xl rounded-2xl bg-card p-9 shadow-elev-2">
            <div className="mb-3 flex flex-wrap gap-1.5">
              {pathTitle(step.pathId) && (
                <span className="rounded-full bg-primary-light px-2.5 py-0.5 type-meta text-primary">
                  {pathTitle(step.pathId)}
                </span>
              )}
              {step.prioritizedToday && (
                <span className="rounded-full bg-primary-light px-2.5 py-0.5 type-meta text-primary">
                  ★ starred
                </span>
              )}
            </div>

            {mode === "edit" ? (
              <div
                className="space-y-2"
                onKeyDown={(e) => {
                  const t = e.target as HTMLElement;
                  if (e.key !== "Enter" || e.shiftKey || t.closest("[data-picker]")) return;
                  if (t.tagName === "BUTTON" && !t.hasAttribute("data-picker-trigger")) return;
                  e.preventDefault();
                  saveEdit();
                }}
              >
                <Input
                  autoFocus
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  onKeyDown={(e) => {
                    // WebKit skips buttons on Tab: go to the path picker by hand.
                    if (e.key !== "Tab" || e.shiftKey) return;
                    const trigger = e.currentTarget
                      .closest(".space-y-2")
                      ?.querySelector<HTMLElement>("[data-picker-trigger]");
                    if (trigger) {
                      e.preventDefault();
                      trigger.focus();
                    }
                  }}
                  className="h-11 type-body"
                />
                <HierarchicalPathSelector
                  paths={activePaths ?? []}
                  selectedPathId={form.pathId}
                  onChange={(pathId) => setForm({ ...form, pathId })}
                  placeholder="No path"
                  allowEmpty
                />
                <p className="type-meta text-muted-foreground">
                  <kbd className={kbd}>enter</kbd> save · <kbd className={kbd}>esc</kbd> back
                </p>
              </div>
            ) : (
              <>
                <h1 className="type-page text-foreground">{step.title}</h1>
                <p className="mt-1 type-body text-muted-foreground">{reason(step)}</p>
              </>
            )}

            {mode === "deprioritize" || mode === "postpone" ? (
              <div className="mt-7 grid grid-cols-3 gap-2">
                <div className={chip}>
                  <kbd className={kbd}>q</kbd>Tomorrow
                </div>
                <div className={chip}>
                  <kbd className={kbd}>w</kbd>Pick a date
                </div>
              </div>
            ) : mode === "custom" ? (
              <div className="mt-7 space-y-2">
                <Input
                  autoFocus
                  value={customText}
                  onChange={(e) => setCustomText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter") return;
                    e.preventDefault();
                    e.stopPropagation();
                    if (customFor === "postpone") postpone(customDue);
                    else deprioritize(customDue);
                  }}
                  placeholder="fri, 3d, 2w, dec 5"
                  aria-label="Due date"
                  className="h-11 type-body"
                />
                <p className="type-meta text-muted-foreground">
                  {customDue !== undefined
                    ? `Due ${describePostponeDate(customDue)}`
                    : "Type a day, a number of days, or a date"}{" "}
                  · <kbd className={kbd}>enter</kbd> save · <kbd className={kbd}>esc</kbd> back
                </p>
              </div>
            ) : mode === "act" ? (
              <div className="mt-7 grid grid-cols-3 gap-2">
                <div className={chip}>
                  <kbd className={kbd}>q</kbd>
                  {step.prioritizedToday ? "Deprioritize" : "Prioritize"}
                </div>
                <div className={chip}>
                  <kbd className={kbd}>w</kbd>Postpone
                </div>
                <div className={chip}>
                  <kbd className={kbd}>e</kbd>
                  {isStepSomeday(step) ? "Out of Someday" : "Someday"}
                </div>
                <div className={chip}>
                  <kbd className={kbd}>a</kbd>Edit
                </div>
                <div className={chip}>
                  <kbd className={kbd}>s</kbd>Complete
                </div>
                <div className={cn(chip, armedFail && "bg-destructive/10 text-destructive-ink")}>
                  <kbd className={kbd}>d</kbd>
                  {armedFail ? "Press d again" : "Fail"}
                </div>
              </div>
            ) : null}

            {mode !== "edit" && mode !== "custom" && (
              <div className="mt-6 flex justify-between type-meta text-muted-foreground">
                <span>
                  <kbd className={kbd}>z</kbd> back
                </span>
                <span>
                  <kbd className={kbd}>x</kbd> keep as is, next
                </span>
                <span>
                  {mode === "postpone" || mode === "deprioritize" ? (
                    <>
                      <kbd className={kbd}>esc</kbd> cancel
                    </>
                  ) : (
                    <>
                      <kbd className={kbd}>esc</kbd> finish
                    </>
                  )}
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
