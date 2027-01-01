import { useCoreQuery } from "@/lib/core";
import type { LocalTimeEntry, LocalActivityEvent } from "@/lib/db";
import { DAY_MS } from "@/lib/timesheet-utils";

/** Live time entries + activity events for one step (activity tab). */
export function useStepTimesheet(stepId: string | null): {
  entries: LocalTimeEntry[] | undefined;
  events: LocalActivityEvent[] | undefined;
} {
  const ask = stepId ? "rowsOfStep" : null;
  const entries = useCoreQuery<LocalTimeEntry[]>(ask, { table: "timeEntries", stepId }, [
    "timeEntries",
  ]);
  const events = useCoreQuery<LocalActivityEvent[]>(ask, { table: "activityEvents", stepId }, [
    "activityEvents",
  ]);
  return stepId ? { entries, events } : { entries: [], events: [] };
}

/** Live time entries overlapping the day starting at `dayStart` (local
 * midnight). Midnight-spanning sessions are included and clipped at render. */
export function useDayTimeEntries(dayStart: number): LocalTimeEntry[] | undefined {
  return useCoreQuery("entriesBetween", { from: dayStart, to: dayStart + DAY_MS }, ["timeEntries"]);
}
