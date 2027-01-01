// Every change the app makes, as typed calls to the core. The rules, checks and
// undo behind each one live there (core/src/rules.rs).
import { call as ask } from "./core";
import type { LocalPath, LocalReminder, LocalRoutine, LocalStep } from "./db";
import { currentAction } from "./undo";

// The core enforces these. They are here for inputs and messages.
export const MAX_TITLE_LENGTH = 200;
export const MAX_DESCRIPTION_LENGTH = 2000;
export const MAX_DUE_OFFSET_DAYS = 365;

export const TIMER_STARTED_EVENT = "voidsteps-timer-started";

type Id = { id: string };
type Schedule = Pick<
  LocalRoutine,
  "frequency" | "daysOfWeek" | "dayOfMonth" | "month" | "dayOfYear"
>;
type Nullable<T> = { [K in keyof T]?: T[K] | null };

const call = <T = void>(name: string, args: object) =>
  ask<T>(name, { ...args, ...currentAction() });

/**
 * For these fields, present but undefined has always meant "clear it". JSON drops
 * undefined, which would turn that into "leave it alone".
 */
function clearing<T extends object>(args: T, fields: (keyof T)[]): T {
  const out = { ...args };
  for (const field of fields) {
    if (field in out && out[field] === undefined) out[field] = null as T[keyof T];
  }
  return out;
}

// --- Steps ---

export const createStep = (args: {
  title: string;
  description?: string;
  pathId?: string;
  routineId?: string;
  prioritizedToday?: boolean;
  dueDate?: number;
  startDate?: number;
  /** Straight into Someday: no star, no due date. */
  someday?: boolean;
}) => call<LocalStep>("createStep", args);

/** Null clears a field. */
export const updateStep = (
  args: Id & {
    title?: string;
    description?: string;
    completed?: boolean;
    failed?: boolean;
    pathId?: string | null;
    prioritizedToday?: boolean;
    dueDate?: number | null;
    startDate?: number | null;
    someday?: boolean;
  }
) => call("updateStep", clearing(args, ["pathId", "dueDate", "startDate"]));

/**
 * Fold a would-be duplicate into an existing step. The existing step wins: it
 * keeps its title, the typed title is appended to its description, and the
 * typed path, due date and star only fill what it has none of.
 */
export const mergeIntoStep = (
  args: Id & { title: string; pathId?: string; dueDate?: number; prioritizedToday?: boolean }
) => call("mergeIntoStep", args);

export const deleteStep = (args: Id) => call("deleteStep", args);
export const toggleStepCompletion = (args: Id) => call("toggleStepCompletion", args);
export const toggleStepFailed = (args: Id) => call("toggleStepFailed", args);
export const reorderSteps = (args: { stepIds: string[] }) => call("reorderSteps", args);

// --- Time ---

export const startTimer = async (args: Id) => {
  await call("startTimer", args);
  window.dispatchEvent(new CustomEvent(TIMER_STARTED_EVENT, { detail: { id: args.id } }));
};
export const stopTimer = (args: Id) => call("stopTimer", args);
export const stopTimerAt = (args: Id & { end: number }) => call("stopTimerAt", args);
export const discardTimer = (args: Id) => call("discardTimer", args);
export const addTimeEntry = (args: { stepId: string; start: number; end: number }) =>
  call("addTimeEntry", args);
export const updateTimeEntry = (args: Id & { start: number; end: number }) =>
  call("updateTimeEntry", args);
export const deleteTimeEntry = (args: Id) => call("deleteTimeEntry", args);

// --- Paths ---

export const createPath = (args: { title: string; description?: string; parentId?: string }) =>
  call<LocalPath>("createPath", args);
export const updatePath = (
  args: Id & { title?: string; description?: string; parentId?: string | null }
) => call("updatePath", clearing(args, ["description"]));
/** Takes everything under the path along, as one unit. */
export const archivePath = (args: Id) => call("archivePath", args);
export const unarchivePath = (args: Id) => call("unarchivePath", args);
/** Steps move to the destination or to no path, child paths move up. */
export const deletePathWithMigration = (args: Id & { destinationPathId?: string | null }) =>
  call("deletePathWithMigration", args);

// --- Routines and reminders ---

export const createRoutine = (
  args: Schedule & {
    title: string;
    description?: string;
    pathId?: string;
    autoPrioritize?: boolean;
    dueOffsetDays?: number;
  }
) => call<LocalRoutine>("createRoutine", args);

export const updateRoutine = (
  args: Id & {
    title?: string;
    description?: string;
    pathId?: string | null;
    frequency?: LocalRoutine["frequency"];
    autoPrioritize?: boolean;
    dueOffsetDays?: number | null;
  } & Nullable<Omit<Schedule, "frequency">>
) => call("updateRoutine", clearing(args, ["dueOffsetDays"]));

export const deleteRoutine = (args: Id) => call("deleteRoutine", args);

type ReminderDate = Pick<LocalReminder, "date" | "month" | "day">;
export const createReminder = (
  args: { title: string; note?: string; recurrence: LocalReminder["recurrence"] } & ReminderDate
) => call<LocalReminder>("createReminder", args);
export const updateReminder = (
  args: Id & {
    title?: string;
    note?: string | null;
    recurrence?: LocalReminder["recurrence"];
  } & Nullable<ReminderDate>
) => call("updateReminder", args);
export const deleteReminder = (args: Id) => call("deleteReminder", args);

// --- Settings ---

/** Also reschedules every routine. */
export const updateDaySettings = (args: {
  dayTurnoverMinutes: number;
  routineSpawnMinutes: number;
}) => call("updateDaySettings", args);

/** Whether a due date moved past today also takes the step off Today. */
export const setPostponeDeprioritizes = (on: boolean) =>
  call("setPreference", { postponeDeprioritizes: on });
