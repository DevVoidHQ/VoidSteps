import { call } from "./core";

/**
 * App-wide undo and redo. The core keeps the history: one entry per action, for
 * the person and for agents, and it survives restarts. Undo refuses when a row
 * changed since, rather than overwrite a change it knows nothing about.
 */
export type UndoResult =
  { status: "done"; label: string } | { status: "empty" } | { status: "conflict"; label: string };

export const undo = () => call<UndoResult>("undo");
export const redo = () => call<UndoResult>("redo");

/** Forget all history. */
export const clearUndoHistory = () => call("clearUndoHistory");

let current: { $group: string; $label: string } | null = null;
let previous: Promise<unknown> = Promise.resolve();

/** What the changes being made right now belong to, if it is a bigger action. */
export const currentAction = () => current;

/**
 * Make every change inside `work` one undo entry named `label`, as when several
 * steps are completed at once. If part of it fails, the rest is taken back.
 */
export async function asOneAction<T>(label: string, work: () => Promise<T>): Promise<T> {
  const before = previous;
  let finish!: () => void;
  previous = new Promise<void>((resolve) => (finish = resolve));
  await before;
  const group = crypto.randomUUID();
  current = { $group: group, $label: label };
  try {
    return await work();
  } catch (error) {
    await call("cancelGroup", { group });
    throw error;
  } finally {
    current = null;
    finish();
  }
}
