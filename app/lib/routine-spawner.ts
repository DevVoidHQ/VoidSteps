import { call } from "./core";
import { reportError } from "./error-store";

const INTERVAL = 15 * 60 * 1000; // 15 minutes

/** Create today's step for each routine that is due, and move its schedule on. */
export const spawnDueRoutines = () => call("spawnDueRoutines");

/**
 * Everything the app does on its own: routine steps, starring what is due today,
 * trimming old history and following the device's time zone. The core does it all
 * in one go, so a second window or an agent can never do it twice.
 */
async function runMaintenance() {
  try {
    await call("runMaintenance");
  } catch (error) {
    await reportError("mutation", error, { action: "maintenance" });
  }
}

/** Run it now, every 15 minutes, and when the app comes back into view. */
export function startMaintenance(): () => void {
  void runMaintenance();
  const intervalId = setInterval(runMaintenance, INTERVAL);
  const handleVisibility = () => {
    if (document.visibilityState === "visible") void runMaintenance();
  };
  document.addEventListener("visibilitychange", handleVisibility);
  return () => {
    clearInterval(intervalId);
    document.removeEventListener("visibilitychange", handleVisibility);
  };
}
