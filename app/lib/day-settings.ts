// Day-boundary settings: the user-configurable "start of day" (when routines
// spawn) and "end of day" (when 'today' rolls over for task semantics).

import type { DayBoundaryOpts } from "./calculate-next-occurrence";
import type { LocalUserSettings } from "./db";

/** Recurrence and day-math options for these settings, in the device's time zone. */
export function toDayBoundaryOpts(settings: LocalUserSettings | undefined): DayBoundaryOpts {
  return {
    spawnMinutes: settings?.routineSpawnMinutes ?? 0,
    turnoverMinutes: settings?.dayTurnoverMinutes ?? 0,
  };
}

/** "3:30 AM"-style label for a minutes-past-midnight value (Settings UI). */
export function formatMinutesAsTime(minutes: number): string {
  const d = new Date(2000, 0, 1, Math.floor(minutes / 60), minutes % 60);
  return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}
