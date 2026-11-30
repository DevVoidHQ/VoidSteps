import { getKeybinds, matchesKeybind } from "@/lib/keybind-config";
import { useEffect } from "react";
import { useNavigate } from "react-router-dom";

const NAV_ACTIONS = [
  "navToday",
  "navLog",
  "navSteps",
  "navPaths",
  "navRoutines",
  "navReminders",
  "navAnalytics",
  "navSettings",
] as const;

const NAV_ROUTES: Record<string, string> = {
  navToday: "/",
  navLog: "/log",
  navSteps: "/steps",
  navPaths: "/paths",
  navRoutines: "/routines",
  navReminders: "/reminders",
  navAnalytics: "/analytics",
  navSettings: "/settings",
};

interface ShortcutHandlers {
  onToggleSidebar?: () => void;
  onToggleShortcuts?: () => void;
  onToggleFocus?: () => void;
  onOpenCommandBar?: () => void;
  onQuickAdd?: () => void;
  onQuickAddRoutine?: () => void;
  onQuickAddPath?: () => void;
  onQuickAddReminder?: () => void;
  onEscape?: () => void;
}

export function useKeyboardShortcuts(handlers: ShortcutHandlers) {
  const navigate = useNavigate();

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (e.defaultPrevented || target.closest('[role="dialog"]')) return;
      const isInput =
        target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable;

      const keybinds = getKeybinds();

      // Command bar, works everywhere, including inside inputs.
      if (matchesKeybind(e, keybinds.openCommandBar)) {
        e.preventDefault();
        handlers.onOpenCommandBar?.();
        return;
      }

      if (matchesKeybind(e, keybinds.toggleShortcuts)) {
        e.preventDefault();
        handlers.onToggleShortcuts?.();
        return;
      }

      // Toggle sidebar
      if (matchesKeybind(e, keybinds.toggleSidebar)) {
        e.preventDefault();
        handlers.onToggleSidebar?.();
        return;
      }

      // Escape
      if (e.key === "Escape") {
        handlers.onEscape?.();
        return;
      }

      // Skip remaining shortcuts when inside inputs
      if (isInput) return;

      // Focus mode (the timer bar decides whether there is a timer to focus on)
      if (matchesKeybind(e, keybinds.toggleFocus)) {
        e.preventDefault();
        handlers.onToggleFocus?.();
        return;
      }

      // Quick create
      if (matchesKeybind(e, keybinds.quickCreate)) {
        e.preventDefault();
        handlers.onQuickAdd?.();
        return;
      }

      // Quick create routine
      if (matchesKeybind(e, keybinds.quickCreateRoutine)) {
        e.preventDefault();
        handlers.onQuickAddRoutine?.();
        return;
      }

      // Quick create path
      if (matchesKeybind(e, keybinds.quickCreatePath)) {
        e.preventDefault();
        handlers.onQuickAddPath?.();
        return;
      }

      // Quick create reminder
      if (matchesKeybind(e, keybinds.quickCreateReminder)) {
        e.preventDefault();
        handlers.onQuickAddReminder?.();
        return;
      }

      // Page navigation
      for (const action of NAV_ACTIONS) {
        if (matchesKeybind(e, keybinds[action])) {
          e.preventDefault();
          navigate(NAV_ROUTES[action]);
          return;
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [handlers, navigate]);
}
