/**
 * Data wipe utilities for the Settings → Data (danger zone) tab.
 *
 * Every wipe is destructive and local. There is no recovery beyond a snapshot
 * restore.
 *
 * Cascade rules (only meaningful for "delete all of a type"):
 *  - Notebooks ALWAYS take their notes with them (a note can't exist without a
 *    notebook, so there's no valid orphan state). Forced, not optional.
 *  - Paths optionally take their steps (cascade=true). With cascade off, paths
 *    are removed and any step keeps its now-dangling pathId, which the UI
 *    tolerates (renders as unfiled).
 */
import type { Table } from "dexie";
import { call } from "./core";
import { db } from "./db";

export type WipeEntity = "steps" | "paths" | "routines" | "reminders" | "notebooks" | "notes";

/** Order used for the per-type rows in the UI. */
export const WIPE_ENTITIES: WipeEntity[] = [
  "steps",
  "paths",
  "routines",
  "reminders",
  "notebooks",
  "notes",
];

export const WIPE_ENTITY_LABELS: Record<WipeEntity, string> = {
  steps: "Steps",
  paths: "Paths",
  routines: "Routines",
  reminders: "Reminders",
  notebooks: "Notebooks",
  notes: "Notes",
};

/** The core's answer to "counts": rows per table, and steps that are in a path. */
export type DataCounts = Record<
  WipeEntity | "timeEntries" | "activityEvents" | "stepsInPaths",
  number
>;
export const COUNTED_TABLES = [...WIPE_ENTITIES, "timeEntries", "activityEvents"] as const;

/** Retained history counts, including entries whose step has been deleted. */
export async function getHistoryCounts() {
  const { timeEntries, activityEvents } = await call<DataCounts>("counts");
  return { timeEntries, activityEvents };
}

/**
 * Wipe all rows of the given entity types (plus forced/optional cascades), in the
 * core and in the copy the browser-side store still holds from before the move.
 */
export async function wipeData(
  names: WipeEntity[],
  opts: { cascade?: boolean } = {}
): Promise<void> {
  const erased = await call<{ tables: string[]; steps: string[] }>("wipe", {
    names,
    cascade: !!opts.cascade,
  });
  const gone = new Set(erased.steps);
  await db.transaction("rw", db.tables, async () => {
    for (const name of [...erased.tables, "undoLog"]) await db.table(name).clear();
    await db.steps.bulkDelete(erased.steps);
    for (const table of [db.timeEntries, db.activityEvents]) {
      await (table as Table<{ stepId: string }>).filter((row) => gone.has(row.stepId)).delete();
    }
  });
}
