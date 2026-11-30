import { useState, useCallback, useMemo, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import type { Step } from "@/types/index";
import { useSearchHotkey } from "@/hooks/useSearchHotkey";
import { useDock } from "@/lib/dock";
import { startReview } from "@/lib/review-mode";
import { useStepDockActions } from "@/components/dock/useStepDockActions";

// Shared with the Today view so the path filter stays in sync across both.
import {
  useUpdateStep,
  useDeleteStep,
  useToggleStepCompletion,
  useToggleStepFailed,
  useReorderSteps,
  useStartTimer,
  useStopTimer,
} from "@/lib/local-mutations";
import { useData } from "@/contexts/DataContext";
import { useLensedData } from "@/contexts/LensContext";
import { reportError } from "@/lib/error-store";
import { useToast } from "@/contexts/ToastContext";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Plus, Search, CheckCircle2 } from "lucide-react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/Tabs";
import QuickCapture from "@/components/QuickCapture";
import { getKeybinds, formatKeybindDisplay } from "@/lib/keybind-config";
import { StepCard } from "@/components/StepCard";
import { filterSteps as applyStepFilters } from "@/lib/step-filters";
import { DraggableStepList } from "@/components/DraggableStepList";
import { EmptyState } from "@/components/ui/EmptyState";

/** A quiet section label sitting on a hairline that runs across the list. */
function SectionRule({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="flex items-center gap-3 type-meta text-muted-foreground after:h-px after:flex-1 after:bg-border">
      {children}
    </h2>
  );
}

type StepsView = "open" | "someday" | "done" | "failed";
const STEPS_VIEWS: { id: StepsView; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "someday", label: "Someday" },
  { id: "done", label: "Done" },
  { id: "failed", label: "Failed" },
];

