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
  const emptied = await call<string[]>("wipe", { names, cascade: !!opts.cascade });
  const tables = [...emptied, "undoLog"].map((name) => db.table(name));
  await db.transaction("rw", tables, () => Promise.all(tables.map((table) => table.clear())));
}
