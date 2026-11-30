import { useSyncExternalStore } from "react";

/**
 * Review mode: walk a list of steps one at a time and decide each with a key.
 * "today" reviews today's steps, "open" the open steps, "someday" the Someday
 * list: one list at a time, matching the view you start it from. The list is
 * fixed when the review starts, so acting on a step never reshuffles what
 * comes next.
 */
export type ReviewScope = "today" | "open" | "someday";

let scope: ReviewScope | null = null;
const listeners = new Set<() => void>();

export function startReview(next: ReviewScope) {
  scope = next;
  listeners.forEach((l) => l());
}

export function endReview() {
  if (scope === null) return;
  scope = null;
  listeners.forEach((l) => l());
}

export function useReviewScope(): ReviewScope | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => scope
  );
}