export default function Steps() {
  const toast = useToast();
  // Steps come through the app-wide lens; paths stay whole for cards and pickers.
  const { activePaths } = useData();
  const { activeSteps, allSteps, failedSteps, somedaySteps, runningTimerStepIds } = useLensedData();

  // Mutations
  const updateStepMutation = useUpdateStep();
  const deleteStepMutation = useDeleteStep();
  const toggleStepMutation = useToggleStepCompletion();
  const toggleFailedMutation = useToggleStepFailed();
  const reorderStepsMutation = useReorderSteps();
  const startTimerMutation = useStartTimer();
  const stopTimerMutation = useStopTimer();

  const toggleTimer = useCallback(
    async (id: string) => {
      try {
        // Timers run in parallel, so this only ever touches the step you
        // clicked: no other running timer is stopped on its behalf.
        if (runningTimerStepIds.includes(id)) {
          await stopTimerMutation({ id });
        } else {
          await startTimerMutation({ id });
        }
      } catch (error) {
        reportError("mutation", error, { action: "toggleTimer", stepId: id });
        toast.error("Failed to toggle timer");
      }
    },
    [runningTimerStepIds, startTimerMutation, stopTimerMutation, toast]
  );

  // UI state
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  // Four views instead of show/hide sections. Lives in the URL so back and
  // forward move between views and a view can be linked to.
  const [searchParams, setSearchParams] = useSearchParams();
  const rawView = searchParams.get("view") === "upcoming" ? "someday" : searchParams.get("view");
  const view: StepsView = STEPS_VIEWS.some((v) => v.id === rawView)
    ? (rawView as StepsView)
    : "open";
  const setView = useCallback(
    (next: StepsView) => {
      const params = new URLSearchParams(searchParams);
      if (next === "open") params.delete("view");
      else params.set("view", next);
      setSearchParams(params, { replace: true });
    },
    [searchParams, setSearchParams]
  );
  const [searchQuerySteps, setSearchQuerySteps] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  useSearchHotkey(searchRef);
  // Path filtering lives in the app-wide lens now; search stays per page.
  const selectedPathFilterSteps = "";

  // Memoize paths for stable reference
  const memoizedPaths = useMemo(() => activePaths || [], [activePaths]);

  const descendantPathIds = useMemo(() => new Set<string>(), []);

  const filterSteps = useCallback(
    (steps: Step[], searchQuery: string, pathFilter: string) =>
      applyStepFilters(steps, searchQuery, pathFilter, descendantPathIds),
    [descendantPathIds]
  );

  // Memoized filtered arrays
  // Separate steps with due dates from active steps (shown at top)
  const unfilteredDueSteps = useMemo(
    () =>
      activeSteps
        ?.filter((s: Step) => s.dueDate !== undefined)
        .sort((a, b) => {
          // Sort by due date (soonest/most overdue first)
          return (a.dueDate ?? 0) - (b.dueDate ?? 0);
        }) || [],
    [activeSteps]
  );

  const unfilteredPrioritySteps = useMemo(
    () => activeSteps?.filter((s: Step) => s.prioritizedToday && !s.dueDate) || [],
    [activeSteps]
  );

  const unfilteredRegularSteps = useMemo(
    () => activeSteps?.filter((s: Step) => !s.prioritizedToday && !s.dueDate) || [],
    [activeSteps]
  );

  const unfilteredSomedaySteps = useMemo(() => somedaySteps || [], [somedaySteps]);

  const unfilteredCompletedSteps = useMemo(
    () => allSteps?.filter((s: Step) => s.completed) || [],
    [allSteps]
  );

  const unfilteredFailedStepsList = useMemo(() => failedSteps || [], [failedSteps]);

  const dueSteps = useMemo(
    () => filterSteps(unfilteredDueSteps, searchQuerySteps, selectedPathFilterSteps),
    [filterSteps, unfilteredDueSteps, searchQuerySteps, selectedPathFilterSteps]
  );

  const prioritySteps = useMemo(
    () => filterSteps(unfilteredPrioritySteps, searchQuerySteps, selectedPathFilterSteps),
    [filterSteps, unfilteredPrioritySteps, searchQuerySteps, selectedPathFilterSteps]
  );

  const regularSteps = useMemo(
    () => filterSteps(unfilteredRegularSteps, searchQuerySteps, selectedPathFilterSteps),
    [filterSteps, unfilteredRegularSteps, searchQuerySteps, selectedPathFilterSteps]
  );

  const filteredSomedaySteps = useMemo(
    () => filterSteps(unfilteredSomedaySteps, searchQuerySteps, selectedPathFilterSteps),
    [filterSteps, unfilteredSomedaySteps, searchQuerySteps, selectedPathFilterSteps]
  );

  const completedSteps = useMemo(
    () => filterSteps(unfilteredCompletedSteps, searchQuerySteps, selectedPathFilterSteps),
    [filterSteps, unfilteredCompletedSteps, searchQuerySteps, selectedPathFilterSteps]
  );

  const failedStepsList = useMemo(
    () => filterSteps(unfilteredFailedStepsList, searchQuerySteps, selectedPathFilterSteps),
    [filterSteps, unfilteredFailedStepsList, searchQuerySteps, selectedPathFilterSteps]
  );

  // Stable callbacks
  const toggleStep = useCallback(
    async (id: string) => {
      try {
        await toggleStepMutation({ id });
      } catch (error) {
        reportError("mutation", error, { action: "toggleStep", stepId: id });
        toast.error("Failed to toggle step");
      }
    },
    [toggleStepMutation, toast]
  );

  const toggleFailed = useCallback(
    async (id: string) => {
      try {
        await toggleFailedMutation({ id });
      } catch (error) {
        reportError("mutation", error, { action: "toggleFailed", stepId: id });
        toast.error("Failed to update step");
      }
    },
    [toggleFailedMutation, toast]
  );

  const togglePriority = useCallback(
    async (id: string, currentValue: boolean) => {
      try {
        await updateStepMutation({
          id,
          prioritizedToday: !currentValue,
        });
      } catch (error) {
        reportError("mutation", error, { action: "togglePriority", stepId: id });
        toast.error("Failed to update priority");
      }
    },
    [updateStepMutation, toast]
  );

  const deleteStep = useCallback(
    async (id: string) => {
      try {
        await deleteStepMutation({ id });
      } catch (error) {
        reportError("mutation", error, { action: "deleteStep", stepId: id });
        toast.error("Failed to delete step");
      }
    },
    [deleteStepMutation, toast]
  );

  const handleReorder = useCallback(
    async (stepIds: string[]) => {
      try {
        await reorderStepsMutation({ stepIds });
      } catch (error) {
        reportError("mutation", error, { action: "reorderSteps" });
        toast.error("Failed to reorder steps");
      }
    },
    [reorderStepsMutation, toast]
  );

  const updateStep = useCallback(
    async (id: string, updates: Partial<Step>) => {
      try {
        const updateData: any = { id };
        if (updates.title !== undefined) updateData.title = updates.title;
        if (updates.description !== undefined) updateData.description = updates.description;
        if (updates.completed !== undefined) updateData.completed = updates.completed;
        if (updates.pathId !== undefined) {
          updateData.pathId = updates.pathId
            ? typeof updates.pathId === "string"
              ? updates.pathId
              : null
            : null;
        }
        if (updates.prioritizedToday !== undefined)
          updateData.prioritizedToday = updates.prioritizedToday;
        if (updates.someday !== undefined) updateData.someday = updates.someday;
        // Handle dueDate - allow undefined to clear
        if ("dueDate" in updates) {
          updateData.dueDate = updates.dueDate ?? null;
        }
        // Handle startDate - allow undefined to clear
        if ("startDate" in updates) {
          updateData.startDate = updates.startDate ?? null;
        }

        await updateStepMutation(updateData);
      } catch (error) {
        reportError("mutation", error, { action: "updateStep", stepId: id });
        toast.error("Failed to update step");
      }
    },
    [updateStepMutation, toast]
  );

  const counts: Record<StepsView, number> = {
    open: dueSteps.length + prioritySteps.length + regularSteps.length,
    someday: filteredSomedaySteps.length,
    done: completedSteps.length,
    failed: failedStepsList.length,
  };
  const viewLabel = STEPS_VIEWS.find((v) => v.id === view)!.label;
  const filtering = !!(searchQuerySteps || selectedPathFilterSteps);

  // Dock: search, the view switch and create, plus arrow keys and clicks to
  // select steps and act on them. Items follow the order the view renders.
  const dockSteps = useMemo(
    () =>
      view === "open"
        ? [...dueSteps, ...prioritySteps, ...regularSteps]
        : view === "someday"
          ? filteredSomedaySteps
          : view === "done"
            ? completedSteps
            : failedStepsList,
    [
      view,
      dueSteps,
      prioritySteps,
      regularSteps,
      filteredSomedaySteps,
      completedSteps,
      failedStepsList,
    ]
  );
  const stepDock = useStepDockActions(dockSteps);
  useDock({
    search: {
      value: searchQuerySteps,
      onChange: setSearchQuerySteps,
      placeholder: `Search ${viewLabel.toLowerCase()}`,
    },
    menus: [
      {
        id: "view",
        label: viewLabel,
        key: "v",
        title: "View",
        options: STEPS_VIEWS.map((v) => ({
          id: v.id,
          label: v.label,
          active: v.id === view,
          run: () => setView(v.id),
        })),
      },
    ],
    // Review walks the list you are looking at: open steps or Someday.
    buttons:
      view === "open" || view === "someday"
        ? [{ id: "review", label: "Review", key: "e", run: () => startReview(view) }]
        : [],
    create: { label: "New step", keyLabel: "n", run: () => setIsCreateOpen(true) },
    items: stepDock.items,
    actions: stepDock.actions,
    onOpen: stepDock.onOpen,
    noun: "steps",
  });

  const empty = (message: string, hint: string) => (
    <EmptyState
      icon={filtering ? Search : CheckCircle2}
      message={filtering ? "No steps match your search" : message}
      hint={filtering ? "Try a different search" : hint}
    />
  );

  return (
    <div className="space-y-6">
      <h1 className="sr-only">Steps</h1>

      {/* Small screens have no dock: title, New, view tabs and search stay here. */}
      <div className="space-y-4 md:hidden">
        <div className="flex items-center justify-between">
          <p className="type-page" aria-hidden>
            Steps
          </p>
          <Button onClick={() => setIsCreateOpen(true)} size="sm">
            <Plus className="w-4 h-4 mr-2" />
            New Step
            <kbd className="ml-2 hidden sm:inline-flex h-5 items-center rounded bg-primary-foreground/10 px-1.5 type-kbd">
              {formatKeybindDisplay(getKeybinds().quickCreate)}
            </kbd>
          </Button>
        </div>
        <Tabs defaultValue="open" value={view} onValueChange={(v) => setView(v as StepsView)}>
          <TabsList>
            {STEPS_VIEWS.map((v) => (
              <TabsTrigger key={v.id} value={v.id}>
                {v.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input
            ref={searchRef}
            placeholder="Search steps..."
            value={searchQuerySteps}
            onChange={(e) => setSearchQuerySteps(e.target.value)}
            className="pl-9"
          />
        </div>
      </div>

      {view === "open" && (
        <>
          {/* Due Steps - Pinned at top */}
          {dueSteps.length > 0 && (
            <div className="space-y-3">
              <SectionRule>Due</SectionRule>
              <div className="space-y-2">
                {dueSteps.map((step: Step) => (
                  <StepCard
                    key={step._id}
                    step={step}
                    paths={memoizedPaths}
                    routines={undefined}
                    onToggle={toggleStep}
                    onToggleFailed={toggleFailed}
                    onDelete={deleteStep}
                    onTogglePriority={togglePriority}
                    onSaveEdit={updateStep}
                    onToggleTimer={toggleTimer}
                  />
                ))}
              </div>
            </div>
          )}

          {/* Priority Steps */}
          {prioritySteps.length > 0 && (
            <div className="space-y-3">
              <SectionRule>Priority</SectionRule>
              <DraggableStepList
                steps={prioritySteps}
                paths={memoizedPaths}
                routines={undefined}
                onReorder={handleReorder}
                onToggle={toggleStep}
                onToggleFailed={toggleFailed}
                onDelete={deleteStep}
                onTogglePriority={togglePriority}
                onSaveEdit={updateStep}
                onToggleTimer={toggleTimer}
              />
            </div>
          )}

          {/* Everything else */}
          {regularSteps.length > 0 && (
            <div className="space-y-3">
              <SectionRule>Everything else</SectionRule>
              <DraggableStepList
                steps={regularSteps}
                paths={memoizedPaths}
                routines={undefined}
                onReorder={handleReorder}
                onToggle={toggleStep}
                onToggleFailed={toggleFailed}
                onDelete={deleteStep}
                onTogglePriority={togglePriority}
                onSaveEdit={updateStep}
                onToggleTimer={toggleTimer}
              />
            </div>
          )}

          {counts.open === 0 && empty("No open steps", "Press n to add one")}
        </>
      )}

      {view === "someday" &&
        (counts.someday > 0 ? (
          <div className="space-y-2">
            {filteredSomedaySteps.map((step: Step) => (
              <StepCard
                key={step._id}
                step={step}
                paths={memoizedPaths}
                routines={undefined}
                onToggle={toggleStep}
                onToggleFailed={toggleFailed}
                onDelete={deleteStep}
                onTogglePriority={togglePriority}
                onSaveEdit={updateStep}
                onToggleTimer={toggleTimer}
              />
            ))}
          </div>
        ) : (
          empty("Nothing in Someday", "Press 0 on a step to park it here, with no date")
        ))}

      {view === "done" &&
        (counts.done > 0 ? (
          <div className="space-y-2 opacity-80">
            {completedSteps.map((step: Step) => (
              <StepCard
                key={step._id}
                step={step}
                paths={memoizedPaths}
                routines={undefined}
                onToggle={toggleStep}
                onToggleFailed={toggleFailed}
                onDelete={deleteStep}
                onTogglePriority={togglePriority}
                onSaveEdit={updateStep}
                onToggleTimer={toggleTimer}
              />
            ))}
          </div>
        ) : (
          empty("Nothing done yet", "Completed steps show here")
        ))}

      {view === "failed" &&
        (counts.failed > 0 ? (
          <div className="space-y-2">
            {failedStepsList.map((step: Step) => (
              <StepCard
                key={step._id}
                step={step}
                paths={memoizedPaths}
                routines={undefined}
                onToggle={toggleStep}
                onToggleFailed={toggleFailed}
                onDelete={deleteStep}
                onTogglePriority={togglePriority}
                onSaveEdit={updateStep}
                onToggleTimer={toggleTimer}
              />
            ))}
          </div>
        ) : (
          empty("Nothing failed", "Steps you mark failed show here")
        ))}

      <QuickCapture open={isCreateOpen} onOpenChange={setIsCreateOpen} />
    </div>
  );
}
