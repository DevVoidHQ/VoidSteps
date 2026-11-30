import { useMemo } from "react";
import { useData } from "@/contexts/DataContext";
import { useLensedData } from "@/contexts/LensContext";
import {
  useStartTimer,
  useStopTimer,
  useToggleStepCompletion,
  useToggleStepFailed,
  useUpdateStep,
} from "@/lib/local-mutations";
import { POSTPONE_TARGETS, resolvePostponeDate } from "@/lib/postpone";
import { openStep } from "@/lib/expanded-step";
import { requestStepAction } from "@/lib/step-action-request";
import type { DockAction, DockItem, DockOption } from "@/lib/dock";
import type { Step } from "@/types";

const POSTPONE_KEYS: Record<string, string> = { tomorrow: "t", weekend: "e", nextweek: "w" };

/**
 * The dock's actions for steps, shared by every page that lists steps. They
 * call the same mutations the step cards use, so undo, timers and the
 * "postpone drops the star" rule behave exactly as they do from a card.
 */
export function useStepDockActions(steps: Step[]): {
  items: DockItem[];
  actions: (ids: string[]) => DockAction[];
  onOpen: (id: string) => void;
} {
  const { activePaths, isStepSomeday } = useData();
  const { runningTimerStepIds } = useLensedData();
  const updateStep = useUpdateStep();
  const toggleCompletion = useToggleStepCompletion();
  const toggleFailed = useToggleStepFailed();
  const startTimer = useStartTimer();
  const stopTimer = useStopTimer();

  return useMemo(() => {
    const byId = new Map(steps.map((s) => [s._id, s]));
    const get = (ids: string[]) => ids.map((id) => byId.get(id)).filter((s): s is Step => !!s);
    const one = (ids: string[]) => get(ids)[0];
    // "railway migration" for one step, "3 steps" for several.
    const what = (ids: string[]) =>
      ids.length === 1 ? (one(ids)?.title ?? "step") : `${ids.length} steps`;

    const each = async (ids: string[], fn: (s: Step) => Promise<unknown>) => {
      for (const s of get(ids)) await fn(s);
    };

    const postponeOptions = (ids: string[]): DockOption[] => [
      ...POSTPONE_TARGETS.map((t) => ({
        id: t.token,
        label: t.label,
        key: POSTPONE_KEYS[t.token],
        run: () => {
          const due = resolvePostponeDate(t.token);
          if (due === undefined) return;
          return each(ids, (s) => updateStep({ id: s._id, dueDate: due }));
        },
      })),
      {
        id: "someday",
        label: "No due date",
        key: "0",
        run: () => each(ids, (s) => updateStep({ id: s._id, dueDate: null })),
      },
    ];

    const sortedPaths = [...(activePaths ?? [])].sort((a, b) => a.title.localeCompare(b.title));
    const moveOptions = (ids: string[]): DockOption[] => {
      const current = ids.length === 1 ? (one(ids)?.pathId ?? null) : undefined;
      return [
        ...sortedPaths.map((p) => ({
          id: p._id,
          label: p.title,
          active: current === p._id,
          run: () => each(ids, (s) => updateStep({ id: s._id, pathId: p._id })),
        })),
        {
          id: "none",
          label: "No path",
          active: current === null,
          run: () => each(ids, (s) => updateStep({ id: s._id, pathId: null })),
        },
      ];
    };

    // The same actions, in the same order and with the same numbers, as an
    // open step card's strip (labels shortened to fit the dock). The bar shows
    // only the ones on the card itself (complete, timer, star, postpone, fail);
    // the rest still work by number and show on the open card. Complete, then timer, priority, postpone, failed,
    // Time & activity, Edit, Delete, skipping what does not apply (a done step
    // has no timer or postpone). Move has no place on the card, so it comes last.
    const forStep = (s: Step | undefined): DockAction[] => {
      const running = !!s && runningTimerStepIds.includes(s._id);
      const list: (Omit<DockAction, "key"> & { available: boolean; fixedKey?: string })[] = [
        {
          id: "complete",
          label: s?.completed ? "Not done" : "Complete",
          available: true,
          multi: true,
          run: (ids) => each(ids, (x) => toggleCompletion({ id: x._id })),
          done: (ids) =>
            ids.length === 1 && s?.completed ? "Marked not done" : `Done: ${what(ids)}`,
        },
        {
          id: "timer",
          label: running ? "Stop" : "Start",
          available: !s?.completed,
          run: async (ids) => {
            const x = one(ids);
            if (!x) return;
            if (runningTimerStepIds.includes(x._id)) await stopTimer({ id: x._id });
            else await startTimer({ id: x._id });
          },
          done: () => (running ? "Timer stopped" : "Timer started"),
        },
        {
          id: "priority",
          label: s?.prioritizedToday ? "Unstar" : "Star",
          available: true,
          multi: true,
          run: async (ids) => {
            const list = get(ids);
            // Several steps: star them all unless they are all starred already.
            const target = !list.every((x) => x.prioritizedToday);
            for (const x of list) {
              if (x.prioritizedToday !== target)
                await updateStep({ id: x._id, prioritizedToday: target });
            }
          },
          done: (ids) =>
            get(ids).every((x) => x.prioritizedToday)
              ? `Removed priority: ${what(ids)}`
              : `Prioritized: ${what(ids)}`,
        },
        {
          id: "postpone",
          label: "Postpone",
          available: !s?.completed,
          multi: true,
          optionsTitle: "Postpone",
          options: postponeOptions,
        },
        {
          id: "failed",
          label: s?.failed ? "Unfail" : "Fail",
          available: true,
          multi: true,
          danger: !s?.failed,
          confirm: !s?.failed,
          run: (ids) => each(ids, (x) => toggleFailed({ id: x._id })),
          done: (ids) => (s?.failed ? `Unmarked failed: ${what(ids)}` : `Failed: ${what(ids)}`),
        },
        {
          id: "open",
          hidden: true,
          label: "Activity",
          available: true,
          run: (ids) => requestStepAction(ids[0], "open"),
          done: () => "",
        },
        {
          id: "edit",
          hidden: true,
          label: "Edit",
          available: true,
          run: (ids) => requestStepAction(ids[0], "edit"),
          done: () => "",
        },
        {
          id: "delete",
          hidden: true,
          label: "Delete",
          available: true,
          danger: true,
          // The card's delete dialog is the confirmation.
          run: (ids) => requestStepAction(ids[0], "delete"),
          done: () => "",
        },
        {
          id: "someday",
          hidden: true,
          label: s && isStepSomeday(s) ? "Out of Someday" : "Someday",
          available: !s?.completed && !s?.failed,
          multi: true,
          fixedKey: "0",
          run: (ids) => {
            const into = !(s && isStepSomeday(s));
            return each(ids, (x) => updateStep({ id: x._id, someday: into }));
          },
          done: (ids) =>
            s && isStepSomeday(s) ? `Back from Someday: ${what(ids)}` : `To Someday: ${what(ids)}`,
        },
        {
          id: "move",
          hidden: true,
          label: "Move",
          available: true,
          multi: true,
          optionsTitle: "Move to path",
          options: moveOptions,
        },
      ];
      // Numbered 1 to 9 in order; Someday keeps its own 0 and is not counted.
      let n = 0;
      return list
        .filter((a) => a.available)
        .map(({ available: _available, fixedKey, ...a }) => ({
          ...a,
          key: fixedKey ?? String(++n),
        }));
    };

    // One step: its own numbers. Several: the numbers an active step uses, so
    // a key never means something else just because more steps are selected.
    const actions = (ids: string[]): DockAction[] =>
      ids.length === 1 ? forStep(one(ids)) : forStep(undefined);

    return {
      items: steps.map((s) => ({ id: s._id, title: s.title })),
      actions,
      onOpen: (id: string) => openStep(id, { reveal: true }),
    };
  }, [
    steps,
    activePaths,
    isStepSomeday,
    runningTimerStepIds,
    updateStep,
    toggleCompletion,
    toggleFailed,
    startTimer,
    stopTimer,
  ]);
}
