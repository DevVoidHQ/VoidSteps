import { useSyncExternalStore } from "react";

/** Fired by the f key and the command bar; the timer bar opens or closes focus mode. */
export const TOGGLE_FOCUS_EVENT = "voidsteps:toggle-focus";

export function toggleFocusMode() {
  window.dispatchEvent(new Event(TOGGLE_FOCUS_EVENT));
}

/*
 * Whether focus mode (the fullscreen timer) is open. Kept outside React state
 * because every page builds its own layout: state inside it would reset, and
 * focus mode would close, on every navigation.
 */
let fullscreen = false;
const listeners = new Set<() => void>();

export function setFocusFullscreen(next: boolean | ((prev: boolean) => boolean)) {
  const value = typeof next === "function" ? next(fullscreen) : next;
  if (value === fullscreen) return;
  fullscreen = value;
  listeners.forEach((l) => l());
}

export function useFocusFullscreen(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => fullscreen
  );
}
